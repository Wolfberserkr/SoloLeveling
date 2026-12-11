// The app's Jarvis chat: one thread (sleipnir_chat) shared with Telegram.
// Replies come from life-bot's converse(), passed in so this stays testable.
import { escapeHtml } from '../lifeLogic.ts';
import { InputError, type Db, type Owner } from '../huginn/store.ts';
import { readPrefs } from './prefs.ts';

export type ChatRow = {
  id: number; role: 'owner' | 'jarvis'; text: string; source: 'app' | 'telegram';
  client_id: string | null; status: 'ok' | 'failed'; created_at: string;
};

const MAX_TEXT = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = 'id,role,text,source,client_id,status,created_at';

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
  converse: (text: string) => Promise<{ text: string }>;
  remember: (userText: string, reply: string) => Promise<void>;
  now: Date;
};

/**
 * `chat {text, clientId}`. Idempotent on clientId: a retry returns the stored reply, and a retry of a
 * failed message asks again. A converse() failure marks the owner row failed and rethrows.
 */
export async function handleChat(deps: ChatDeps, rawText: string, clientId: string, retried = false): Promise<{ owner: ChatRow; jarvis: ChatRow }> {
  const { db, owner } = deps;
  const uid = owner.userId;
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (!text || text.length > MAX_TEXT) throw new InputError(`text must be 1–${MAX_TEXT} characters`);
  if (typeof clientId !== 'string' || !UUID.test(clientId)) throw new InputError('clientId must be a UUID');

  const seen = await db.from('sleipnir_chat').select(COLS).eq('user_id', uid).eq('client_id', clientId).maybeSingle();
  fail('sleipnir_chat read failed', seen.error);
  let mine: ChatRow;
  if (seen.data) {
    mine = row(seen.data);
    const prior = await db.from('sleipnir_chat').select(COLS).eq('user_id', uid).eq('reply_to', mine.id).eq('role', 'jarvis')
      .order('id').limit(1).maybeSingle();
    fail('sleipnir_chat read failed', prior.error);
    if (prior.data) return { owner: mine, jarvis: row(prior.data) };
    if (mine.status === 'failed') {
      const { error } = await db.from('sleipnir_chat').update({ status: 'ok' }).eq('id', mine.id);
      fail('sleipnir_chat update failed', error);
      mine = { ...mine, status: 'ok' };
    }
  } else {
    const ins = await db.from('sleipnir_chat')
      .insert([{ user_id: uid, role: 'owner', text, source: 'app', client_id: clientId, status: 'ok' }]).select(COLS).single();
    // A concurrent retry won the insert: answer from its row.
    if (ins.error?.code === '23505' && !retried) return handleChat(deps, rawText, clientId, true);
    fail('sleipnir_chat insert failed', ins.error);
    mine = row(ins.data);
  }

  let reply: string;
  try {
    reply = (await deps.converse(mine.text)).text;
  } catch (err) {
    const { error } = await db.from('sleipnir_chat').update({ status: 'failed' }).eq('id', mine.id);
    if (error) console.error(`sleipnir_chat mark failed: ${error.message ?? String(error)}`);
    throw err;
  }
  try {
    await deps.remember(mine.text, reply);
  } catch (err) {
    console.error('sleipnir: remember failed', err);
  }

  const out = await db.from('sleipnir_chat')
    .insert([{ user_id: uid, role: 'jarvis', text: appText(reply), source: 'app', reply_to: mine.id, status: 'ok' }]).select(COLS).single();
  fail('sleipnir_chat insert failed', out.error);

  if ((await readPrefs(db, uid)).mirror_telegram) {
    const { error } = await db.from('life_outbox').insert([{
      user_id: uid, kind: 'sleipnir_chat',
      text: `<i>From the app</i>\n<b>You:</b> ${escapeHtml(mine.text)}\n<b>Jarvis:</b> ${escapeHtml(plainText(reply).trim())}`,
    }]);
    if (error) console.error(`sleipnir: telegram mirror failed: ${error.message ?? String(error)}`);
  }
  return { owner: mine, jarvis: row(out.data) };
}
