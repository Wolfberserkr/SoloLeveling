// The app's Jarvis chat: one thread (sleipnir_chat) shared with Telegram.
// Replies come from life-bot's converse(), passed in so this stays testable.
import { escapeHtml } from '../lifeLogic.ts';
import { InputError, type Db, type Owner } from '../huginn/store.ts';
import { SLEIPNIR } from './config.ts';
import { readPrefs } from './prefs.ts';

export type ChatRow = {
  id: number; role: 'owner' | 'jarvis'; text: string; source: 'app' | 'telegram';
  client_id: string | null; status: 'pending' | 'ok' | 'failed'; created_at: string;
};

/** A retry arrived while the first call is still waiting on Jarvis: the reply comes over realtime. HTTP 409. */
export class ChatPending extends Error {}

const MAX_TEXT = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = 'id,role,text,source,client_id,status,pending_since,created_at';
const CHOOSE_IN_TELEGRAM = 'The options are in Telegram.';

/** Removes emoji (pictographs, skin tones, variation selectors, joiners) and tidies the spaces left behind. */
export function stripEmoji(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}︎️‍⃣]/gu, '')
    .split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** Telegram HTML (<b>, <i>, <code>, <a href>) to plain text. */
export function plainText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** What the app shows for a Jarvis reply: plain text, no emoji. */
export const appText = (reply: string): string => stripEmoji(plainText(reply)) || '…';

const row = (r: Record<string, unknown>): ChatRow => ({
  id: Number(r.id), role: r.role as ChatRow['role'], text: String(r.text), source: r.source as ChatRow['source'],
  client_id: (r.client_id as string | null) ?? null, status: r.status as ChatRow['status'], created_at: String(r.created_at),
});

const fail = (what: string, error: { message?: string } | null | undefined) => {
  if (error) throw new Error(`${what}: ${error.message ?? String(error)}`);
};

export type ChatDeps = {
  db: Db;
  owner: Owner;
  /** life-bot's converse(); `keyboard` is Telegram inline buttons ([[{text, data}]]). */
  converse: (text: string) => Promise<{ text: string; keyboard?: unknown }>;
  remember: (userText: string, reply: string) => Promise<void>;
  now: Date;
};

/**
 * `chat {text, clientId}`, idempotent on clientId:
 * - the owner row is stored 'pending' and Jarvis is asked once;
 * - a retry gets the stored reply, or ChatPending while the first call is still answering;
 * - a retry of a failed message (or one left pending by a call that died) re-asks, after claiming the row
 *   with a compare-and-set so two overlapping retries can't both ask.
 * A converse() failure marks the owner row failed and rethrows.
 */
export async function handleChat(deps: ChatDeps, rawText: string, clientId: string): Promise<{ owner: ChatRow; jarvis: ChatRow }> {
  const { db, owner, now } = deps;
  const uid = owner.userId;
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text || text.length > MAX_TEXT) throw new InputError(`text must be 1–${MAX_TEXT} characters`);
  if (typeof clientId !== 'string' || !UUID.test(clientId)) throw new InputError('clientId must be a UUID');
  const since = now.toISOString();

  let mine: ChatRow;
  const seen = await db.from('sleipnir_chat').select(COLS).eq('user_id', uid).eq('client_id', clientId).maybeSingle();
  fail('sleipnir_chat read failed', seen.error);
  if (seen.data) {
    mine = row(seen.data);
    const prior = await db.from('sleipnir_chat').select(COLS).eq('user_id', uid).eq('reply_to', mine.id).eq('role', 'jarvis')
      .order('id').limit(1).maybeSingle();
    fail('sleipnir_chat read failed', prior.error);
    if (prior.data) return { owner: mine, jarvis: row(prior.data) };
    const pendingSince = typeof seen.data.pending_since === 'string' ? seen.data.pending_since : null;
    const stale = !pendingSince || now.getTime() - Date.parse(pendingSince) >= SLEIPNIR.chatPendingMin * 60_000;
    if (mine.status === 'pending' && !stale) throw new ChatPending('Jarvis is still answering this message.');
    // Claim the row: only the retry whose update matches the row as read goes on to ask.
    let claim = db.from('sleipnir_chat').update({ status: 'pending', pending_since: since }).eq('id', mine.id).eq('status', mine.status);
    if (mine.status === 'pending') claim = pendingSince ? claim.eq('pending_since', pendingSince) : claim.is('pending_since', null);
    const claimed = await claim.select(COLS);
    fail('sleipnir_chat update failed', claimed.error);
    if (!((claimed.data ?? []) as unknown[]).length) throw new ChatPending('Jarvis is already answering this message.');
    mine = { ...mine, status: 'pending' };
  } else {
    const ins = await db.from('sleipnir_chat')
      .insert([{ user_id: uid, role: 'owner', text, source: 'app', client_id: clientId, status: 'pending', pending_since: since }])
      .select(COLS).single();
    // An overlapping call with the same clientId inserted first and is answering it.
    if (ins.error?.code === '23505') throw new ChatPending('Jarvis is already answering this message.');
    fail('sleipnir_chat insert failed', ins.error);
    mine = row(ins.data);
  }

  let reply: { text: string; keyboard?: unknown };
  try {
    reply = await deps.converse(mine.text);
  } catch (err) {
    const { error } = await db.from('sleipnir_chat').update({ status: 'failed', pending_since: null }).eq('id', mine.id);
    if (error) console.error(`sleipnir_chat mark failed: ${error.message ?? String(error)}`);
    throw err;
  }
  try {
    await deps.remember(mine.text, reply.text);
  } catch (err) {
    console.error('sleipnir: remember failed', err);
  }

  // Buttons can only be tapped in Telegram: they always go there, and the app says so.
  const buttons = Array.isArray(reply.keyboard) && reply.keyboard.length ? reply.keyboard : null;
  const shown = buttons ? `${appText(reply.text)}\n\n${CHOOSE_IN_TELEGRAM}` : appText(reply.text);
  const out = await db.from('sleipnir_chat')
    .insert([{ user_id: uid, role: 'jarvis', text: shown, source: 'app', reply_to: mine.id, status: 'ok' }]).select(COLS).single();
  fail('sleipnir_chat insert failed', out.error);
  const done = await db.from('sleipnir_chat').update({ status: 'ok', pending_since: null }).eq('id', mine.id);
  fail('sleipnir_chat update failed', done.error);
  mine = { ...mine, status: 'ok' };

  if (buttons || (await readPrefs(db, uid)).mirror_telegram) {
    const { error } = await db.from('life_outbox').insert([{
      user_id: uid, kind: 'sleipnir_chat',
      text: `<i>From the app</i>\n<b>You:</b> ${escapeHtml(mine.text)}\n<b>Jarvis:</b> ${escapeHtml(plainText(reply.text).trim())}`,
      buttons,
    }]);
    if (error) console.error(`sleipnir: telegram mirror failed: ${error.message ?? String(error)}`);
  }
  return { owner: mine, jarvis: row(out.data) };
}
