import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeAppUrlOpenEvent {
  url: string;
}

export interface NativeConsumeLaunchUrlResult {
  url: string | null;
}

export interface CadreDeepLinkPluginContract {
  consumeLaunchUrl(): Promise<NativeConsumeLaunchUrlResult>;
  addListener(
    eventName: 'appUrlOpen',
    listenerFunc: (event: NativeAppUrlOpenEvent) => void
  ): Promise<PluginListenerHandle>;
}

export interface CadreDeepLinkBridge {
  isAvailable(): boolean;
  consumeLaunchUrl(): Promise<NativeConsumeLaunchUrlResult>;
  addAppUrlOpenListener(cb: (event: NativeAppUrlOpenEvent) => void): Promise<PluginListenerHandle>;
}

const APP_LINK_HOST = 'cadre.clarovi.io';

const CadreDeepLinkCapacitorPlugin = registerPlugin<CadreDeepLinkPluginContract>('CadreDeepLink');

let testBridgeOverride: CadreDeepLinkBridge | null = null;

export function setNativeDeepLinkBridgeForTests(bridge: CadreDeepLinkBridge | null): void {
  testBridgeOverride = bridge;
}

/**
 * Validates that an OS-dispatched URL matches a Cadre invite handoff:
 * `cadre://...`, silent legacy `bc2://...`, or verified App/Universal Links
 * on `cadre.clarovi.io` for `/connect` or `/pair`.
 */
export function isSupportedNativeDeepLinkUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('cadre://') || lower.startsWith('bc2://')) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== APP_LINK_HOST) return false;
    const path = parsed.pathname;
    return (
      path === '/connect' ||
      path.startsWith('/connect/') ||
      path === '/pair' ||
      path.startsWith('/pair/')
    );
  } catch {
    return false;
  }
}

const defaultNativeDeepLinkBridge: CadreDeepLinkBridge = {
  isAvailable(): boolean {
    try {
      return (
        Capacitor.isNativePlatform() &&
        Capacitor.isPluginAvailable('CadreDeepLink')
      );
    } catch {
      return false;
    }
  },
  consumeLaunchUrl: () => CadreDeepLinkCapacitorPlugin.consumeLaunchUrl(),
  addAppUrlOpenListener: (cb) => CadreDeepLinkCapacitorPlugin.addListener('appUrlOpen', cb),
};

export function getNativeDeepLinkBridge(): CadreDeepLinkBridge {
  return testBridgeOverride ?? defaultNativeDeepLinkBridge;
}
