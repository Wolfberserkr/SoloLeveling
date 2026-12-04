// ═════════════════════════════════════════════════════════════════════════
// huginn — readiness, forecast, checklist and stat levels for the Huginn
// Android app (verify_jwt = false; auth is checked here).
//
//   POST {action:"compute"}               x-cron-secret (pg_cron, every 30 min) or the owner's JWT
//   POST {action:"tick", itemId, done}    owner's JWT: tick a checklist item, then compute
//   POST {action:"weights", weighIns}     owner's JWT: add Health Connect weigh-ins, then compute
//
// The owner is the single life_profile row linked to Telegram. All rules are
// in ../_shared/huginn/ (pure, unit-tested); the database side is store.ts.
// ═════════════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, HttpError, json, requireUser } from '../_shared/auth.ts';
import { addWeighIns, applyTick, compute, InputError, loadOwner } from '../_shared/huginn/store.ts';
import { parseWeighIns } from '../_shared/huginn/weights.ts';
import { localParts, safeTz } from '../_shared/lifeLogic.ts';
// The compare-and-set viking_docs merge every life-bot writer uses (retries a lost updated_at race).
import { mergeDoc } from '../life-bot/viking.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

type Body = { action?: unknown; itemId?: unknown; done?: unknown; weighIns?: unknown };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    // A request carrying x-cron-secret is judged on it alone; anything else needs the owner's JWT.
    const cronHeader = req.headers.get('x-cron-secret');
    let viaCron = false;
    let userId: string | null = null;
    if (cronHeader !== null) {
      const secret = Deno.env.get('CRON_SECRET');
      if (!secret || cronHeader !== secret) throw new HttpError(403, 'Forbidden');
      viaCron = true;
    } else {
      userId = (await requireUser(req)).id;
    }

    const owner = await loadOwner(db);
    if (!owner) throw new HttpError(viaCron ? 404 : 403, viaCron ? 'No linked Life Assistant owner' : 'Forbidden');
    if (!viaCron && userId !== owner.userId) throw new HttpError(403, 'Forbidden');

    const body = (await req.json().catch(() => ({}))) as Body;
    switch (body.action) {
      case 'compute': {
        const r = await compute(db, owner);
        return json({ ok: true, today: r.today, events: r.events });
      }
      case 'tick': {
        if (viaCron) throw new HttpError(403, 'tick needs the owner\'s session');
        if (typeof body.itemId !== 'string' || typeof body.done !== 'boolean') {
          throw new HttpError(400, 'tick needs itemId (string) and done (boolean)');
        }
        await applyTick(db, owner, body.itemId, body.done, mergeDoc);
        const r = await compute(db, owner);
        return json(r.day);
      }
      case 'weights': {
        if (viaCron) throw new HttpError(403, 'weights needs the owner\'s session');
        let weighIns;
        try {
          // Local calendar date; the ±window in parseWeighIns absorbs a wake-to-wake day boundary.
          weighIns = parseWeighIns(body.weighIns, localParts(new Date(), safeTz(owner.timezone)).date);
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : String(err));
        }
        const added = await addWeighIns(db, owner, weighIns);
        await compute(db, owner);
        return json({ ok: true, added });
      }
      default:
        throw new HttpError(400, 'Unknown action');
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (err instanceof InputError) return json({ error: err.message }, 400);
    console.error('huginn: request failed', err);
    return json({ error: 'Internal error' }, 500);
  }
});
