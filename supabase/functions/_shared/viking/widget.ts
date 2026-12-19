// The watch-widget edge function's core (pure apart from the injected store).
// The Android home-screen widget sends its widget key; the key's SHA-256 hash is stored in
// viking_docs (coll 'widget'), so the raw key never sits in the database.
import type { PlanCurrent } from './planner.ts';
import { watchCards, type WatchDayCard } from './watchCard.ts';

export type WidgetStore = {
  userByHash(hash: string): Promise<string | null>;
  plan(userId: string): Promise<PlanCurrent | null>;
};

export type WidgetReply =
  | { status: 200; body: { builtAt: string | null; cards: WatchDayCard[] } }
  | { status: 401; body: { error: string } };

/** Lowercase hex SHA-256 of a widget key. */
export async function hashKey(key: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

const MIN_KEY = 32;

export async function widgetReply(key: string | null, store: WidgetStore): Promise<WidgetReply> {
  const denied = { status: 401, body: { error: 'Unknown widget key' } } as const;
  if (!key || key.length < MIN_KEY) return denied;
  const userId = await store.userByHash(await hashKey(key));
  if (!userId) return denied;
  const plan = await store.plan(userId);
  return { status: 200, body: { builtAt: plan?.builtAt ?? null, cards: watchCards(plan) } };
}
