import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SLEIPNIR } from '../supabase/functions/_shared/sleipnir/config.ts';

const migration = readFileSync(new URL('../supabase/migrations/0043_sleipnir.sql', import.meta.url), 'utf8');

describe('sleipnir config', () => {
  it('has the fixed constants from the spec', () => {
    expect(SLEIPNIR.zoneFactor).toHaveLength(5);
    expect(SLEIPNIR.ctlDays).toBe(42);
    expect(SLEIPNIR.atlDays).toBe(7);
    expect(SLEIPNIR.gymSessionLoad).toBe(60);
  });
});

describe('0043_sleipnir migration', () => {
  it.each(['sleipnir_rides', 'sleipnir_daily_load', 'sleipnir_plan', 'sleipnir_chat', 'sleipnir_prefs'])('creates %s with owner RLS', (t) => {
    expect(migration).toContain(`create table if not exists public.${t}`);
    expect(migration).toContain(`alter table public.${t} enable row level security`);
    expect(migration).toContain(`grant select on public.${t} to authenticated`);
  });

  it('adds the chat to realtime and has the pull cooldown column', () => {
    expect(migration).toContain('alter publication supabase_realtime add table public.sleipnir_chat');
    expect(migration).toContain('pulled_at');
  });

  it('never deletes and never alters an existing table', () => {
    expect(migration.toLowerCase()).not.toMatch(/delete\s+from/);
    expect(migration.toLowerCase()).not.toMatch(/alter table public\.(?!sleipnir_)/);
  });
});
