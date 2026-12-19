// The native side of THE SYSTEM's Android home-screen widget ("Next on your watch"):
// WidgetBridgePlugin.java in android/. Every call must be guarded by `isNative`.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface WidgetBridgePlugin {
  status(): Promise<{ hasKey: boolean }>;
  setKey(o: { key: string; url: string; anonKey: string }): Promise<void>;
  clear(): Promise<void>;
  refresh(): Promise<void>;
  takeLaunchTab(): Promise<{ tab: string | null }>;
  addListener(event: 'openTab', cb: (e: { tab: string }) => void): Promise<PluginListenerHandle>;
}

export const WidgetBridge = registerPlugin<WidgetBridgePlugin>('WidgetBridge');
export const isNative = Capacitor.isNativePlatform();
