import { useEffect, useRef } from 'react';
import {
  getNativeDeepLinkBridge,
  isSupportedNativeDeepLinkUrl,
  type CadreDeepLinkBridge,
} from '@/src/native/cadreDeepLinkBridge';
import { parseBc2PairUri, type Bc2PairingSession } from '@/src/utils/bc2Pairing';

const DEDUPE_WINDOW_MS = 3000;

export interface InitialPairingState {
  fromUrl: boolean;
  session: Bc2PairingSession | null;
}

export interface NativeDeepLinkControllerOptions {
  bridge: CadreDeepLinkBridge;
  onPairSession: (session: Bc2PairingSession) => void | Promise<unknown>;
  onDeepLinkError?: (message: string) => void;
  now?: () => number;
  dedupeWindowMs?: number;
}

export interface NativeDeepLinkController {
  handleIncomingUrl(rawUrl: string): boolean;
  start(): () => void;
}

/**
 * Pure controller encapsulating native cold-launch (`consumeLaunchUrl`) and
 * warm-launch (`appUrlOpen`) deep-link delivery with short-window deduplication
 * so identical URLs emitted by both paths never trigger duplicate pairings.
 */
export function createNativeDeepLinkController({
  bridge,
  onPairSession,
  onDeepLinkError,
  now = () => Date.now(),
  dedupeWindowMs = DEDUPE_WINDOW_MS,
}: NativeDeepLinkControllerOptions): NativeDeepLinkController {
  let lastUrl: string | null = null;
  let lastAt = 0;

  const handleIncomingUrl = (rawUrl: string): boolean => {
    const trimmed = rawUrl.trim();
    if (!isSupportedNativeDeepLinkUrl(trimmed)) {
      return false;
    }
    const ts = now();
    if (lastUrl === trimmed && ts - lastAt < dedupeWindowMs) {
      return false;
    }
    lastUrl = trimmed;
    lastAt = ts;

    const parsed = parseBc2PairUri(trimmed);
    if (!parsed.ok) {
      onDeepLinkError?.(parsed.error);
      return false;
    }
    void onPairSession(parsed.session);
    return true;
  };

  const start = (): (() => void) => {
    if (!bridge.isAvailable()) {
      return () => undefined;
    }

    let disposed = false;
    let removeListener: (() => Promise<void> | void) | null = null;

    void bridge
      .addAppUrlOpenListener((event) => {
        if (disposed || !event?.url) return;
        handleIncomingUrl(event.url);
      })
      .then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          removeListener = () => handle.remove();
        }
      })
      .catch(() => undefined);

    void bridge
      .consumeLaunchUrl()
      .then((res) => {
        if (disposed || !res?.url) return;
        handleIncomingUrl(res.url);
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      const fn = removeListener;
      removeListener = null;
      if (fn) {
        void fn();
      }
    };
  };

  return { handleIncomingUrl, start };
}

export interface UseNativeDeepLinkOptions {
  initialPairing: InitialPairingState;
  onPairSession: (session: Bc2PairingSession) => void | Promise<unknown>;
  onDeepLinkError?: (message: string) => void;
  bridge?: CadreDeepLinkBridge;
}

/**
 * Handles both web initial `/pair#` / `/connect#` URL cleanup+pairing and
 * native Capacitor OS deep-link handoff (`cadre://`, `bc2://`, App/Universal Links).
 */
export function useNativeDeepLink({
  initialPairing,
  onPairSession,
  onDeepLinkError,
  bridge,
}: UseNativeDeepLinkOptions): void {
  const initialSyncedRef = useRef(false);
  const onPairRef = useRef(onPairSession);
  const onErrorRef = useRef(onDeepLinkError);

  useEffect(() => {
    onPairRef.current = onPairSession;
    onErrorRef.current = onDeepLinkError;
  }, [onPairSession, onDeepLinkError]);

  useEffect(() => {
    if (initialSyncedRef.current) return;
    if (typeof window !== 'undefined') {
      const path = window.location.pathname;
      const hasPairRoute =
        path.endsWith('/pair') ||
        path.endsWith('/connect') ||
        window.location.hash.includes('token=bc2_up_') ||
        window.location.search.includes('token=bc2_up_');
      if (hasPairRoute) {
        window.history.replaceState(null, '', '/app');
      }
    }
    if (initialPairing.fromUrl && initialPairing.session) {
      initialSyncedRef.current = true;
      queueMicrotask(() => {
        void onPairRef.current(initialPairing.session!);
      });
    }
  }, [initialPairing.fromUrl, initialPairing.session]);

  useEffect(() => {
    const activeBridge = bridge ?? getNativeDeepLinkBridge();
    const controller = createNativeDeepLinkController({
      bridge: activeBridge,
      onPairSession: (session) => onPairRef.current(session),
      onDeepLinkError: (msg) => onErrorRef.current?.(msg),
    });
    return controller.start();
  }, [bridge]);
}
