import { describe, expect, it } from 'vitest';
import { LEGACY_BACK_VIEW_PACK } from '@/src/test-fixtures/legacyBackViewPack';
import type { ShotDirective } from '@/src/types/shoot';
import {
  captureHighResPhoto,
  computeFullBleedAspectCropRect,
  createCaptureMutex,
  runSequentialBurst,
  type CaptureCanvasLike,
  type ImageCaptureLike,
} from '@/src/utils/capturePipeline';
import {
  evaluateT1Capture,
  evaluateT2Burst,
  evaluateT3FramingClearance,
  evaluateT4MediaPipeStability,
  evaluateT6WakeLockAndTilt,
} from '@/src/utils/diagnosticsEngine';
import {
  generateIdempotencyKey,
  IDEMPOTENCY_KEY_REGEX,
  POSE_GROUP_KEY_REGEX,
  sanitizePoseGroupKey,
} from '@/src/utils/frameStore';
import { createObjectUrlRegistry } from '@/src/utils/objectUrlRegistry';
import {
  canAutoShutterLock,
  evaluatePoseAndExpression,
  isExpressionGatedShot,
  type NormalizedLandmark,
} from '@/src/utils/poseEngine';
import { computeLaplacianSharpness } from '@/src/utils/sharpness';

function makeMockCanvasFactory() {
  return (w: number, h: number): CaptureCanvasLike => ({
    width: w,
    height: h,
    getContext: () => ({
      fillStyle: '#000',
      fillRect: () => {},
      drawImage: () => {},
    }),
    toBlob: (cb, type = 'image/jpeg') => {
      cb(new Blob([new Uint8Array([0xff, 0xd8, w & 0xff, h & 0xff])], { type }));
    },
  });
}

function makeLandmarks(
  overrides: Partial<Record<number, NormalizedLandmark>> = {}
): NormalizedLandmark[] {
  const arr: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.9,
  }));
  arr[0] = { x: 0.5, y: 0.25, visibility: 0.95 };
  arr[2] = { x: 0.53, y: 0.23, visibility: 0.95 };
  arr[5] = { x: 0.47, y: 0.23, visibility: 0.95 };
  arr[7] = { x: 0.56, y: 0.24, visibility: 0.95 };
  arr[8] = { x: 0.44, y: 0.24, visibility: 0.95 };
  arr[11] = { x: 0.62, y: 0.38, visibility: 0.95 };
  arr[12] = { x: 0.38, y: 0.38, visibility: 0.95 };
  arr[13] = { x: 0.67, y: 0.56, visibility: 0.95 };
  arr[14] = { x: 0.33, y: 0.56, visibility: 0.95 };
  arr[15] = { x: 0.64, y: 0.72, visibility: 0.95 };
  arr[16] = { x: 0.36, y: 0.72, visibility: 0.95 };
  arr[23] = { x: 0.58, y: 0.68, visibility: 0.95 };
  arr[24] = { x: 0.42, y: 0.68, visibility: 0.95 };

  for (const [idx, lm] of Object.entries(overrides)) {
    if (lm) {
      arr[Number(idx)] = lm;
    }
  }
  return arr;
}

describe('Phase 1 challenger edge-case regressions', () => {
  it('matches exact 3x3 Laplacian variance on <=1536 odd-dimension images and clamps >1536 odd dimensions', () => {
    // 1x1 alternating 0/255 checkerboard has Laplacian +-1020 -> population variance 1020^2 = 1,040,400
    const cbW = 33;
    const cbH = 35;
    const cbData = new Uint8ClampedArray(cbW * cbH * 4);
    for (let y = 0; y < cbH; y += 1) {
      for (let x = 0; x < cbW; x += 1) {
        const v = (x + y) % 2 === 0 ? 255 : 0;
        const p = (y * cbW + x) * 4;
        cbData[p] = v;
        cbData[p + 1] = v;
        cbData[p + 2] = v;
        cbData[p + 3] = 255;
      }
    }
    const cbRes = computeLaplacianSharpness({ data: cbData, width: cbW, height: cbH }, 1536);
    expect(cbRes.evaluatedWidth).toBe(cbW);
    expect(cbRes.evaluatedHeight).toBe(cbH);
    const interior = (cbW - 2) * (cbH - 2);
    const expectedVar = 1020 * 1020 - (1020 / interior) ** 2;
    expect(cbRes.sharpness).toBeCloseTo(expectedVar, 2);

    // Exact integer linear ramp has zero discrete second derivative in the interior
    const gradData = new Uint8ClampedArray(cbW * cbH * 4);
    for (let y = 0; y < cbH; y += 1) {
      for (let x = 0; x < cbW; x += 1) {
        const v = x * 7;
        const p = (y * cbW + x) * 4;
        gradData[p] = v;
        gradData[p + 1] = v;
        gradData[p + 2] = v;
        gradData[p + 3] = 255;
      }
    }
    const gradRes = computeLaplacianSharpness({ data: gradData, width: cbW, height: cbH }, 1536);
    expect(gradRes.sharpness).toBe(0);

    // Odd-dimension >1536 image downscales proportionally to <= 1536
    const bigW = 1537;
    const bigH = 2049;
    const bigData = new Uint8ClampedArray(bigW * bigH * 4);
    const bigRes = computeLaplacianSharpness({ data: bigData, width: bigW, height: bigH }, 1536);
    expect(bigRes.evaluatedWidth).toBe(1152);
    expect(bigRes.evaluatedHeight).toBe(1536);
    expect(bigRes.sharpness).toBe(0);
  });

  it('serializes concurrent captureHighResPhoto calls without deadlock after rejection and falls back cleanly', async () => {
    let active = 0;
    let maxActive = 0;
    let attempt = 0;
    const mutex = createCaptureMutex();

    class FlakyIC implements ImageCaptureLike {
      async getPhotoCapabilities() {
        return { imageWidth: { max: 4032 }, imageHeight: { max: 3024 } };
      }
      async takePhoto(settings?: { imageWidth?: number }) {
        attempt += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        if (attempt === 2 && settings) {
          throw new Error('photoSettings rejected');
        }
        if (attempt >= 4) {
          throw new Error('NotSupportedError');
        }
        return new Blob([new Uint8Array(64)], { type: 'image/jpeg' });
      }
    }

    const track = { readyState: 'live' } as MediaStreamTrack;
    const video = { videoWidth: 1080, videoHeight: 1920 };
    const deps = {
      ImageCaptureCtor: FlakyIC as unknown as new (t: MediaStreamTrack) => ImageCaptureLike,
      createImageBitmapFn: async () => ({ width: 3024, height: 4032, close: () => {} }),
      createCanvasFn: makeMockCanvasFactory(),
      runExclusive: mutex,
    };

    const [r1, r2, r3] = await Promise.all([
      captureHighResPhoto({ aspectRatio: '3:4', videoTrack: track, videoElement: video, deferThumbnail: true }, deps),
      captureHighResPhoto({ aspectRatio: '3:4', videoTrack: track, videoElement: video, deferThumbnail: true }, deps),
      captureHighResPhoto({ aspectRatio: '3:4', videoTrack: track, videoElement: video, deferThumbnail: true }, deps),
    ]);

    expect(maxActive).toBe(1);
    expect(r1.captureSource).toBe('image-capture');
    // r2 retried argumentless takePhoto() after photoSettings rejection
    expect(r2.captureSource).toBe('image-capture');
    // r3 fell back to full uncropped video-canvas resolution after double takePhoto() rejection
    expect(r3.captureSource).toBe('video-canvas');
    expect(r3.width).toBe(1080);
    expect(r3.height).toBe(1920);
  });

  it('computes bounded 1x/2x crops across 3:4, 4:5, 9:16 on portrait and landscape sensors and cancels burst mid-flight', async () => {
    for (const [w, h] of [
      [3024, 4032],
      [4032, 3024],
    ] as const) {
      for (const ratio of ['3:4', '4:5', '9:16'] as const) {
        const c2 = computeFullBleedAspectCropRect(w, h, ratio, 2);
        expect(c2.x).toBeGreaterThanOrEqual(0);
        expect(c2.y).toBeGreaterThanOrEqual(0);
        expect(c2.x + c2.width).toBeLessThanOrEqual(w);
        expect(c2.y + c2.height).toBeLessThanOrEqual(h);
        expect(c2.width).toBeGreaterThanOrEqual(1);
        expect(c2.height).toBeGreaterThanOrEqual(1);
      }
    }

    let cancel = false;
    const burst = await runSequentialBurst({
      count: 3,
      burstIntervalMs: 5,
      shouldCancel: () => cancel,
      generateDeferredThumbnails: false,
      captureFrame: async (i) => {
        if (i === 1) cancel = true;
        return { blob: new Blob([new Uint8Array(8)]) };
      },
    });
    expect(burst.cancelled).toBe(true);
    expect(burst.frames).toHaveLength(2);
  });

  it('keeps sanitizePoseGroupKey/generateIdempotencyKey BC2-compliant under adversarial inputs and avoids double-revoke', () => {
    const inputs = ['', '   ', '---___---', '🔥 Pose / Back-View?!', 'x'.repeat(200), 'a?b=1&c:2'];
    for (const raw of inputs) {
      for (const idx of [-1, 0, 15, Number.NaN, Number.POSITIVE_INFINITY]) {
        const pgk = sanitizePoseGroupKey(raw, idx);
        expect(pgk).toMatch(POSE_GROUP_KEY_REGEX);
        const key = generateIdempotencyKey(raw, pgk, idx);
        expect(key).toMatch(IDEMPOTENCY_KEY_REGEX);
      }
    }

    const revoked: string[] = [];
    let seq = 0;
    const reg = createObjectUrlRegistry({
      createObjectURL: () => `blob:probe/${++seq}`,
      revokeObjectURL: (u) => revoked.push(u),
    });
    reg.getFrameUrls('f1', new Blob(['full']), new Blob(['thumb']));
    reg.revokeForFrame('f1');
    reg.revokeForFrame('f1');
    expect(revoked).toHaveLength(2);
    expect(reg.size()).toBe(0);
  });

  it('handles prone_reclining left/right symmetry, flat 0deg, back-view ±180 wrap, occluded eyes, and gating combinations', () => {
    const proneShot: ShotDirective = JSON.parse(JSON.stringify(LEGACY_BACK_VIEW_PACK.shots[1]));
    const leftFacing = makeLandmarks({
      11: { x: 0.25, y: 0.42, visibility: 0.9 },
      12: { x: 0.25, y: 0.42, visibility: 0.9 },
      23: { x: 0.7, y: 0.6, visibility: 0.9 },
      24: { x: 0.7, y: 0.6, visibility: 0.9 },
    });
    const rightFacing = makeLandmarks({
      11: { x: 0.75, y: 0.42, visibility: 0.9 },
      12: { x: 0.75, y: 0.42, visibility: 0.9 },
      23: { x: 0.3, y: 0.6, visibility: 0.9 },
      24: { x: 0.3, y: 0.6, visibility: 0.9 },
    });
    const flatHoriz = makeLandmarks({
      11: { x: 0.25, y: 0.55, visibility: 0.9 },
      12: { x: 0.25, y: 0.55, visibility: 0.9 },
      23: { x: 0.75, y: 0.55, visibility: 0.9 },
      24: { x: 0.75, y: 0.55, visibility: 0.9 },
    });

    const leanL = evaluatePoseAndExpression(proneShot, leftFacing, null, { status: 'balanced', luminance: 128 }, false)
      .joints.find((j) => j.id === 'torsoLean')!.measuredDeg;
    const leanR = evaluatePoseAndExpression(proneShot, rightFacing, null, { status: 'balanced', luminance: 128 }, false)
      .joints.find((j) => j.id === 'torsoLean')!.measuredDeg;
    const leanFlat = evaluatePoseAndExpression(proneShot, flatHoriz, null, { status: 'balanced', luminance: 128 }, false)
      .joints.find((j) => j.id === 'torsoLean')!.measuredDeg;

    expect(leanL).toBeGreaterThanOrEqual(20);
    expect(leanL).toBeLessThanOrEqual(35);
    expect(leanR).toBe(leanL);
    expect(leanFlat).toBe(0);

    // Back view with LEFT.x < RIGHT.x and occluded eyes -> ears fallback -> 0 deg
    const backShot: ShotDirective = JSON.parse(JSON.stringify(LEGACY_BACK_VIEW_PACK.shots[0]));
    const backEars = makeLandmarks({
      2: { x: 0.45, y: 0.23, visibility: 0.1 },
      5: { x: 0.55, y: 0.23, visibility: 0.1 },
      7: { x: 0.42, y: 0.24, visibility: 0.85 },
      8: { x: 0.58, y: 0.24, visibility: 0.85 },
      11: { x: 0.39, y: 0.4, visibility: 0.85 },
      12: { x: 0.61, y: 0.4, visibility: 0.85 },
    });
    const backEval = evaluatePoseAndExpression(backShot, backEars, null, { status: 'balanced', luminance: 128 }, false);
    expect(backEval.joints.find((j) => j.id === 'shoulderTilt')!.measuredDeg).toBe(0);
    expect(backEval.joints.find((j) => j.id === 'headTilt')!.measuredDeg).toBe(0);

    // Gating combinations
    const exprOnly: ShotDirective = {
      ...proneShot,
      faceless: false,
      facelessMode: undefined,
      gaze: 'direct_camera',
      requireSkeletonLock: false,
      requireExpressionLock: true,
    };
    expect(isExpressionGatedShot(exprOnly)).toBe(true);
    const exprMissing = evaluatePoseAndExpression(exprOnly, null, null, { status: 'balanced', luminance: 128 }, false);
    expect(canAutoShutterLock(exprOnly, exprMissing)).toBe(false);

    const framingOnly = LEGACY_BACK_VIEW_PACK.shots[2];
    const framingEval = evaluatePoseAndExpression(framingOnly, null, null, { status: 'balanced', luminance: 128 }, false);
    expect(canAutoShutterLock(framingOnly, framingEval)).toBe(false);
  });

  it('enforces exact T1-T6 diagnostic boundary thresholds', () => {
    expect(
      evaluateT1Capture({
        aspectRatio: '3:4',
        facingMode: 'environment',
        captureSource: 'image-capture',
        width: 1730,
        height: 2306,
        megapixels: 3.99,
        sharpness: 18,
      }).status
    ).toBe('fail');
    expect(
      evaluateT1Capture({
        aspectRatio: '3:4',
        facingMode: 'environment',
        captureSource: 'image-capture',
        width: 2000,
        height: 2000,
        megapixels: 4.0,
        sharpness: 17.99,
      }).status
    ).toBe('fail');
    expect(
      evaluateT1Capture({
        aspectRatio: '3:4',
        facingMode: 'environment',
        captureSource: 'image-capture',
        width: 2000,
        height: 2000,
        megapixels: 4.0,
        sharpness: 18.0,
      }).status
    ).toBe('pass');

    const okFrame = {
      width: 3024,
      height: 4032,
      megapixels: 12.19,
      sharpness: 25,
      captureSource: 'image-capture' as const,
    };
    expect(
      evaluateT2Burst({
        aspectRatio: '3:4',
        bursts: [{ burstIndex: 1, burstDurationMs: 3500, frames: [okFrame, okFrame, okFrame] }],
      }).status
    ).toBe('pass');
    expect(
      evaluateT2Burst({
        aspectRatio: '3:4',
        bursts: [{ burstIndex: 1, burstDurationMs: 3501, frames: [okFrame, okFrame, okFrame] }],
      }).status
    ).toBe('fail');

    expect(
      evaluateT3FramingClearance({
        aspectRatio: '3:4',
        oneX: { width: 1500, height: 2000, megapixels: 3.0, zoomMode: 'native-1x' },
        twoX: { width: 1474, height: 1475, megapixels: 2.1739, zoomMode: 'digital-crop' },
      }).status
    ).toBe('fail');
    expect(
      evaluateT3FramingClearance({
        aspectRatio: '3:4',
        oneX: { width: 1500, height: 2000, megapixels: 3.0, zoomMode: 'native-1x' },
        twoX: { width: 1474, height: 1475, megapixels: 2.174, zoomMode: 'digital-crop' },
      }).status
    ).toBe('pass');

    const baseT4 = {
      modelState: 'ready' as const,
      delegateMode: 'GPU' as const,
      inferenceResolution: { width: 480, height: 640 },
      contextLossCount: 0,
      unrecoveredContextLossCount: 0,
      lastRecoveryDurationMs: null,
      maxRecoveryDurationMs: 0,
      consecutiveErrors: 0,
      inferenceErrorCount: 0,
      memory: null,
    };
    expect(evaluateT4MediaPipeStability({ ...baseT4, inferenceFps: 11.9 }).status).toBe('fail');
    expect(evaluateT4MediaPipeStability({ ...baseT4, inferenceFps: 12.0 }).status).toBe('pass');

    expect(
      evaluateT6WakeLockAndTilt({
        wakeLockState: {
          supported: true,
          status: 'active',
          shouldHold: true,
          reacquireCount: 0,
          lastError: null,
        },
        tiltState: {
          supported: true,
          permissionState: 'granted',
          tiltDeg: 0,
          sampleRateHz: 4.9,
          hasReceivedSample: true,
          listenerAttached: true,
          lastError: null,
        },
      }).status
    ).toBe('fail');
    expect(
      evaluateT6WakeLockAndTilt({
        wakeLockState: {
          supported: true,
          status: 'active',
          shouldHold: true,
          reacquireCount: 0,
          lastError: null,
        },
        tiltState: {
          supported: true,
          permissionState: 'granted',
          tiltDeg: 0,
          sampleRateHz: 5.0,
          hasReceivedSample: true,
          listenerAttached: true,
          lastError: null,
        },
      }).status
    ).toBe('pass');
  });
});
