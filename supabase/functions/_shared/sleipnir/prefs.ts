// The owner's Sleipnir settings. No row means the defaults.
import { InputError, type Db, type Owner } from '../huginn/store.ts';

export type Prefs = { jarvis_may_adjust: boolean; mirror_telegram: boolean; units: 'km' | 'mi'; pulled_at: string | null };
export const DEFAULT_PREFS: Prefs = { jarvis_may_adjust: true, mirror_telegram: true, units: 'km', pulled_at: null };

export async function readPrefs(db: Db, userId: string): Promise<Prefs> {
  const { data, error } = await db.from('sleipnir_prefs').select('jarvis_may_adjust,mirror_telegram,units,pulled_at')
    .eq('user_id', userId).maybeSingle();
  if (error) throw new Error(`sleipnir_prefs read failed: ${error.message ?? String(error)}`);
  const r = (data ?? {}) as Partial<Prefs>;
  return {
    jarvis_may_adjust: typeof r.jarvis_may_adjust === 'boolean' ? r.jarvis_may_adjust : DEFAULT_PREFS.jarvis_may_adjust,
    mirror_telegram: typeof r.mirror_telegram === 'boolean' ? r.mirror_telegram : DEFAULT_PREFS.mirror_telegram,
    units: r.units === 'mi' ? 'mi' : 'km',
    pulled_at: typeof r.pulled_at === 'string' ? r.pulled_at : null,
  };
}

/** `prefs {jarvisMayAdjust?, mirrorTelegram?, units?}`: validates, upserts the given fields, returns the row. */
export async function savePrefs(db: Db, owner: Owner, body: unknown, now: Date): Promise<Prefs> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [key, col] of [['jarvisMayAdjust', 'jarvis_may_adjust'], ['mirrorTelegram', 'mirror_telegram']] as const) {
    if (b[key] === undefined) continue;
    if (typeof b[key] !== 'boolean') throw new InputError(`${key} must be true or false`);
    patch[col] = b[key];
  }
  if (b.units !== undefined) {
    if (b.units !== 'km' && b.units !== 'mi') throw new InputError('units must be "km" or "mi"');
    patch.units = b.units;
  }
  if (Object.keys(patch).length) {
    const { error } = await db.from('sleipnir_prefs')
      .upsert([{ user_id: owner.userId, ...patch, updated_at: now.toISOString() }], { onConflict: 'user_id' });
    if (error) throw new Error(`sleipnir_prefs upsert failed: ${error.message ?? String(error)}`);
  }
  return readPrefs(db, owner.userId);
}
