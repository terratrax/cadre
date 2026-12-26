export type WakeLockStatus = 'unsupported' | 'idle' | 'active' | 'error';

export interface WakeLockSentinelLike {
  readonly released: boolean;
  readonly type?: string;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockNavigatorLike {
  wakeLock?: WakeLockApiLike;
}

export interface DocumentVisibilityLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener?(type: 'visibilitychange', listener: () => void): void;
  removeEventListener?(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockState {
  supported: boolean;
  status: WakeLockStatus;
  shouldHold: boolean;
  reacquireCount: number;
  lastError: string | null;
}

export interface WakeLockManagerDeps {
  navigator?: WakeLockNavigatorLike | null;
  document?: DocumentVisibilityLike | null;
  onStateChange?: (state: WakeLockState) => void;
}

export interface WakeLockManager {
  request(): Promise<boolean>;
  release(): Promise<void>;
  handleVisibilityChange(): Promise<boolean>;
  getState(): WakeLockState;
  dispose(): void;
}

export type TiltPermissionState = 'unsupported' | 'prompt' | 'granted' | 'denied';

export interface DeviceOrientationEventLike {
  readonly beta: number | null;
  readonly alpha?: number | null;
  readonly gamma?: number | null;
}

export interface DeviceOrientationEventConstructorLike {
  requestPermission?: () => Promise<'granted' | 'denied' | string>;
}

export interface WindowEventTargetLike {
  addEventListener(type: 'deviceorientation', listener: (event: DeviceOrientationEventLike) => void): void;
  removeEventListener(type: 'deviceorientation', listener: (event: DeviceOrientationEventLike) => void): void;
  screen?: { orientation?: { angle?: number } };
  orientation?: number;
}

export interface TiltManagerState {
  supported: boolean;
  permissionState: TiltPermissionState;
  tiltDeg: number;
  sampleRateHz: number;
  hasReceivedSample: boolean;
  listenerAttached: boolean;
  lastError: string | null;
}

export interface TiltManagerDeps {
  window?: WindowEventTargetLike | null;
  DeviceOrientationEvent?: DeviceOrientationEventConstructorLike | null;
  nowFn?: () => number;
  onTiltChange?: (tiltDeg: number) => void;
  onStateChange?: (state: TiltManagerState) => void;
}

export interface TiltManager {
  requestPermission(): Promise<TiltPermissionState>;
  getState(): TiltManagerState;
  dispose(): void;
}

interface GlobalWithCapabilities {
  navigator?: WakeLockNavigatorLike;
  document?: DocumentVisibilityLike;
  window?: WindowEventTargetLike;
  DeviceOrientationEvent?: DeviceOrientationEventConstructorLike;
}

function getDefaultGlobals(): GlobalWithCapabilities {
  return typeof globalThis !== 'undefined' ? (globalThis as unknown as GlobalWithCapabilities) : {};
}

export function createWakeLockManager(deps: WakeLockManagerDeps = {}): WakeLockManager {
  const globals = getDefaultGlobals();
  const nav = 'navigator' in deps ? deps.navigator : globals.navigator;
  const doc = 'document' in deps ? deps.document : globals.document;
  const supported = Boolean(nav?.wakeLock && typeof nav.wakeLock.request === 'function');

  let status: WakeLockStatus = supported ? 'idle' : 'unsupported';
  let shouldHold = false;
  let reacquireCount = 0;
  let lastError: string | null = null;
  let activeSentinel: WakeLockSentinelLike | null = null;
  let explicitReleasing = false;
  let disposed = false;
  let inFlightAcquire: Promise<boolean> | null = null;

  const getState = (): WakeLockState => ({
    supported,
    status,
    shouldHold,
    reacquireCount,
    lastError,
  });

  const emitState = () => {
    if (disposed) return;
    deps.onStateChange?.(getState());
  };

  const detachSentinelListener = (sentinel: WakeLockSentinelLike | null) => {
    if (!sentinel || typeof sentinel.removeEventListener !== 'function') return;
    try {
      sentinel.removeEventListener('release', onSentinelRelease);
    } catch {
      // Ignore cleanup errors on stale sentinels
    }
  };

  const isVisible = (): boolean => {
    if (!doc) return true;
    return doc.visibilityState === 'visible';
  };

  const onSentinelRelease = () => {
    const releasedSentinel = activeSentinel;
    detachSentinelListener(releasedSentinel);
    activeSentinel = null;

    if (disposed || explicitReleasing) return;

    if (shouldHold) {
      status = 'idle';
      emitState();
      if (isVisible()) {
        void acquireLock(true);
      }
    } else {
      status = supported ? 'idle' : 'unsupported';
      emitState();
    }
  };

  const acquireLock = async (isReacquire: boolean): Promise<boolean> => {
    if (disposed) return false;
    if (!supported || !nav?.wakeLock) {
      status = 'unsupported';
      emitState();
      return false;
    }

    if (activeSentinel && !activeSentinel.released) {
      status = 'active';
      lastError = null;
      emitState();
      return true;
    }

    if (inFlightAcquire) {
      return inFlightAcquire;
    }

    inFlightAcquire = (async () => {
      try {
        const sentinel = await nav.wakeLock!.request('screen');
        if (disposed || !shouldHold) {
          try {
            await sentinel.release();
          } catch {
            // Ignore release error if caller cancelled before resolve
          }
          return false;
        }

        detachSentinelListener(activeSentinel);
        activeSentinel = sentinel;
        if (typeof sentinel.addEventListener === 'function') {
          sentinel.addEventListener('release', onSentinelRelease);
        }

        status = 'active';
        lastError = null;
        if (isReacquire) {
          reacquireCount += 1;
        }
        emitState();
        return true;
      } catch (err) {
        status = 'error';
        lastError = err instanceof Error ? err.message : String(err);
        emitState();
        return false;
      } finally {
        inFlightAcquire = null;
      }
    })();

    return inFlightAcquire;
  };

  const handleVisibilityChange = async (): Promise<boolean> => {
    if (disposed || !shouldHold) return false;
    if (!isVisible()) return false;
    if (activeSentinel && !activeSentinel.released) return true;
    return acquireLock(true);
  };

  const onVisibilityEvent = () => {
    void handleVisibilityChange();
  };

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibilityEvent);
  }

  const request = async (): Promise<boolean> => {
    if (disposed) return false;
    shouldHold = true;
    if (!supported) {
      status = 'unsupported';
      emitState();
      return false;
    }
    return acquireLock(false);
  };

  const release = async (): Promise<void> => {
    shouldHold = false;
    const sentinel = activeSentinel;
    activeSentinel = null;
    if (sentinel) {
      explicitReleasing = true;
      detachSentinelListener(sentinel);
      try {
        if (!sentinel.released) {
          await sentinel.release();
        }
      } catch {
        // Ignore release errors if OS already invalidated the sentinel
      } finally {
        explicitReleasing = false;
      }
    }
    status = supported ? 'idle' : 'unsupported';
    lastError = null;
    emitState();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVisibilityEvent);
    }
    void release();
  };

  return {
    request,
    release,
    handleVisibilityChange,
    getState,
    dispose,
  };
}

export function clampTiltDegrees(beta: number): number {
  return Math.max(-45, Math.min(45, Math.round(beta - 90)));
}

/**
 * Computes upright pitch tilt in degrees across portrait (`0`/`180`) and
 * landscape (`90`/`270`) screen orientations so holding a phone/tablet level
 * horizontally never collapses to `-45°` when `beta` drops near `0°`.
 */
export function computeVerticalTiltDegrees(
  beta: number | null,
  gamma: number | null | undefined,
  screenAngle = 0
): number {
  const normalizedAngle = ((Math.round(screenAngle / 90) * 90) % 360 + 360) % 360;
  if (normalizedAngle === 90 || normalizedAngle === 270) {
    if (typeof gamma === 'number' && Number.isFinite(gamma)) {
      const signedGamma = normalizedAngle === 90 ? gamma : -gamma;
      const raw = signedGamma <= 0 ? 90 + signedGamma : -(90 - signedGamma);
      return Math.max(-45, Math.min(45, Math.round(raw)));
    }
    return clampTiltDegrees(typeof beta === 'number' && Number.isFinite(beta) ? beta : 90);
  }

  const safeBeta = typeof beta === 'number' && Number.isFinite(beta) ? beta : 90;
  if (normalizedAngle === 180) {
    return clampTiltDegrees(-safeBeta);
  }
  return clampTiltDegrees(safeBeta);
}

export function createTiltManager(deps: TiltManagerDeps = {}): TiltManager {
  const globals = getDefaultGlobals();
  const win = 'window' in deps ? deps.window : globals.window;
  const orientationCtor =
    'DeviceOrientationEvent' in deps ? deps.DeviceOrientationEvent : globals.DeviceOrientationEvent;
  const nowFn = deps.nowFn ?? (() => Date.now());

  const supported = Boolean(
    orientationCtor && win && typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function'
  );
  const requiresPermissionPrompt = Boolean(supported && typeof orientationCtor?.requestPermission === 'function');

  let permissionState: TiltPermissionState = !supported
    ? 'unsupported'
    : requiresPermissionPrompt
      ? 'prompt'
      : 'granted';
  let tiltDeg = 0;
  let hasReceivedSample = false;
  let listenerAttached = false;
  let lastError: string | null = null;
  let disposed = false;
  const sampleTimestamps: number[] = [];

  const pruneTimestamps = (now: number) => {
    const cutoff = now - 2000;
    while (sampleTimestamps.length > 0 && sampleTimestamps[0] < cutoff) {
      sampleTimestamps.shift();
    }
  };

  const computeSampleRateHz = (now: number): number => {
    pruneTimestamps(now);
    if (sampleTimestamps.length < 2) return 0;
    const elapsedSec = Math.max(1, Math.min(2, (now - sampleTimestamps[0]) / 1000));
    return Math.round((sampleTimestamps.length / elapsedSec) * 10) / 10;
  };

  const getState = (): TiltManagerState => ({
    supported,
    permissionState,
    tiltDeg,
    sampleRateHz: computeSampleRateHz(nowFn()),
    hasReceivedSample,
    listenerAttached,
    lastError,
  });

  const emitState = () => {
    if (disposed) return;
    deps.onStateChange?.(getState());
  };

  const handleOrientation = (event: DeviceOrientationEventLike) => {
    if (disposed) return;
    if (typeof event.beta !== 'number' || !Number.isFinite(event.beta)) return;

    const now = nowFn();
    sampleTimestamps.push(now);
    pruneTimestamps(now);
    hasReceivedSample = true;

    const screenAngle =
      typeof win?.screen?.orientation?.angle === 'number'
        ? win.screen.orientation.angle
        : typeof win?.orientation === 'number'
          ? win.orientation
          : 0;
    tiltDeg = computeVerticalTiltDegrees(event.beta, event.gamma, screenAngle);
    deps.onTiltChange?.(tiltDeg);

    emitState();
  };

  const attachListener = () => {
    if (disposed || listenerAttached || !win || typeof win.addEventListener !== 'function') return;
    win.addEventListener('deviceorientation', handleOrientation);
    listenerAttached = true;
  };

  const detachListener = () => {
    if (!listenerAttached || !win || typeof win.removeEventListener !== 'function') return;
    win.removeEventListener('deviceorientation', handleOrientation);
    listenerAttached = false;
  };

  if (supported && !requiresPermissionPrompt) {
    attachListener();
  }

  const requestPermission = async (): Promise<TiltPermissionState> => {
    if (disposed || !supported) {
      return 'unsupported';
    }

    if (permissionState === 'granted') {
      attachListener();
      emitState();
      return 'granted';
    }

    if (typeof orientationCtor?.requestPermission === 'function') {
      try {
        const result = await orientationCtor.requestPermission();
        if (disposed) return permissionState;

        if (result === 'granted') {
          permissionState = 'granted';
          lastError = null;
          attachListener();
        } else {
          permissionState = 'denied';
          lastError = result === 'denied' ? 'Motion permission denied' : `Motion permission: ${result}`;
          detachListener();
        }
      } catch (err) {
        permissionState = 'denied';
        lastError = err instanceof Error ? err.message : String(err);
        detachListener();
      }
      emitState();
      return permissionState;
    }

    permissionState = 'granted';
    lastError = null;
    attachListener();
    emitState();
    return permissionState;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    detachListener();
    sampleTimestamps.length = 0;
  };

  return {
    requestPermission,
    getState,
    dispose,
  };
}
