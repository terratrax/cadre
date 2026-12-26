import { describe, expect, it, vi } from 'vitest';
import type { StepTelemetryRecord, StoredFrameRecord } from '@/src/types/shoot';
import type { CapturePhotoResult } from '@/src/utils/capturePipeline';
import {
  buildDiagnosticReport,
  evaluateT1Capture,
  evaluateT2Burst,
  evaluateT3FramingClearance,
  evaluateT4MediaPipeStability,
  evaluateT5AudioMuteSwitch,
  evaluateT6WakeLockAndTilt,
  evaluateT7StorageStress,
  runT1CaptureCheck,
  runT2BurstCheck,
  runT3FramingCheck,
  runT4StabilityCheck,
  runT5AudioCheck,
  runT7StorageStressCheck,
  summarizeStepTelemetry,
  T7_STRESS_SHOOT_ID,
} from '@/src/utils/diagnosticsEngine';
import { createFrameStore, type FrameRecordInput } from '@/src/utils/frameStore';
import { createObjectUrlRegistry } from '@/src/utils/objectUrlRegistry';

function makeSharpPixels(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const v = (x + y) % 2 === 0 ? 235 : 20;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return { data, width, height };
}

function makeFlatPixels(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(128);
  return { data, width, height };
}

describe('diagnosticsEngine T1-T7 evaluators & runners', () => {
  it('T1 passes >= 4.0 MP with sharpness >= 18 and fails below thresholds', () => {
    const pass = evaluateT1Capture({
      aspectRatio: '3:4',
      facingMode: 'environment',
      captureSource: 'image-capture',
      width: 3024,
      height: 4032,
      megapixels: 12.19,
      sharpness: 42.5,
    });
    expect(pass.status).toBe('pass');
    expect(pass.metrics.isRearCamera).toBe(true);

    const lowMp = evaluateT1Capture({
      aspectRatio: '3:4',
      facingMode: 'environment',
      captureSource: 'video-canvas',
      width: 1080,
      height: 1440,
      megapixels: 1.56,
      sharpness: 38,
    });
    expect(lowMp.status).toBe('fail');

    const blurry = evaluateT1Capture({
      aspectRatio: '4:5',
      facingMode: 'environment',
      captureSource: 'image-capture',
      width: 3024,
      height: 3780,
      megapixels: 11.43,
      sharpness: 12.4,
    });
    expect(blurry.status).toBe('fail');
  });

  it('T1 runner uses capturePhoto and pure pixel decoder without DOM canvas and restores priorLensMode', async () => {
    const applyLensMode = vi.fn(async (mode: '1x' | '2x') => ({
      appliedMode: mode === '2x' ? ('digital-crop' as const) : ('native-1x' as const),
      zoomFactor: mode === '2x' ? (2 as const) : (1 as const),
    }));

    const result = await runT1CaptureCheck(
      {
        getFacingMode: () => 'environment',
        applyLensMode,
        priorLensMode: '2x',
        capturePhoto: async () => ({
          blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
          width: 3024,
          height: 4032,
          megapixels: 12.1927,
          byteSize: 4,
          mimeType: 'image/jpeg',
          captureSource: 'image-capture',
          zoomMode: 'native-1x',
          meets4MpTarget: true,
          meets2MpFloor: true,
          meetsDetailFloor: true,
        }),
        decodePixelsFn: async () => makeSharpPixels(32, 32),
      },
      '3:4',
      '2x'
    );

    expect(result.status).toBe('pass');
    expect(result.metrics.sharpness).toBeGreaterThanOrEqual(18);
    expect(result.metrics.megapixels).toBe(12.19);
    expect(applyLensMode.mock.calls.map((c) => c[0])).toEqual(['1x', '2x']);

    // Boundary failure formatting must floor (never round 3.996 -> 4 or 17.99 -> 18)
    const boundaryFail = evaluateT1Capture({
      aspectRatio: '3:4',
      facingMode: 'environment',
      captureSource: 'image-capture',
      width: 1998,
      height: 2000,
      megapixels: 3.996,
      sharpness: 17.99,
    });
    expect(boundaryFail.status).toBe('fail');
    expect(boundaryFail.metrics.megapixels).toBe(3.99);
    expect(boundaryFail.metrics.sharpness).toBe(17.9);
    expect(boundaryFail.summary).toContain('3.99 MP');
    expect(boundaryFail.summary).toContain('sharpness 17.9');
  });

  it('T2 enforces <= 3500 ms 3-frame sequential burst, >= 4.0 MP, sharpness >= 18', async () => {
    const slow = evaluateT2Burst({
      aspectRatio: '3:4',
      bursts: [
        {
          burstIndex: 1,
          burstDurationMs: 3620,
          frames: [
            { width: 3024, height: 4032, megapixels: 12.19, sharpness: 40, captureSource: 'image-capture' },
            { width: 3024, height: 4032, megapixels: 12.19, sharpness: 41, captureSource: 'image-capture' },
            { width: 3024, height: 4032, megapixels: 12.19, sharpness: 39, captureSource: 'image-capture' },
          ],
        },
      ],
    });
    expect(slow.status).toBe('fail');

    let clock = 1000;
    const ran = await runT2BurstCheck(
      {
        delayFn: async (ms) => {
          clock += ms;
        },
        nowFn: () => clock,
        capturePhoto: async (): Promise<CapturePhotoResult> => {
          clock += 180;
          return {
            blob: new Blob(['frame'], { type: 'image/jpeg' }),
            width: 3024,
            height: 4032,
            megapixels: 12.19,
            byteSize: 5,
            mimeType: 'image/jpeg',
            captureSource: 'image-capture',
            zoomMode: 'native-1x',
            meets4MpTarget: true,
            meets2MpFloor: true,
            meetsDetailFloor: true,
          };
        },
        decodePixelsFn: async () => makeSharpPixels(24, 24),
      },
      { aspectRatio: '3:4', poseCount: 5 }
    );
    expect(ran.status).toBe('pass');
    expect(ran.metrics.totalFrames).toBe(15);
    expect(ran.metrics.maxBurstDurationMs).toBeLessThanOrEqual(3500);

    const applyLensT2 = vi.fn(async (mode: '1x' | '2x') => ({
      appliedMode: mode === '2x' ? ('digital-crop' as const) : ('native-1x' as const),
      zoomFactor: mode === '2x' ? (2 as const) : (1 as const),
    }));

    // Blurry frame in burst must fail and still restore priorLensMode ('2x')
    const blurryRan = await runT2BurstCheck(
      {
        delayFn: async () => {},
        nowFn: () => 0,
        applyLensMode: applyLensT2,
        capturePhoto: async (): Promise<CapturePhotoResult> => ({
          blob: new Blob(['flat'], { type: 'image/jpeg' }),
          width: 3024,
          height: 4032,
          megapixels: 12.19,
          byteSize: 4,
          mimeType: 'image/jpeg',
          captureSource: 'image-capture',
          zoomMode: 'native-1x',
          meets4MpTarget: true,
          meets2MpFloor: true,
          meetsDetailFloor: true,
        }),
        decodePixelsFn: async () => makeFlatPixels(24, 24),
      },
      { aspectRatio: '4:5', poseCount: 1, priorLensMode: '2x' }
    );
    expect(blurryRan.status).toBe('fail');
    expect(applyLensT2.mock.calls.map((c) => c[0])).toEqual(['1x', '2x']);
  });

  it('T3 evaluates 1x native 4.0 MP and 2x 2.174 MP / 1.50 MP BC2 floors', async () => {
    // 1x = 12.19 MP, 2x center crop = 3.05 MP -> passes
    const passBoth = evaluateT3FramingClearance({
      aspectRatio: '3:4',
      oneX: { width: 3024, height: 4032, megapixels: 12.19, zoomMode: 'native-1x' },
      twoX: { width: 1512, height: 2016, megapixels: 3.05, zoomMode: 'digital-crop' },
    });
    expect(passBoth.status).toBe('pass');
    expect(passBoth.metrics.oneXMeets4MpNative).toBe(true);
    expect(passBoth.metrics.twoXMeetsHeroReframe2Mp).toBe(true);

    // 1x < 4.0 MP, 2x >= 2.174 MP (e.g. hardware telephoto 2.2 MP) -> still passes (a) || (b)
    const pass2xOnly = evaluateT3FramingClearance({
      aspectRatio: '4:5',
      oneX: { width: 1440, height: 1800, megapixels: 2.59, zoomMode: 'native-1x' },
      twoX: { width: 1320, height: 1650, megapixels: 2.178, zoomMode: 'hardware-zoom' },
    });
    expect(pass2xOnly.status).toBe('pass');

    // Both below floors -> fail (with floor truncation so 3.996 -> 3.99 and 2.1739 -> 2.173)
    const failBoth = evaluateT3FramingClearance({
      aspectRatio: '3:4',
      oneX: { width: 1999, height: 1999, megapixels: 3.996, zoomMode: 'native-1x' },
      twoX: { width: 1275, height: 1705, megapixels: 2.1739, zoomMode: 'digital-crop' },
    });
    expect(failBoth.status).toBe('fail');
    expect(failBoth.metrics.oneXMegapixels).toBe(3.99);
    expect(failBoth.metrics.twoXMegapixels).toBe(2.173);
    expect(failBoth.summary).toContain('1x=3.99 MP');
    expect(failBoth.summary).toContain('2x=2.173 MP');

    const applyLensMode = vi.fn(async (mode: '1x' | '2x') => ({
      appliedMode: mode === '2x' ? ('digital-crop' as const) : ('native-1x' as const),
      zoomFactor: mode === '2x' ? (2 as const) : (1 as const),
    }));
    const t3Runner = await runT3FramingCheck(
      {
        applyLensMode,
        capturePhoto: async (opts) =>
          opts.lensMode === '2x'
            ? {
                blob: new Blob(['2x']),
                width: 1512,
                height: 2016,
                megapixels: 3.05,
                byteSize: 2,
                mimeType: 'image/jpeg',
                captureSource: 'image-capture',
                zoomMode: 'digital-crop',
                meets4MpTarget: false,
                meets2MpFloor: true,
                meetsDetailFloor: true,
              }
            : {
                blob: new Blob(['1x']),
                width: 3024,
                height: 4032,
                megapixels: 12.19,
                byteSize: 2,
                mimeType: 'image/jpeg',
                captureSource: 'image-capture',
                zoomMode: 'native-1x',
                meets4MpTarget: true,
                meets2MpFloor: true,
                meetsDetailFloor: true,
              },
      },
      '3:4',
      '2x'
    );
    expect(t3Runner.status).toBe('pass');
    expect(applyLensMode.mock.calls.map((c) => c[0])).toEqual(['1x', '2x', '2x']);
  });

  it('T4 checks >= 12 FPS, <= 480x640 inference resolution, and <= 3000 ms WebGL recovery', () => {
    const pass = evaluateT4MediaPipeStability({
      modelState: 'ready',
      delegateMode: 'GPU',
      inferenceFps: 18,
      inferenceResolution: { width: 480, height: 640 },
      contextLossCount: 1,
      unrecoveredContextLossCount: 0,
      lastRecoveryDurationMs: 420,
      maxRecoveryDurationMs: 420,
      consecutiveErrors: 0,
      inferenceErrorCount: 0,
      memory: { usedJSHeapSizeMB: 48, totalJSHeapSizeMB: 64, jsHeapSizeLimitMB: 2048 },
    });
    expect(pass.status).toBe('pass');
    expect(pass.metrics.withinInferenceBounds).toBe(true);

    const badRes = evaluateT4MediaPipeStability({
      modelState: 'ready',
      delegateMode: 'GPU',
      inferenceFps: 20,
      inferenceResolution: { width: 720, height: 960 },
      contextLossCount: 0,
      unrecoveredContextLossCount: 0,
      lastRecoveryDurationMs: null,
      maxRecoveryDurationMs: 0,
      consecutiveErrors: 0,
      inferenceErrorCount: 0,
      memory: null,
    });
    expect(badRes.status).toBe('fail');

    const slowRecovery = evaluateT4MediaPipeStability({
      modelState: 'ready',
      delegateMode: 'CPU',
      inferenceFps: 14,
      inferenceResolution: { width: 360, height: 480 },
      contextLossCount: 1,
      unrecoveredContextLossCount: 0,
      lastRecoveryDurationMs: 3400,
      maxRecoveryDurationMs: 3400,
      consecutiveErrors: 0,
      inferenceErrorCount: 0,
      memory: null,
    });
    expect(slowRecovery.status).toBe('fail');
    expect(slowRecovery.metrics.pivotTriggered).toBe(true);
  });

  it('T5 requires running AudioContext and user Mute-switch-ON confirmation, awaiting async audio prime', async () => {
    const awaiting = evaluateT5AudioMuteSwitch({
      diagnostics: {
        audioSessionSupported: true,
        audioSessionType: 'playback',
        audioContextState: 'running',
        primed: true,
        speechSupported: true,
        voiceCount: 4,
      },
      muteSwitchAudible: null,
    });
    expect(awaiting.status).toBe('warn');

    const passed = evaluateT5AudioMuteSwitch({
      diagnostics: {
        audioSessionSupported: true,
        audioSessionType: 'playback',
        audioContextState: 'running',
        primed: true,
        speechSupported: true,
        voiceCount: 4,
      },
      muteSwitchAudible: true,
    });
    expect(passed.status).toBe('pass');

    const failed = evaluateT5AudioMuteSwitch({
      diagnostics: {
        audioSessionSupported: true,
        audioSessionType: 'playback',
        audioContextState: 'suspended',
        primed: true,
        speechSupported: true,
        voiceCount: 0,
      },
      muteSwitchAudible: true,
    });
    expect(failed.status).toBe('fail');

    // runT5AudioCheck awaits primeFromUserGestureAsync() before reading audioContextState
    let ctxState: 'suspended' | 'running' = 'suspended';
    const mockCoach = {
      primeFromUserGesture: vi.fn(() => ({
        audioSessionSupported: true,
        audioSessionType: 'playback',
        audioContextState: ctxState,
        primed: true,
        speechSupported: true,
        voiceCount: 2,
      })),
      primeFromUserGestureAsync: vi.fn(async () => {
        await Promise.resolve();
        ctxState = 'running';
        return {
          audioSessionSupported: true,
          audioSessionType: 'playback',
          audioContextState: ctxState,
          primed: true,
          speechSupported: true,
          voiceCount: 2,
        };
      }),
      playDiagnosticToneSweep: vi.fn(),
      getDiagnostics: vi.fn(() => ({
        audioSessionSupported: true,
        audioSessionType: 'playback',
        audioContextState: ctxState,
        primed: true,
        speechSupported: true,
        voiceCount: 2,
      })),
    };

    const t5Result = await runT5AudioCheck({ audioCoach: mockCoach }, true);
    expect(mockCoach.primeFromUserGestureAsync).toHaveBeenCalledTimes(1);
    expect(mockCoach.playDiagnosticToneSweep).toHaveBeenCalledTimes(1);
    expect(t5Result.status).toBe('pass');
    expect(t5Result.metrics.audioContextState).toBe('running');
  });

  it('T6 checks active WakeLock and granted Tilt >= 5 Hz', () => {
    const pass = evaluateT6WakeLockAndTilt({
      wakeLockState: {
        supported: true,
        status: 'active',
        shouldHold: true,
        reacquireCount: 1,
        lastError: null,
      },
      tiltState: {
        supported: true,
        permissionState: 'granted',
        tiltDeg: 2,
        sampleRateHz: 8,
        hasReceivedSample: true,
        listenerAttached: true,
        lastError: null,
      },
    });
    expect(pass.status).toBe('pass');

    const lowHz = evaluateT6WakeLockAndTilt({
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
        sampleRateHz: 3,
        hasReceivedSample: true,
        listenerAttached: true,
        lastError: null,
      },
    });
    expect(lowHz.status).toBe('fail');
  });

  it('T7 writes 60 frames under __diag_stress__, verifies byteSize, and leaves 0 residue', async () => {
    const persistedRecords = new Map<string, StoredFrameRecord>();
    const persistMock = vi.fn(async () => true);

    // Lightweight mock FrameStore backed by a Map to validate T7 orchestration & cleanup
    const realBase = createFrameStore({
      indexedDB: null,
      storage: { persist: persistMock },
      urlRegistry: createObjectUrlRegistry({
        createObjectURL: () => 'blob:diag/test',
        revokeObjectURL: () => {},
      }),
    });

    const mockStore: typeof realBase = {
      ...realBase,
      isSupported: () => true,
      putFrames: async (records: FrameRecordInput[]) => {
        const out: StoredFrameRecord[] = records.map((r) => {
          const normalized: StoredFrameRecord = {
            ...r,
            shootId: r.shootId ?? T7_STRESS_SHOOT_ID,
            poseGroupKey: r.poseGroupKey ?? 'pose-01',
            takeIndex: r.takeIndex ?? 1,
            idempotencyKey: r.idempotencyKey ?? `idem-${r.id}`,
            uploadStatus: r.uploadStatus ?? ('pending' as const),
            width: r.width ?? 3024,
            height: r.height ?? 4032,
            megapixels: r.megapixels ?? 12.19,
            byteSize: r.byteSize ?? r.blob.size,
            mimeType: r.mimeType ?? ('image/jpeg' as const),
            captureSource: r.captureSource ?? ('image-capture' as const),
          };
          persistedRecords.set(r.id, normalized);
          return normalized;
        });
        return out;
      },
      listFrames: async (opts) => {
        const all = Array.from(persistedRecords.values());
        return opts?.shootId ? all.filter((r) => r.shootId === opts.shootId) : all;
      },
      deleteFramesByShootId: async (shootId) => {
        let deleted = 0;
        for (const [key, val] of persistedRecords.entries()) {
          if (val.shootId === shootId) {
            persistedRecords.delete(key);
            deleted += 1;
          }
        }
        return deleted;
      },
    };

    // Keep an unrelated user frame intact to verify shootId isolation
    await mockStore.putFrames([
      {
        id: 'user-real-1',
        shootId: 'window-light-editorial',
        shotId: 'wle-1',
        shotTitle: 'Real Shot',
        shotIndex: 0,
        aspectRatio: '3:4',
        postureScore: 90,
        expressionScore: 90,
        expressionName: 'Soft Editorial',
        capturedAt: 1000,
        blob: new Blob(['real'], { type: 'image/jpeg' }),
      },
    ]);

    const t7 = await runT7StorageStressCheck(mockStore, {
      targetCount: 60,
      batchSize: 3,
      blobBytes: 64 * 1024,
    });

    expect(t7.status).toBe('pass');
    expect(t7.metrics.writtenCount).toBe(60);
    expect(t7.metrics.verifiedCount).toBe(60);
    expect(t7.metrics.residueCount).toBe(0);
    expect(t7.metrics.persistentStorageGranted).toBe(true);
    expect(persistedRecords.size).toBe(1);
    expect(persistedRecords.has('user-real-1')).toBe(true);

    const failureCheck = evaluateT7StorageStress({
      targetCount: 60,
      writtenCount: 57,
      verifiedCount: 57,
      residueCount: 3,
      blobBytesEach: 2_200_000,
      persistentStorageGranted: false,
      durationMs: 1200,
      errors: ['QuotaExceededError'],
    });
    expect(failureCheck.status).toBe('fail');

    const report = buildDiagnosticReport({ T7: t7 });
    expect(report.schemaVersion).toBe('cadre-diag-v1');
    expect(report.overallStatus).toBe('incomplete');
    expect(report.stepTelemetry).toBeUndefined();
  });

  it('summarizes and attaches stepTelemetry on VisionDiagnosticsSnapshot and DiagnosticReport', () => {
    const records: StepTelemetryRecord[] = [
      {
        shotId: 'wle-1',
        stepId: 'wle-1-mark',
        stepCategory: 'mark_frame',
        outcome: 'completed',
        tries: 1,
        durationMs: 650,
        softAcceptReason: null,
        mirroredAccepted: false,
        abstainedJoints: [],
        hadHardBlocker: false,
      },
      {
        shotId: 'wle-1',
        stepId: 'wle-1-base',
        stepCategory: 'base_turn',
        outcome: 'skipped',
        tries: 0,
        durationMs: 0,
        softAcceptReason: null,
        mirroredAccepted: true,
        abstainedJoints: ['leftElbow'],
        hadHardBlocker: false,
      },
      {
        shotId: 'wle-1',
        stepId: 'wle-1-hands',
        stepCategory: 'hands_arms',
        outcome: 'soft_accepted',
        tries: 3,
        durationMs: 11_100,
        softAcceptReason: 'try3_timeout',
        mirroredAccepted: true,
        abstainedJoints: [],
        hadHardBlocker: true,
      },
      {
        shotId: 'wle-1',
        stepId: 'wle-1-head',
        stepCategory: 'head_gaze',
        outcome: 'soft_accepted',
        tries: 2,
        durationMs: 7_500,
        softAcceptReason: 'long_stillness',
        mirroredAccepted: false,
        abstainedJoints: [],
        hadHardBlocker: false,
      },
      {
        shotId: 'wle-1',
        stepId: 'wle-1-expr',
        stepCategory: 'breath_expression',
        outcome: 'clicker_accepted',
        tries: 1,
        durationMs: 900,
        softAcceptReason: 'clicker_override',
        mirroredAccepted: false,
        abstainedJoints: [],
        hadHardBlocker: false,
      },
    ];

    const summary = summarizeStepTelemetry(records);
    expect(summary).toEqual({
      totalSteps: 5,
      skipped: 1,
      completed: 1,
      softAccepted: 2,
      clickerAccepted: 1,
      softAcceptReasons: {
        try3Timeout: 1,
        longStillness: 1,
        clickerOverride: 1,
      },
      mirroredAccepted: 2,
      abstainedJointsCount: 1,
      hardBlockerCount: 1,
    });

    expect(summarizeStepTelemetry([])).toEqual({
      totalSteps: 0,
      skipped: 0,
      completed: 0,
      softAccepted: 0,
      clickerAccepted: 0,
      softAcceptReasons: {
        try3Timeout: 0,
        longStillness: 0,
        clickerOverride: 0,
      },
      mirroredAccepted: 0,
      abstainedJointsCount: 0,
      hardBlockerCount: 0,
    });

    const t4 = runT4StabilityCheck({
      getVisionDiagnostics: () => ({
        modelState: 'ready',
        delegateMode: 'GPU',
        inferenceFps: 18,
        inferenceResolution: { width: 320, height: 426 },
        contextLossCount: 0,
        unrecoveredContextLossCount: 0,
        lastRecoveryDurationMs: null,
        maxRecoveryDurationMs: 0,
        consecutiveErrors: 0,
        inferenceErrorCount: 0,
        memory: null,
        stepTelemetry: records,
      }),
    });
    expect(t4.status).toBe('pass');

    const reportWithSteps = buildDiagnosticReport({ T4: t4 }, null, records);
    expect(reportWithSteps.stepTelemetry).toHaveLength(5);
    expect(reportWithSteps.stepTelemetrySummary).toEqual(summary);
  });
});
