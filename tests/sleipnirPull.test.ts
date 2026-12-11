import { describe, expect, it } from 'vitest';
import { handlePull, nextRunAt } from '../supabase/functions/_shared/sleipnir/pull.ts';
import { fakeDb } from './fixtures/fakeDb.ts';

const owner = { userId: 'u1', timezone: 'America/Aruba', prefs: {} };
// Aruba is UTC−4 all year.
const at = (local: string) => new Date(`${local}-04:00`);

describe('nextRunAt', () => {
  it('is the next :09 of hours 01, 04, …, 22 local', () => {
    expect(nextRunAt(at('2026-12-10T11:30:00'), 'America/Aruba')).toBe(at('2026-12-10T13:09:00').toISOString());
    expect(nextRunAt(at('2026-12-10T22:30:00'), 'America/Aruba')).toBe(at('2026-12-11T01:09:00').toISOString());
    expect(nextRunAt(at('2026-12-10T13:09:00'), 'America/Aruba')).toBe(at('2026-12-10T16:09:00').toISOString());
    expect(nextRunAt(at('2026-12-10T00:10:00'), 'America/Aruba')).toBe(at('2026-12-10T01:09:00').toISOString());
  });
});

describe('handlePull', () => {
  const secrets = { JARVIS_SYNC_TRIGGER_URL: 'https://example.test/fire', JARVIS_SYNC_TRIGGER_TOKEN: 'tok' } as Record<string, string>;
  const spy = () => {
    const calls: [string, RequestInit][] = [];
    const f = (async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    return { calls, f };
  };

  it('does not fire without the secrets', async () => {
    const { calls, f } = spy();
    const now = at('2026-12-10T11:30:00');
    const r = await handlePull({ db: fakeDb(), owner, fetch: f, env: () => undefined, now });
    expect(r).toEqual({ fired: false, nextRunAt: nextRunAt(now, 'America/Aruba') });
    expect(calls).toHaveLength(0);
  });

  it('fires once with the bearer token, then waits out the cooldown', async () => {
    const { calls, f } = spy();
    const db = fakeDb();
    const env = (k: string) => secrets[k];
    const t0 = at('2026-12-10T11:30:00');
    expect((await handlePull({ db, owner, fetch: f, env, now: t0 })).fired).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('https://example.test/fire');
    expect(calls[0][1].method).toBe('POST');
    const headers = calls[0][1].headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tok');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-beta']).toBe('experimental-cc-routine-2026-04-01');
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(calls[0][1].body)).text).toMatch(/Huginn app/);

    expect((await handlePull({ db, owner, fetch: f, env, now: new Date(t0.getTime() + 14 * 60_000) })).fired).toBe(false);
    expect(calls).toHaveLength(1);
    expect((await handlePull({ db, owner, fetch: f, env, now: new Date(t0.getTime() + 15 * 60_000) })).fired).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('reports not fired, and keeps the cooldown open, when the trigger fails', async () => {
    const db = fakeDb();
    const f = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
    const r = await handlePull({ db, owner, fetch: f, env: (k) => secrets[k], now: at('2026-12-10T11:30:00') });
    expect(r.fired).toBe(false);
    expect(db.tables.sleipnir_prefs?.[0]?.pulled_at ?? null).toBeNull();
  });
});
