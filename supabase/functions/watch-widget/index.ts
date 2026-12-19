// ═════════════════════════════════════════════════════════════════════════
// watch-widget — "Next on your watch" cards for THE SYSTEM's Android
// home-screen widget (verify_jwt = false; the widget key is checked here).
//
//   POST, header x-widget-key   → 200 { builtAt, cards } | 401
//
// Read-only. The rules are in ../_shared/viking/widget.ts and watchCard.ts.
// ═════════════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, json } from '../_shared/auth.ts';
import { widgetReply, type WidgetStore } from '../_shared/viking/widget.ts';
import type { PlanCurrent } from '../_shared/viking/planner.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

const store: WidgetStore = {
  async userByHash(hash) {
    const { data, error } = await db.from('viking_docs').select('user_id')
      .eq('coll', 'widget').eq('data->>hash', hash).limit(1).maybeSingle();
    if (error) throw error;
    return (data as { user_id: string } | null)?.user_id ?? null;
  },
  async plan(userId) {
    const { data, error } = await db.from('viking_docs').select('data')
      .eq('user_id', userId).eq('coll', 'plan').eq('doc_id', 'current').maybeSingle();
    if (error) throw error;
    return ((data as { data: PlanCurrent } | null)?.data) ?? null;
  },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const r = await widgetReply(req.headers.get('x-widget-key'), store);
    return json(r.body, r.status);
  } catch (err) {
    console.error('watch-widget: request failed', err instanceof Error ? err.message : String(err));
    return json({ error: 'Internal error' }, 500);
  }
});
