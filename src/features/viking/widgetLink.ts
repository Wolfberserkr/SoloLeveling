// Links the Android widget to the signed-in owner without sharing the app's Supabase session:
// a random widget key lives on the phone, its SHA-256 hash in viking_docs (coll 'widget').
// The watch-widget edge function swaps the key for the plan's cards.
import { hashKey } from '../../../supabase/functions/_shared/viking/widget.ts';
import type { WidgetBridgePlugin } from '@/lib/widgetBridge';

export type LinkDeps = {
  bridge: Pick<WidgetBridgePlugin, 'status' | 'setKey' | 'clear'>;
  putDoc(docId: string, data: { hash: string; createdAt: string }): Promise<void>;
  delDoc(docId: string): Promise<void>;
  store: { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void };
  randomKey(): string;
  now(): Date;
  url: string;
  anonKey: string;
};

const DOC = 'widget-doc';
/** One key doc per owner: linking again overwrites it, so an old key (another install, a backup) stops working. */
const KEY_DOC = 'key';

/** 32 random bytes as unpadded base64url (43 characters). */
export function randomKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Give the phone a widget key, once. The hash is saved first, so the phone never holds a key the server can't check. */
export async function linkWidget(d: LinkDeps): Promise<'linked' | 'already'> {
  if ((await d.bridge.status()).hasKey) return 'already';
  const key = d.randomKey();
  const hash = await hashKey(key);
  const docId = KEY_DOC;
  await d.putDoc(docId, { hash, createdAt: d.now().toISOString() });
  await d.bridge.setKey({ key, url: d.url, anonKey: d.anonKey });
  d.store.set(DOC, docId);
  return 'linked';
}

/** After each good plan load: relink if the phone has no key (first open, or it was refused), then redraw the widget. */
export async function syncWidget(d: LinkDeps, refresh: () => Promise<void>): Promise<void> {
  try { await linkWidget(d); } catch { /* offline or refused: tried again on the next load */ }
  await refresh();
}

/** Forget the widget key (before sign-out). A failed delete leaves a harmless orphan: the phone no longer holds the key. */
export async function unlinkWidget(d: LinkDeps): Promise<void> {
  const docId = d.store.get(DOC);
  if (docId) {
    try { await d.delDoc(docId); } catch { /* offline: the key is gone from the phone anyway */ }
  }
  await d.bridge.clear();
  d.store.del(DOC);
}
