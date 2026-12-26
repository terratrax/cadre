import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampTiltDegrees,
  computeVerticalTiltDegrees,
  createTiltManager,
  createWakeLockManager,
  type DeviceOrientationEventLike,
  type DocumentVisibilityLike,
  type WakeLockSentinelLike,
  type WindowEventTargetLike,
} from './mobileCapabilities';

function createMockSentinel(): WakeLockSentinelLike & { triggerRelease: () => void } {
  const listeners = new Set<() => void>();
  const sentinel = {
    released: false,
    type: 'screen',
    release: vi.fn(async () => {
      sentinel.released = true;
      for (const listener of [...listeners]) {
        listener();
      }
    }),
    addEventListener: vi.fn((_type: 'release', listener: () => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: 'release', listener: () => void) => {
      listeners.delete(listener);
    }),
    triggerRelease: () => {
      sentinel.released = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
  return sentinel;
}

function createMockDocument(initialVisibility: 'visible' | 'hidden' = 'visible'): DocumentVisibilityLike & {
  setVisibility: (next: 'visible' | 'hidden') => void;
  emitVisibilityChange: () => void;
} {
  let visibilityState = initialVisibility;
  const listeners = new Set<() => void>();
  return {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener: vi.fn((_type: 'visibilitychange', listener: () => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: 'visibilitychange', listener: () => void) => {
      listeners.delete(listener);
    }),
    setVisibility: (next) => {
      visibilityState = next;
    },
    emitVisibilityChange: () => {
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

function createMockWindow(initialAngle = 0): WindowEventTargetLike & {
  emitOrientation: (event: DeviceOrientationEventLike) => void;
  listenerCount: () => number;
  setScreenAngle: (angle: number) => void;
} {
  let screenAngle = initialAngle;
  const listeners = new Set<(event: DeviceOrientationEventLike) => void>();
  return {
    screen: {
      orientation: {
        get angle() {
          return screenAngle;
        },
      },
    },
    setScreenAngle: (angle: number) => {
      screenAngle = angle;
    },
    addEventListener: vi.fn((_type: 'deviceorientation', listener: (event: DeviceOrientationEventLike) => void) => {
      listeners.add(listener);
    }),
    removeEventListener: vi.fn((_type: 'deviceorientation', listener: (event: DeviceOrientationEventLike) => void) => {
      listeners.delete(listener);
    }),
    emitOrientation: (event) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount: () => listeners.size,
  };
}

describe('mobileCapabilities', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('createWakeLockManager', () => {
    it('reports unsupported gracefully when navigator.wakeLock is absent', async () => {
      const manager = createWakeLockManager({ navigator: null, document: null });
      expect(manager.getState()).toEqual({
        supported: false,
        status: 'unsupported',
        shouldHold: false,
        reacquireCount: 0,
        lastError: null,
      });

      await expect(manager.request()).resolves.toBe(false);
      await expect(manager.handleVisibilityChange()).resolves.toBe(false);
      await expect(manager.release()).resolves.toBeUndefined();
      expect(manager.getState().status).toBe('unsupported');
      manager.dispose();
    });

    it('acquires wake lock and re-acquires on unexpected sentinel release while visible', async () => {
      const firstSentinel = createMockSentinel();
      const secondSentinel = createMockSentinel();
      const requestMock = vi
        .fn<(type: 'screen') => Promise<WakeLockSentinelLike>>()
        .mockResolvedValueOnce(firstSentinel)
        .mockResolvedValueOnce(secondSentinel);
      const doc = createMockDocument('visible');

      const manager = createWakeLockManager({
        navigator: { wakeLock: { request: requestMock } },
        document: doc,
      });

      expect(manager.getState().status).toBe('idle');
      await expect(manager.request()).resolves.toBe(true);
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(manager.getState()).toMatchObject({
        supported: true,
        status: 'active',
        shouldHold: true,
        reacquireCount: 0,
        lastError: null,
      });

      // Browser releases sentinel while page remains visible -> auto re-acquire
      firstSentinel.triggerRelease();
      await vi.waitFor(() => {
        expect(requestMock).toHaveBeenCalledTimes(2);
      });

      expect(manager.getState()).toMatchObject({
        status: 'active',
        shouldHold: true,
        reacquireCount: 1,
      });
      manager.dispose();
    });

    it('waits until document becomes visible again before re-acquiring on visibilitychange', async () => {
      const firstSentinel = createMockSentinel();
      const secondSentinel = createMockSentinel();
      const requestMock = vi
        .fn<(type: 'screen') => Promise<WakeLockSentinelLike>>()
        .mockResolvedValueOnce(firstSentinel)
        .mockResolvedValueOnce(secondSentinel);
      const doc = createMockDocument('visible');

      const manager = createWakeLockManager({
        navigator: { wakeLock: { request: requestMock } },
        document: doc,
      });

      await manager.request();

      // Page goes to background and OS releases wake lock
      doc.setVisibility('hidden');
      firstSentinel.triggerRelease();
      await Promise.resolve();
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(manager.getState().status).toBe('idle');

      // Page returns to foreground -> visibilitychange triggers re-acquire
      doc.setVisibility('visible');
      doc.emitVisibilityChange();
      await vi.waitFor(() => {
        expect(requestMock).toHaveBeenCalledTimes(2);
      });
      expect(manager.getState()).toMatchObject({
        status: 'active',
        reacquireCount: 1,
      });

      // Explicit release clears shouldHold and prevents further re-acquisition
      await manager.release();
      expect(manager.getState()).toMatchObject({
        status: 'idle',
        shouldHold: false,
      });
      doc.emitVisibilityChange();
      await Promise.resolve();
      expect(requestMock).toHaveBeenCalledTimes(2);
      manager.dispose();
    });

    it('records error state without throwing when wakeLock.request rejects and supports vi.stubGlobal', async () => {
      const sentinel = createMockSentinel();
      const requestMock = vi
        .fn<(type: 'screen') => Promise<WakeLockSentinelLike>>()
        .mockRejectedValueOnce(new Error('NotAllowedError'))
        .mockResolvedValueOnce(sentinel);
      const doc = createMockDocument('visible');

      vi.stubGlobal('navigator', { wakeLock: { request: requestMock } });
      vi.stubGlobal('document', doc);

      const manager = createWakeLockManager();
      await expect(manager.request()).resolves.toBe(false);
      expect(manager.getState()).toMatchObject({
        supported: true,
        status: 'error',
        shouldHold: true,
        lastError: 'NotAllowedError',
      });

      await expect(manager.handleVisibilityChange()).resolves.toBe(true);
      expect(manager.getState()).toMatchObject({
        status: 'active',
        reacquireCount: 1,
        lastError: null,
      });
      manager.dispose();
    });

    it('sets disposed before releasing and does not emit state updates during or after dispose()', async () => {
      const sentinel = createMockSentinel();
      const requestMock = vi
        .fn<(type: 'screen') => Promise<WakeLockSentinelLike>>()
        .mockResolvedValueOnce(sentinel);
      const doc = createMockDocument('visible');
      const onStateChange = vi.fn();

      const manager = createWakeLockManager({
        navigator: { wakeLock: { request: requestMock } },
        document: doc,
        onStateChange,
      });

      await manager.request();
      expect(onStateChange).toHaveBeenCalledTimes(1);
      onStateChange.mockClear();

      manager.dispose();
      await Promise.resolve();
      expect(onStateChange).not.toHaveBeenCalled();

      // Subsequent visibility/request calls after dispose must remain silent and no-op
      await expect(manager.request()).resolves.toBe(false);
      await expect(manager.handleVisibilityChange()).resolves.toBe(false);
      expect(onStateChange).not.toHaveBeenCalled();
    });
  });

  describe('createTiltManager', () => {
    it('reports unsupported cleanly in SSR / missing DeviceOrientationEvent environments', async () => {
      const manager = createTiltManager({ window: null, DeviceOrientationEvent: null });
      expect(manager.getState()).toMatchObject({
        supported: false,
        permissionState: 'unsupported',
        listenerAttached: false,
        tiltDeg: 0,
        sampleRateHz: 0,
      });
      await expect(manager.requestPermission()).resolves.toBe('unsupported');
      manager.dispose();
    });

    it('gates iOS DeviceOrientationEvent behind requestPermission() until granted', async () => {
      const win = createMockWindow();
      const requestPermission = vi.fn().mockResolvedValue('granted');
      const onTiltChange = vi.fn();

      const manager = createTiltManager({
        window: win,
        DeviceOrientationEvent: { requestPermission },
        onTiltChange,
      });

      // Must NOT attach listener before explicit user gesture calls requestPermission()
      expect(manager.getState().permissionState).toBe('prompt');
      expect(manager.getState().listenerAttached).toBe(false);
      expect(win.listenerCount()).toBe(0);

      await expect(manager.requestPermission()).resolves.toBe('granted');
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(manager.getState()).toMatchObject({
        permissionState: 'granted',
        listenerAttached: true,
      });
      expect(win.listenerCount()).toBe(1);

      // Clamping check: beta=90 -> 0°, beta=150 -> +45°, beta=20 -> -45°
      win.emitOrientation({ beta: 93.4 });
      expect(manager.getState().tiltDeg).toBe(3);
      expect(onTiltChange).toHaveBeenLastCalledWith(3);

      win.emitOrientation({ beta: 160 });
      expect(manager.getState().tiltDeg).toBe(45);

      win.emitOrientation({ beta: 10 });
      expect(manager.getState().tiltDeg).toBe(-45);

      manager.dispose();
      expect(win.listenerCount()).toBe(0);
    });

    it('handles denied or rejected iOS DeviceOrientationEvent.requestPermission() without attaching listener', async () => {
      const win = createMockWindow();
      const requestPermission = vi.fn().mockResolvedValueOnce('denied').mockRejectedValueOnce(new Error('Blocked'));

      const deniedManager = createTiltManager({
        window: win,
        DeviceOrientationEvent: { requestPermission },
      });

      await expect(deniedManager.requestPermission()).resolves.toBe('denied');
      expect(deniedManager.getState().listenerAttached).toBe(false);
      expect(win.listenerCount()).toBe(0);
      deniedManager.dispose();

      const errorManager = createTiltManager({
        window: win,
        DeviceOrientationEvent: { requestPermission },
      });
      await expect(errorManager.requestPermission()).resolves.toBe('denied');
      expect(errorManager.getState().lastError).toBe('Blocked');
      expect(win.listenerCount()).toBe(0);
      errorManager.dispose();
    });

    it('attaches immediately when requestPermission is absent and tracks >= 10 Hz rolling sampleRateHz', () => {
      const win = createMockWindow();
      let now = 1000;

      vi.stubGlobal('window', win);
      vi.stubGlobal('DeviceOrientationEvent', {});

      const manager = createTiltManager({
        nowFn: () => now,
      });

      expect(manager.getState()).toMatchObject({
        supported: true,
        permissionState: 'granted',
        listenerAttached: true,
      });
      expect(win.listenerCount()).toBe(1);

      // Emit 24 samples over 2000ms (12 Hz -> meets >= 10 Hz T6 target)
      for (let i = 0; i < 24; i++) {
        now = 1000 + Math.round((i * 2000) / 24);
        win.emitOrientation({ beta: 90 + (i % 5) });
      }
      now = 3000;
      const activeState = manager.getState();
      expect(activeState.hasReceivedSample).toBe(true);
      expect(activeState.sampleRateHz).toBeGreaterThanOrEqual(10);

      // After >2s with no samples, rolling window prunes back to 0 Hz
      now = 5500;
      expect(manager.getState().sampleRateHz).toBe(0);

      expect(clampTiltDegrees(90)).toBe(0);
      manager.dispose();
      expect(win.listenerCount()).toBe(0);
    });

    it('computes orientation-aware vertical tilt across portrait (0/180) and landscape (90/270)', () => {
      // Portrait-primary (0°) and portrait-secondary (180°)
      expect(computeVerticalTiltDegrees(90, 0, 0)).toBe(0);
      expect(computeVerticalTiltDegrees(115, 2, 0)).toBe(25);
      expect(computeVerticalTiltDegrees(75, -1, 0)).toBe(-15);
      expect(computeVerticalTiltDegrees(-115, 0, 180)).toBe(25);

      // Landscape-primary (90°): upright SM-X230 reads beta=-0.8, gamma=-86.2 -> +4°
      expect(computeVerticalTiltDegrees(-0.8, -86.2, 90)).toBe(4);
      expect(computeVerticalTiltDegrees(0, -65, 90)).toBe(25);
      expect(computeVerticalTiltDegrees(0, 75, 90)).toBe(-15);

      // Landscape-secondary (270°): mirrored gamma
      expect(computeVerticalTiltDegrees(0, 86.2, 270)).toBe(4);
      expect(computeVerticalTiltDegrees(0, 65, 270)).toBe(25);
      expect(computeVerticalTiltDegrees(0, -75, 270)).toBe(-15);

      // Integration inside createTiltManager when screen rotates to landscape-primary
      const win = createMockWindow(90);
      const manager = createTiltManager({
        window: win,
        DeviceOrientationEvent: {},
      });
      win.emitOrientation({ beta: -0.8, gamma: -86.2 });
      expect(manager.getState().tiltDeg).toBe(4);
      win.setScreenAngle(270);
      win.emitOrientation({ beta: 0.4, gamma: 65 });
      expect(manager.getState().tiltDeg).toBe(25);
      manager.dispose();
    });

    it('ignores deviceorientation events with null or non-finite beta values', () => {
      const win = createMockWindow();
      const onTiltChange = vi.fn();
      const onStateChange = vi.fn();
      let now = 1000;

      const manager = createTiltManager({
        window: win,
        DeviceOrientationEvent: {},
        nowFn: () => now,
        onTiltChange,
        onStateChange,
      });

      win.emitOrientation({ beta: null });
      now += 50;
      win.emitOrientation({ beta: Number.NaN });
      now += 50;
      win.emitOrientation({ beta: undefined as unknown as null });

      expect(manager.getState()).toMatchObject({
        hasReceivedSample: false,
        sampleRateHz: 0,
        tiltDeg: 0,
      });
      expect(onTiltChange).not.toHaveBeenCalled();
      expect(onStateChange).not.toHaveBeenCalled();

      manager.dispose();
    });
  });
});
