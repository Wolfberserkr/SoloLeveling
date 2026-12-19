import { describe, expect, it } from 'vitest';
import { linkWidget, randomKey, syncWidget, unlinkWidget, type LinkDeps } from '@/features/viking/widgetLink';
import { hashKey } from '../supabase/functions/_shared/viking/widget.ts';

const KEY = 'K'.repeat(43);

function deps(o: { hasKey?: boolean; putFails?: boolean; delFails?: boolean; stored?: string } = {}) {
  const calls: Array<[string, unknown]> = [];
  const mem = new Map<string, string>(o.stored ? [['widget-doc', o.stored]] : []);
  const d: LinkDeps = {
    bridge: {
      status: async () => ({ hasKey: o.hasKey ?? false }),
      setKey: async (x) => { calls.push(['setKey', x]); },
      clear: async () => { calls.push(['clear', null]); },
    },
    putDoc: async (id, data) => { calls.push(['putDoc', { id, data }]); if (o.putFails) throw new Error('offline'); },
    delDoc: async (id) => { calls.push(['delDoc', id]); if (o.delFails) throw new Error('offline'); },
    store: { get: (k) => mem.get(k) ?? null, set: (k, v) => { mem.set(k, v); }, del: (k) => { mem.delete(k); } },
    randomKey: () => KEY,
    now: () => new Date('2026-12-19T12:00:00Z'),
    url: 'https://x.supabase.co',
    anonKey: 'anon',
  };
  return { d, calls, mem };
}

describe('widget link', () => {
  it('does nothing when the phone already holds a key', async () => {
    const { d, calls } = deps({ hasKey: true });
    expect(await linkWidget(d)).toBe('already');
    expect(calls).toEqual([]);
  });

  it('stores the hash before handing the key to the phone', async () => {
    const { d, calls, mem } = deps();
    const h = await hashKey(KEY);
    expect(await linkWidget(d)).toBe('linked');
    expect(calls.map(([n]) => n)).toEqual(['putDoc', 'setKey']);
    // one doc per owner: a new key overwrites the old one, so the old key stops working
    expect(calls[0][1]).toEqual({ id: 'key', data: { hash: h, createdAt: '2026-12-19T12:00:00.000Z' } });
    expect(calls[1][1]).toEqual({ key: KEY, url: 'https://x.supabase.co', anonKey: 'anon' });
    expect(mem.get('widget-doc')).toBe('key');
  });

  it('never hands over a key whose hash failed to save', async () => {
    const { d, calls } = deps({ putFails: true });
    await expect(linkWidget(d)).rejects.toThrow('offline');
    expect(calls.some(([n]) => n === 'setKey')).toBe(false);
  });

  it('unlinks even when the doc delete fails offline', async () => {
    const { d, calls, mem } = deps({ delFails: true, stored: 'key_abc' });
    await expect(unlinkWidget(d)).resolves.toBeUndefined();
    expect(calls).toEqual([['delDoc', 'key_abc'], ['clear', null]]);
    expect(mem.has('widget-doc')).toBe(false);
  });

  it('makes 43-character base64url keys', () => {
    const a = randomKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomKey()).not.toBe(a);
  });

  it('relinks and refreshes after each plan load, so a lost key comes back without a restart', async () => {
    const { d, calls } = deps();
    await syncWidget(d, async () => { calls.push(['refresh', null]); });
    expect(calls.map(([n]) => n)).toEqual(['putDoc', 'setKey', 'refresh']);
  });

  it('still refreshes when relinking fails', async () => {
    const { d, calls } = deps({ putFails: true });
    await expect(syncWidget(d, async () => { calls.push(['refresh', null]); })).resolves.toBeUndefined();
    expect(calls.map(([n]) => n)).toEqual(['putDoc', 'refresh']);
  });
});
