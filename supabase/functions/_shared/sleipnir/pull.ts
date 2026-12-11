// `pull`: ask the Jarvis sync routine to run now, when its API trigger is
// configured, at most once per cooldown. The caller then runs compute().
import { addDays, localParts, safeTz, zonedTime } from '../lifeLogic.ts';
import type { Db, Owner } from '../huginn/store.ts';
import { SLEIPNIR } from './config.ts';
import { readPrefs } from './prefs.ts';

/** The routine runs at :09 of every third hour, 01:09 to 22:09 local. */
const RUN_HOURS = [1, 4, 7, 10, 13, 16, 19, 22];
const RUN_MINUTE = '09';

export function nextRunAt(now: Date, tz: string): string {
  const zone = safeTz(tz);
  const today = localParts(now, zone).date;
  for (const date of [today, addDays(today, 1)]) {
    for (const h of RUN_HOURS) {
      const t = zonedTime(date, `${String(h).padStart(2, '0')}:${RUN_MINUTE}`, zone);
      if (t.getTime() > now.getTime()) return t.toISOString();
    }
  }
  return zonedTime(addDays(today, 2), `0${RUN_HOURS[0]}:${RUN_MINUTE}`, zone).toISOString();
}

export type PullDeps = { db: Db; owner: Owner; fetch: typeof fetch; env: (k: string) => string | undefined; now: Date };

export async function handlePull(deps: PullDeps): Promise<{ fired: boolean; nextRunAt: string }> {
  const { db, owner, now } = deps;
  const next = nextRunAt(now, safeTz(owner.timezone));
  const url = deps.env('JARVIS_SYNC_TRIGGER_URL');
  const token = deps.env('JARVIS_SYNC_TRIGGER_TOKEN');
  if (!url || !token) return { fired: false, nextRunAt: next };

  const { pulled_at } = await readPrefs(db, owner.userId);
  if (pulled_at && now.getTime() - Date.parse(pulled_at) < SLEIPNIR.pullCooldownMin * 60_000) return { fired: false, nextRunAt: next };

  try {
    const res = await deps.fetch(url, {
      method: 'POST',
      // The routine fire endpoint (POST /v1/claude_code/routines/<trig_id>/fire) requires anthropic-version;
      // the beta header is the one its docs show.
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'Sync requested from the Huginn app.' }),
    });
    if (!res.ok) {
      console.error(`sleipnir: sync trigger answered ${res.status}`);
      return { fired: false, nextRunAt: next };
    }
  } catch (err) {
    console.error('sleipnir: sync trigger failed', err);
    return { fired: false, nextRunAt: next };
  }
  const { error } = await db.from('sleipnir_prefs')
    .upsert([{ user_id: owner.userId, pulled_at: now.toISOString(), updated_at: now.toISOString() }], { onConflict: 'user_id' });
  if (error) console.error(`sleipnir: pulled_at not saved: ${error.message ?? String(error)}`);
  return { fired: true, nextRunAt: next };
}
