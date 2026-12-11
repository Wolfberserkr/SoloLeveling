import { describe, expect, it } from 'vitest';
import { ChatPending, handleChat, plainText, stripEmoji } from '../supabase/functions/_shared/sleipnir/chat.ts';
import { savePrefs } from '../supabase/functions/_shared/sleipnir/prefs.ts';
import { InputError } from '../supabase/functions/_shared/huginn/store.ts';
import { fakeDb } from './fixtures/fakeDb.ts';

const UID = 'u1';
const owner = { userId: UID, timezone: 'America/Aruba', prefs: {} };
const now = new Date('2026-12-10T15:00:00Z');
const CID = '7d0f3c2e-9b1a-4c55-8e2f-1a2b3c4d5e6f';

function deps(seed: Record<string, Record<string, unknown>[]> = {}, reply = 'Good call. <b>Easy spin</b> today 🚵') {
  const db = fakeDb(seed);
  const calls = { converse: 0, remember: [] as [string, string][] };
  return {
    db, calls,
    d: {
      db, owner, now,
      converse: async (_t: string) => { calls.converse++; return { text: reply }; },
      remember: async (u: string, r: string) => { calls.remember.push([u, r]); },
    },
  };
}

describe('text for the app', () => {
  it('strips emoji and collapses the gap', () => {
    expect(stripEmoji('Nice ride 🚵 today')).toBe('Nice ride today');
    expect(stripEmoji('☀️ Sunny')).toBe('Sunny');
    expect(stripEmoji('Plain')).toBe('Plain');
  });

  it('turns Telegram HTML into plain text', () => {
    expect(plainText('<b>Form</b> &amp; <i>fatigue</i> &lt;3 <a href="https://x.y">link</a>')).toBe('Form & fatigue <3 link');
  });
});

describe('handleChat', () => {
  it('stores both rows, remembers the exchange and returns plain text', async () => {
    const { db, calls, d } = deps();
    const r = await handleChat(d, '  How was my ride?  ', CID);
    expect(r.owner).toMatchObject({ role: 'owner', text: 'How was my ride?', source: 'app', client_id: CID, status: 'ok' });
    expect(r.jarvis).toMatchObject({ role: 'jarvis', text: 'Good call. Easy spin today', source: 'app', status: 'ok' });
    expect(calls.remember).toEqual([['How was my ride?', 'Good call. <b>Easy spin</b> today 🚵']]);
    expect(db.tables.sleipnir_chat).toHaveLength(2);
  });

  it('answers a retry with the same clientId from storage', async () => {
    const { calls, d } = deps();
    const a = await handleChat(d, 'Hi', CID);
    const b = await handleChat(d, 'Hi', CID);
    expect(calls.converse).toBe(1);
    expect(b).toEqual(a);
  });

  it('marks the owner row failed and rethrows when converse throws, then a retry answers it', async () => {
    const { db, calls, d } = deps();
    const bad = { ...d, converse: async () => { throw new Error('model down'); } };
    await expect(handleChat(bad, 'Hi', CID)).rejects.toThrow('model down');
    expect(db.tables.sleipnir_chat).toHaveLength(1);
    expect(db.tables.sleipnir_chat[0].status).toBe('failed');
    const r = await handleChat(d, 'Hi', CID);
    expect(calls.converse).toBe(1);
    expect(r.owner.status).toBe('ok');
    expect(db.tables.sleipnir_chat).toHaveLength(2);
  });

  it('mirrors the exchange to Telegram, HTML-escaped, when the pref is on (the default)', async () => {
    const { db, d } = deps({}, 'Keep it <b>easy</b> & short');
    await handleChat(d, 'Is 5 < 6?', CID);
    expect(db.tables.life_outbox).toHaveLength(1);
    expect(db.tables.life_outbox[0]).toMatchObject({
      user_id: UID, kind: 'sleipnir_chat',
      text: '<i>From the app</i>\n<b>You:</b> Is 5 &lt; 6?\n<b>Jarvis:</b> Keep it easy &amp; short',
    });
  });

  it('does not mirror when the pref is off', async () => {
    const { db, d } = deps({ sleipnir_prefs: [{ user_id: UID, mirror_telegram: false }] });
    await handleChat(d, 'Hi', CID);
    expect(db.tables.life_outbox ?? []).toHaveLength(0);
  });

  it('rejects empty, over-long or unidentified messages', async () => {
    const { d } = deps();
    await expect(handleChat(d, '   ', CID)).rejects.toBeInstanceOf(InputError);
    await expect(handleChat(d, 'x'.repeat(2001), CID)).rejects.toBeInstanceOf(InputError);
    await expect(handleChat(d, 'Hi', 'not-a-uuid')).rejects.toBeInstanceOf(InputError);
  });
});

describe('handleChat while a reply is still coming', () => {
  const gated = () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    return { gate, release };
  };

  it('does not ask twice when a retry overlaps the first call', async () => {
    const { db, calls, d } = deps();
    const { gate, release } = gated();
    const slow = { ...d, converse: async (t: string) => { await gate; return d.converse(t); } };
    const first = handleChat(slow, 'Hi', CID);
    await new Promise((r) => setTimeout(r, 0));
    await expect(handleChat(slow, 'Hi', CID)).rejects.toBeInstanceOf(ChatPending);
    release();
    const r = await first;
    expect(calls.converse).toBe(1);
    expect(r.owner.status).toBe('ok');
    expect(db.tables.sleipnir_chat.filter((x) => x.role === 'jarvis')).toHaveLength(1);
    expect(db.tables.life_outbox).toHaveLength(1);
    expect((await handleChat(d, 'Hi', CID)).jarvis.id).toBe(r.jarvis.id);
  });

  it('lets only one of two overlapping retries re-ask a failed message', async () => {
    const { db, calls, d } = deps({ sleipnir_chat: [{ id: 1, user_id: UID, role: 'owner', text: 'Hi', source: 'app', client_id: CID, status: 'failed', created_at: '2026-12-10T14:00:00Z' }] });
    const { gate, release } = gated();
    const slow = { ...d, converse: async (t: string) => { await gate; return d.converse(t); } };
    const first = handleChat(slow, 'Hi', CID);
    await new Promise((r) => setTimeout(r, 0));
    await expect(handleChat(slow, 'Hi', CID)).rejects.toBeInstanceOf(ChatPending);
    release();
    await first;
    expect(calls.converse).toBe(1);
    expect(db.tables.sleipnir_chat.filter((x) => x.role === 'jarvis')).toHaveLength(1);
  });

  it('re-asks a message left pending by a call that died', async () => {
    const { calls, d } = deps({ sleipnir_chat: [{ id: 1, user_id: UID, role: 'owner', text: 'Hi', source: 'app', client_id: CID, status: 'pending', pending_since: '2026-12-10T14:00:00.000Z', created_at: '2026-12-10T14:00:00Z' }] });
    const r = await handleChat(d, 'Hi', CID);
    expect(calls.converse).toBe(1);
    expect(r.owner.status).toBe('ok');
  });
});

describe('handleChat with Telegram buttons', () => {
  it('sends the buttons to Telegram even with the mirror off, and says so in the app', async () => {
    const { db, d } = deps({ sleipnir_prefs: [{ user_id: UID, mirror_telegram: false }] });
    const kb = [[{ text: 'Sat 09:00', data: 'slot:1' }]];
    const withKb = { ...d, converse: async () => ({ text: 'Pick a slot:', keyboard: kb }) };
    const r = await handleChat(withKb, 'Book the errands', CID);
    expect(db.tables.life_outbox).toHaveLength(1);
    expect(db.tables.life_outbox[0].buttons).toEqual(kb);
    expect(r.jarvis.text).toBe('Pick a slot:\n\nThe options are in Telegram.');
  });
});

describe('savePrefs', () => {
  it('merges onto the defaults and returns the row', async () => {
    const db = fakeDb();
    expect(await savePrefs(db, owner, { units: 'mi' }, now)).toMatchObject({ units: 'mi', mirror_telegram: true, jarvis_may_adjust: true });
    expect(await savePrefs(db, owner, { mirrorTelegram: false }, now)).toMatchObject({ units: 'mi', mirror_telegram: false });
    expect(db.tables.sleipnir_prefs).toHaveLength(1);
  });

  it('rejects bad values', async () => {
    const db = fakeDb();
    await expect(savePrefs(db, owner, { units: 'yards' }, now)).rejects.toBeInstanceOf(InputError);
    await expect(savePrefs(db, owner, { jarvisMayAdjust: 'yes' }, now)).rejects.toBeInstanceOf(InputError);
  });
});

describe('remember (life-bot/memory.ts)', () => {
  it('writes life_messages and, for Telegram, both sides into the app thread', async () => {
    const { remember } = await import('../supabase/functions/life-bot/memory.ts');
    const db = fakeDb();
    await remember(db, UID, 'Ride tomorrow?', '<b>Yes</b>, easy 🚴', 'telegram');
    expect(db.tables.life_messages.map((r) => r.role)).toEqual(['user', 'assistant']);
    expect(db.tables.sleipnir_chat).toMatchObject([
      { role: 'owner', text: 'Ride tomorrow?', source: 'telegram' },
      { role: 'jarvis', text: 'Yes, easy', source: 'telegram', reply_to: db.tables.sleipnir_chat[0].id },
    ]);
  });

  it('leaves the app thread alone for app messages, and survives a thread failure', async () => {
    const { remember } = await import('../supabase/functions/life-bot/memory.ts');
    const db = fakeDb();
    await remember(db, UID, 'Hi', 'Hello', 'app');
    expect(db.tables.life_messages).toHaveLength(2);
    expect(db.tables.sleipnir_chat ?? []).toHaveLength(0);

    const broken = { ...db, from: (t: string) => (t === 'sleipnir_chat' ? (() => { throw new Error('no table'); })() : db.from(t)) };
    await expect(remember(broken, UID, 'Hi', 'Hello', 'telegram')).resolves.toBeUndefined();
    expect(db.tables.life_messages).toHaveLength(4);
  });
});
