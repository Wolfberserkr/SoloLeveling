// ═════════════════════════════════════════════════════════════════════════
// huginn — readiness, forecast, checklist and stat levels for the Huginn
// Android app (verify_jwt = false; auth is checked here).
//
//   POST {action:"compute"}               x-cron-secret (pg_cron, every 30 min) or the owner's JWT
//   POST {action:"tick", itemId, done}    owner's JWT: tick a checklist item, then compute
//   POST {action:"weights", weighIns}     owner's JWT: add Health Connect weigh-ins, then compute
//
// Sleipnir (trail riding and strength; compute also fills the sleipnir_* tables):
//   POST {action:"chat", text, clientId}  owner's JWT: ask Jarvis (life-bot's converse()); one thread
//                                         with Telegram; idempotent on clientId → {owner, jarvis}, or 409
//                                         {pending:true} while that message is still being answered
//   POST {action:"prefs", jarvisMayAdjust?, mirrorTelegram?, units?}
//                                         owner's JWT: save Sleipnir settings → the prefs row
//   POST {action:"pull"}                  owner's JWT: fire the Jarvis sync routine's API trigger when
//                                         JARVIS_SYNC_TRIGGER_URL/_TOKEN are set (once per 15 min),
//                                         then compute → {fired, nextRunAt}
//
// The owner is the single life_profile row linked to Telegram. All rules are
// in ../_shared/huginn/ and ../_shared/sleipnir/ (pure, unit-tested); the
// database side is their store.ts.
// ═════════════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, HttpError, json, requireUser } from '../_shared/auth.ts';
import { addWeighIns, applyTick, compute, InputError, loadOwner } from '../_shared/huginn/store.ts';
import { parseWeighIns } from '../_shared/huginn/weights.ts';
import { localParts, safeTz } from '../_shared/lifeLogic.ts';
// The compare-and-set viking_docs merge every life-bot writer uses (retries a lost updated_at race).
import { mergeDoc } from '../life-bot/viking.ts';
// Jarvis itself, so the app's chat gets the same answers and memory as Telegram.
import { converse } from '../life-bot/agent.ts';
import { remember } from '../life-bot/memory.ts';
import { ChatPending, handleChat } from '../_shared/sleipnir/chat.ts';
import { savePrefs } from '../_shared/sleipnir/prefs.ts';
import { handlePull } from '../_shared/sleipnir/pull.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

type Body = { action?: unknown; itemId?: unknown; done?: unknown; weighIns?: unknown; text?: unknown; clientId?: unknown };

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
      case 'chat': {
        if (viaCron) throw new HttpError(403, 'chat needs the owner\'s session');
        const now = new Date();
        const tz = safeTz(owner.timezone);
        const ctx = { db, userId: owner.userId, tz, today: localParts(now, tz).date };
        const r = await handleChat({
          db, owner, now,
          converse: (text) => converse(ctx, text),
          remember: (u, reply) => remember(db, owner.userId, u, reply, 'app'),
        }, String(body.text ?? ''), String(body.clientId ?? ''));
        return json(r);
      }
      case 'prefs': {
        if (viaCron) throw new HttpError(403, 'prefs needs the owner\'s session');
        return json(await savePrefs(db, owner, body, new Date()));
      }
      case 'pull': {
        if (viaCron) throw new HttpError(403, 'pull needs the owner\'s session');
        const r = await handlePull({ db, owner, fetch, env: (k) => Deno.env.get(k), now: new Date() });
        await compute(db, owner);
        return json(r);
      }
      default:
        throw new HttpError(400, 'Unknown action');
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (err instanceof InputError) return json({ error: err.message }, 400);
    // A chat retry while the first call is still answering: the reply arrives over realtime.
    if (err instanceof ChatPending) return json({ error: err.message, pending: true }, 409);
    console.error('huginn: request failed', err);
    return json({ error: 'Internal error' }, 500);
  }
});
