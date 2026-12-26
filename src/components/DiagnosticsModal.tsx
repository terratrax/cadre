import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  HardDrive,
  Play,
  RefreshCw,
  ShieldAlert,
  Timer,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import type { AspectRatioKey, LensMode } from '@/src/types/shoot';
import { audioCoach } from '@/src/utils/audioCoach';
import type { CapturePhotoResult, LensApplyResult } from '@/src/utils/capturePipeline';
import {
  buildDiagnosticReport,
  type DiagnosticCheckId,
  type DiagnosticCheckResult,
  type DiagnosticPrintAspect,
  type DiagnosticStatus,
  evaluateT5AudioMuteSwitch,
  runT1CaptureCheck,
  runT2BurstCheck,
  runT3FramingCheck,
  runT4StabilityCheck,
  runT5AudioCheck,
  runT6WakeLockAndTiltCheck,
  runT7StorageStressCheck,
  summarizeStepTelemetry,
  type VisionDiagnosticsSnapshot,
} from '@/src/utils/diagnosticsEngine';
import { frameStore } from '@/src/utils/frameStore';
import type { TiltManagerState, WakeLockState } from '@/src/utils/mobileCapabilities';
import type { VisionModelState } from '@/src/hooks/useVisionDirector';

interface DiagnosticsModalProps {
  isOpen: boolean;
  facingMode: 'user' | 'environment';
  priorLensMode: LensMode;
  onSwitchFacingMode: (facingMode: 'user' | 'environment') => void;
  captureDiagnosticFrame: (opts: {
    aspectRatio: AspectRatioKey;
    lensMode?: LensMode;
    deferThumbnail?: boolean;
  }) => Promise<CapturePhotoResult>;
  applyLensMode: (lensMode: LensMode) => Promise<LensApplyResult>;
  getVisionDiagnostics: () => VisionDiagnosticsSnapshot;
  modelState?: VisionModelState;
  requestWakeLock: () => Promise<boolean>;
  getWakeLockState: () => WakeLockState;
  requestTiltPermission: () => Promise<TiltManagerState['permissionState']>;
  getTiltState: () => TiltManagerState;
  onHeavyCheckActiveChange?: (active: boolean) => void;
  onClose: () => void;
}

const STATUS_BADGE: Record<DiagnosticStatus, { label: string; className: string }> = {
  idle: { label: 'NOT RUN', className: 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93]' },
  running: { label: 'RUNNING', className: 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]' },
  pass: { label: 'PASS', className: 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]' },
  fail: { label: 'FAIL', className: 'border-[#E03E2D]/60 bg-[#E03E2D]/15 text-[#E03E2D]' },
  warn: { label: 'CONFIRM', className: 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]' },
};

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const DiagnosticsModal: React.FC<DiagnosticsModalProps> = ({
  isOpen,
  facingMode,
  priorLensMode,
  onSwitchFacingMode,
  captureDiagnosticFrame,
  applyLensMode,
  getVisionDiagnostics,
  modelState,
  requestWakeLock,
  getWakeLockState,
  requestTiltPermission,
  getTiltState,
  onHeavyCheckActiveChange,
  onClose,
}) => {
  const [printAspect, setPrintAspect] = useState<DiagnosticPrintAspect>('3:4');
  const [results, setResults] = useState<Partial<Record<DiagnosticCheckId, DiagnosticCheckResult>>>(
    {}
  );
  const [runningId, setRunningId] = useState<DiagnosticCheckId | 'ALL' | null>(null);
  const [muteConfirmed, setMuteConfirmed] = useState<boolean | null>(null);
  const [soakActive, setSoakActive] = useState(false);
  const [soakStartedAt, setSoakStartedAt] = useState<number | null>(null);
  const [soakElapsedMs, setSoakElapsedMs] = useState(0);
  const [liveVisionSnap, setLiveVisionSnap] = useState<VisionDiagnosticsSnapshot | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimate | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const soakTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const busy =
      runningId === 'T1' || runningId === 'T2' || runningId === 'T3' || runningId === 'T7';
    onHeavyCheckActiveChange?.(busy);
    return () => {
      onHeavyCheckActiveChange?.(false);
    };
  }, [runningId, onHeavyCheckActiveChange]);

  const refreshLiveTelemetry = useCallback(() => {
    setLiveVisionSnap(getVisionDiagnostics());
    void frameStore.getStorageEstimate().then((est) => setStorageEstimate(est));
  }, [getVisionDiagnostics]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        refreshLiveTelemetry();
      }
    });
    const id = setInterval(() => {
      setLiveVisionSnap(getVisionDiagnostics());
    }, 250);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isOpen, modelState, getVisionDiagnostics, refreshLiveTelemetry]);

  useEffect(() => {
    if (!soakActive || soakStartedAt === null) {
      if (soakTimerRef.current) {
        clearInterval(soakTimerRef.current);
        soakTimerRef.current = null;
      }
      return;
    }

    soakTimerRef.current = setInterval(() => {
      const elapsed = Date.now() - soakStartedAt;
      setSoakElapsedMs(elapsed);
      const t4 = runT4StabilityCheck({ getVisionDiagnostics }, elapsed);
      setResults((prev) => ({ ...prev, T4: t4 }));
      if (elapsed >= FIFTEEN_MINUTES_MS) {
        setSoakActive(false);
      }
    }, 1000);

    return () => {
      if (soakTimerRef.current) {
        clearInterval(soakTimerRef.current);
        soakTimerRef.current = null;
      }
    };
  }, [soakActive, soakStartedAt, getVisionDiagnostics]);

  const setResult = useCallback((res: DiagnosticCheckResult) => {
    setResults((prev) => ({ ...prev, [res.id]: res }));
  }, []);

  const handleRunT1 = useCallback(async () => {
    setRunningId('T1');
    try {
      const res = await runT1CaptureCheck(
        {
          capturePhoto: captureDiagnosticFrame,
          getFacingMode: () => facingMode,
          applyLensMode,
          priorLensMode,
        },
        printAspect,
        priorLensMode
      );
      setResult(res);
      return res;
    } finally {
      setRunningId(null);
    }
  }, [applyLensMode, captureDiagnosticFrame, facingMode, printAspect, priorLensMode, setResult]);

  const handleRunT2 = useCallback(
    async (poseCount: 1 | 5) => {
      setRunningId('T2');
      try {
        const res = await runT2BurstCheck(
          { capturePhoto: captureDiagnosticFrame, applyLensMode, priorLensMode },
          { aspectRatio: printAspect, poseCount, priorLensMode }
        );
        setResult(res);
        return res;
      } finally {
        setRunningId(null);
      }
    },
    [applyLensMode, captureDiagnosticFrame, printAspect, priorLensMode, setResult]
  );

  const handleRunT3 = useCallback(async () => {
    setRunningId('T3');
    try {
      const res = await runT3FramingCheck(
        { capturePhoto: captureDiagnosticFrame, applyLensMode, priorLensMode },
        printAspect,
        priorLensMode
      );
      setResult(res);
      return res;
    } finally {
      setRunningId(null);
    }
  }, [applyLensMode, captureDiagnosticFrame, printAspect, priorLensMode, setResult]);

  const handleSampleT4 = useCallback(() => {
    const res = runT4StabilityCheck({ getVisionDiagnostics }, soakElapsedMs);
    setResult(res);
    return res;
  }, [getVisionDiagnostics, setResult, soakElapsedMs]);

  const handleRunT5 = useCallback(
    async (audibleOverride: boolean | null = null) => {
      setMuteConfirmed(audibleOverride);
      const res = await runT5AudioCheck({ audioCoach }, audibleOverride);
      setResult(res);
      return res;
    },
    [setResult]
  );

  const handleConfirmT5 = useCallback(
    async (audible: boolean) => {
      setMuteConfirmed(audible);
      const diagnostics = await audioCoach.primeFromUserGestureAsync();
      const res = evaluateT5AudioMuteSwitch({
        diagnostics,
        muteSwitchAudible: audible,
      });
      setResult(res);
    },
    [setResult]
  );

  const handleRunT6 = useCallback(async () => {
    setRunningId('T6');
    try {
      const res = await runT6WakeLockAndTiltCheck({
        requestWakeLock,
        getWakeLockState,
        requestTiltPermission,
        getTiltState,
      });
      setResult(res);
      return res;
    } finally {
      setRunningId(null);
    }
  }, [getTiltState, getWakeLockState, requestTiltPermission, requestWakeLock, setResult]);

  const handleRunT7 = useCallback(async () => {
    setRunningId('T7');
    try {
      const res = await runT7StorageStressCheck(frameStore);
      setResult(res);
      refreshLiveTelemetry();
      return res;
    } finally {
      setRunningId(null);
    }
  }, [refreshLiveTelemetry, setResult]);

  const handleRunAutomatedSuite = useCallback(async () => {
    setRunningId('ALL');
    // Trigger WakeLock + iOS DeviceOrientationEvent.requestPermission() synchronously inside tap gesture
    const wakePromise = requestWakeLock();
    const tiltPromise = requestTiltPermission();
    try {
      const t1 = await runT1CaptureCheck(
        {
          capturePhoto: captureDiagnosticFrame,
          getFacingMode: () => facingMode,
          applyLensMode,
          priorLensMode,
        },
        printAspect,
        priorLensMode
      );
      setResult(t1);

      const t2 = await runT2BurstCheck(
        { capturePhoto: captureDiagnosticFrame, applyLensMode, priorLensMode },
        { aspectRatio: printAspect, poseCount: 1, priorLensMode }
      );
      setResult(t2);

      const t3 = await runT3FramingCheck(
        { capturePhoto: captureDiagnosticFrame, applyLensMode, priorLensMode },
        printAspect,
        priorLensMode
      );
      setResult(t3);

      // Let MediaPipe inference recover for >1s after T1-T3 still captures before sampling T4 FPS
      await new Promise((resolve) => setTimeout(resolve, 1500));

      const t4 = runT4StabilityCheck({ getVisionDiagnostics }, soakElapsedMs);
      setResult(t4);

      await Promise.allSettled([wakePromise, tiltPromise]);
      const t6 = await runT6WakeLockAndTiltCheck({
        requestWakeLock,
        getWakeLockState,
        requestTiltPermission,
        getTiltState,
      });
      setResult(t6);

      const t7 = await runT7StorageStressCheck(frameStore);
      setResult(t7);
      refreshLiveTelemetry();
    } finally {
      setRunningId(null);
    }
  }, [
    applyLensMode,
    captureDiagnosticFrame,
    facingMode,
    getTiltState,
    getVisionDiagnostics,
    getWakeLockState,
    printAspect,
    priorLensMode,
    refreshLiveTelemetry,
    requestTiltPermission,
    requestWakeLock,
    setResult,
    soakElapsedMs,
  ]);

  const stepTelemetry = useMemo(
    () => liveVisionSnap?.stepTelemetry ?? [],
    [liveVisionSnap?.stepTelemetry]
  );
  const stepTelemetrySummary = useMemo(
    () => summarizeStepTelemetry(stepTelemetry),
    [stepTelemetry]
  );

  const report = useMemo(
    () => buildDiagnosticReport(results, storageEstimate, stepTelemetry),
    [results, storageEstimate, stepTelemetry]
  );

  const handleCopyJson = useCallback(() => {
    const json = JSON.stringify(report, null, 2);
    navigator.clipboard?.writeText(json).catch(() => {});
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  }, [report]);

  const handleDownloadJson = useCallback(() => {
    const json = JSON.stringify(report, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadre-diagnostics-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [report]);

  if (!isOpen) return null;

  const t1 = results.T1;
  const t2 = results.T2;
  const t3 = results.T3;
  const t4 = results.T4;
  const t5 = results.T5;
  const t6 = results.T6;
  const t7 = results.T7;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#262624] bg-[#141414] text-[#F5F3EF]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262624] px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-xl font-normal">On-Device Verification (T1–T7)</h2>
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                  report.overallStatus === 'pass'
                    ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]'
                    : report.overallStatus === 'fail'
                      ? 'border-[#E03E2D]/60 bg-[#E03E2D]/15 text-[#E03E2D]'
                      : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93]'
                }`}
              >
                {report.overallStatus.toUpperCase()}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-xs text-[#9E9A93]">
              Camera stays live for T1–T4 (auto-shutter paused while open) · Zero third-party beacons · Build{' '}
              {typeof __CADRE_BUILD_SHA__ === 'string' ? __CADRE_BUILD_SHA__ : 'dev'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics harness"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262624] bg-[#0E0E0D] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] text-[#9E9A93]">Print Aspect:</span>
            {(['3:4', '4:5'] as const).map((aspect) => (
              <button
                key={aspect}
                type="button"
                onClick={() => setPrintAspect(aspect)}
                className={`min-h-[36px] rounded-lg border px-2.5 font-mono text-xs ${
                  printAspect === aspect
                    ? 'border-[#F5F3EF] bg-[#F5F3EF] font-semibold text-[#0A0A0A]'
                    : 'border-[#262624] bg-[#141414] text-[#9E9A93] hover:text-[#F5F3EF]'
                }`}
              >
                {aspect}
              </button>
            ))}

            <button
              type="button"
              onClick={() =>
                onSwitchFacingMode(facingMode === 'environment' ? 'user' : 'environment')
              }
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#262624] bg-[#141414] px-3 font-mono text-xs text-[#F5F3EF] hover:border-[#F5F3EF]/40"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#9E9A93]" />
              <span>Camera: {facingMode === 'environment' ? 'Rear (1x)' : 'Front (Switch to Rear)'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningId !== null}
              onClick={() => void handleRunAutomatedSuite()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#E03E2D] px-3.5 text-xs font-semibold text-[#F5F3EF] hover:opacity-90 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{runningId === 'ALL' ? 'Running Suite...' : 'Run Automated Suite'}</span>
            </button>
            <button
              type="button"
              onClick={handleCopyJson}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#262624] bg-[#141414] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
            >
              {copiedJson ? (
                <ClipboardCheck className="h-3.5 w-3.5 text-[#10B981]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copiedJson ? 'Copied' : 'Copy JSON'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#262624] bg-[#141414] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export</span>
            </button>
          </div>
        </div>

        {/* Scrollable T1-T7 Check Cards */}
        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          {/* T1 */}
          <DiagnosticCard
            icon={<Camera className="h-4 w-4" />}
            title="T1 · Still Capture MP & Laplacian Sharpness"
            threshold=">= 4.0 MP after 3:4/4:5 crop · Laplacian >= 18 (@ <= 1536 px)"
            status={runningId === 'T1' ? 'running' : t1?.status ?? 'idle'}
            summary={t1?.summary}
            actions={
              <button
                type="button"
                disabled={runningId !== null}
                onClick={() => void handleRunT1()}
                className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
              >
                Run T1 ({printAspect})
              </button>
            }
          />

          {/* T2 */}
          <DiagnosticCard
            icon={<Timer className="h-4 w-4" />}
            title="T2 · Sequential 3-Frame Burst Cadence"
            threshold="<= 3500 ms per 3-frame burst (420 ms spacing) · >= 4.0 MP · Laplacian >= 18"
            status={runningId === 'T2' ? 'running' : t2?.status ?? 'idle'}
            summary={t2?.summary}
            actions={
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={runningId !== null}
                  onClick={() => void handleRunT2(1)}
                  className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
                >
                  Run 1×3 Quick
                </button>
                <button
                  type="button"
                  disabled={runningId !== null}
                  onClick={() => void handleRunT2(5)}
                  className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
                >
                  Run 5×3 (15 Frames)
                </button>
              </div>
            }
          />

          {/* T3 */}
          <DiagnosticCard
            icon={<Camera className="h-4 w-4" />}
            title="T3 · 1x / 2x Framing Clearance vs. BC2 Floors"
            threshold="(1x >= 4.0 MP native) OR (2x >= 2.174 MP Hero Reframe & >= 1.50 MP detail)"
            status={runningId === 'T3' ? 'running' : t3?.status ?? 'idle'}
            summary={t3?.summary}
            actions={
              <button
                type="button"
                disabled={runningId !== null}
                onClick={() => void handleRunT3()}
                className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
              >
                Test 1x & 2x
              </button>
            }
          />

          {/* T4 */}
          <DiagnosticCard
            icon={<Activity className="h-4 w-4" />}
            title="T4 · MediaPipe FPS & WebGL Stability"
            threshold=">= 12 FPS · <= 480×640 input · 0 unrecovered context losses · <= 3.0 s recovery"
            status={t4?.status ?? 'idle'}
            summary={
              t4?.summary ??
              (liveVisionSnap
                ? `Live: ${liveVisionSnap.inferenceFps} FPS · ${
                    liveVisionSnap.inferenceResolution
                      ? `${liveVisionSnap.inferenceResolution.width}×${liveVisionSnap.inferenceResolution.height}`
                      : 'waiting for video'
                  } · ${liveVisionSnap.delegateMode} · ${liveVisionSnap.contextLossCount} context losses${
                    liveVisionSnap.memory ? ` · ${liveVisionSnap.memory.usedJSHeapSizeMB} MB heap` : ''
                  }`
                : undefined)
            }
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSampleT4}
                  className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                >
                  Sample T4
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (soakActive) {
                      setSoakActive(false);
                    } else {
                      setSoakStartedAt(Date.now());
                      setSoakElapsedMs(0);
                      setSoakActive(true);
                    }
                  }}
                  className={`min-h-[38px] rounded-lg border px-3 font-mono text-xs ${
                    soakActive
                      ? 'border-[#10B981]/60 bg-[#10B981]/15 text-[#10B981]'
                      : 'border-[#262624] bg-[#1C1C1B] text-[#9E9A93] hover:text-[#F5F3EF]'
                  }`}
                >
                  {soakActive
                    ? `Stop Soak (${formatElapsed(soakElapsedMs)} / 15:00)`
                    : 'Start 15-Min Soak'}
                </button>
              </div>
            }
          />

          {/* T5 */}
          <DiagnosticCard
            icon={<Volume2 className="h-4 w-4" />}
            title="T5 · Audio Playback With iPhone Mute Switch ON"
            threshold="audioSession='playback' · AudioContext running · audible sonar + speech with Mute ON"
            status={t5?.status ?? 'idle'}
            summary={t5?.summary}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunT5(muteConfirmed)}
                  className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                >
                  Play Tone & Voice Sweep
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmT5(true)}
                  className="min-h-[38px] rounded-lg border border-[#10B981]/50 bg-[#10B981]/15 px-3 text-xs font-medium text-[#10B981]"
                >
                  Audible w/ Mute ON
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmT5(false)}
                  className="min-h-[38px] rounded-lg border border-[#E03E2D]/50 bg-[#E03E2D]/15 px-3 text-xs font-medium text-[#E03E2D]"
                >
                  Inaudible
                </button>
              </div>
            }
          />

          {/* T6 */}
          <DiagnosticCard
            icon={<ShieldAlert className="h-4 w-4" />}
            title="T6 · Screen Wake Lock & Tilt Spirit Level"
            threshold="WakeLock active (reacquires on visibilitychange) · DeviceOrientation >= 5 Hz"
            status={runningId === 'T6' ? 'running' : t6?.status ?? 'idle'}
            summary={t6?.summary}
            actions={
              <button
                type="button"
                disabled={runningId !== null}
                onClick={() => void handleRunT6()}
                className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
              >
                Run T6 (2s Sample)
              </button>
            }
          />

          {/* T7 */}
          <DiagnosticCard
            icon={<HardDrive className="h-4 w-4" />}
            title="T7 · IndexedDB 20×3 (60-Frame) Storage Stress"
            threshold="Writes 60 × 2.2 MB Blobs (~132 MB), verifies byte sizes, deletes __diag_stress__ (0 residue)"
            status={runningId === 'T7' ? 'running' : t7?.status ?? 'idle'}
            summary={
              t7?.summary ??
              (storageEstimate && typeof storageEstimate.quota === 'number'
                ? `Quota: ${Math.round((storageEstimate.usage ?? 0) / (1024 * 1024))} MB used / ${Math.round(storageEstimate.quota / (1024 * 1024))} MB available`
                : undefined)
            }
            actions={
              <button
                type="button"
                disabled={runningId !== null}
                onClick={() => void handleRunT7()}
                className="min-h-[38px] rounded-lg border border-[#262624] bg-[#1C1C1B] px-3 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
              >
                Run T7 Stress (60×2.2 MB)
              </button>
            }
          />

          {/* Step Director False-Negative Telemetry */}
          <div
            data-testid="step-telemetry-card"
            className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#9E9A93]" />
                <h3 className="text-sm font-semibold text-[#F5F3EF]">
                  Step Director False-Negative Telemetry
                </h3>
              </div>
              <span className="font-mono text-[11px] text-[#9E9A93] tabular-nums">
                {stepTelemetrySummary.totalSteps} recorded
              </span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-5">
              <div className="rounded-lg border border-[#262624] bg-[#141414] px-2.5 py-1.5">
                <p className="text-[10px] text-[#9E9A93]">Total</p>
                <p className="text-sm font-medium text-[#F5F3EF] tabular-nums">
                  {stepTelemetrySummary.totalSteps}
                </p>
              </div>
              <div className="rounded-lg border border-[#262624] bg-[#141414] px-2.5 py-1.5">
                <p className="text-[10px] text-[#9E9A93]">Auto-Skipped</p>
                <p className="text-sm font-medium text-[#9E9A93] tabular-nums">
                  {stepTelemetrySummary.skipped}
                </p>
              </div>
              <div className="rounded-lg border border-[#262624] bg-[#141414] px-2.5 py-1.5">
                <p className="text-[10px] text-[#9E9A93]">Completed</p>
                <p className="text-sm font-medium text-[#10B981] tabular-nums">
                  {stepTelemetrySummary.completed}
                </p>
              </div>
              <div className="rounded-lg border border-[#262624] bg-[#141414] px-2.5 py-1.5">
                <p className="text-[10px] text-[#9E9A93]">Soft-Accepted</p>
                <p className="text-sm font-medium text-[#F59E0B] tabular-nums">
                  {stepTelemetrySummary.softAccepted + stepTelemetrySummary.clickerAccepted}
                </p>
              </div>
              <div className="rounded-lg border border-[#262624] bg-[#141414] px-2.5 py-1.5">
                <p className="text-[10px] text-[#9E9A93]">Mirrored</p>
                <p className="text-sm font-medium text-[#38BDF8] tabular-nums">
                  {stepTelemetrySummary.mirroredAccepted}
                </p>
              </div>
            </div>

            <p className="mt-2 font-mono text-[11px] text-[#9E9A93] tabular-nums">
              Soft-accept breakdown: Try 3={stepTelemetrySummary.softAcceptReasons.try3Timeout} ·
              Stillness={stepTelemetrySummary.softAcceptReasons.longStillness} · Clicker=
              {stepTelemetrySummary.softAcceptReasons.clickerOverride} · Abstained joints=
              {stepTelemetrySummary.abstainedJointsCount}
            </p>

            {stepTelemetry.length > 0 ? (
              <div className="mt-3 max-h-40 space-y-1 overflow-y-auto border-t border-[#262624] pt-2 font-mono text-[11px]">
                {stepTelemetry
                  .slice(-20)
                  .reverse()
                  .map((rec, idx) => (
                    <div
                      key={`${rec.shotId}-${rec.stepId}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#262624]/70 bg-[#141414] px-2.5 py-1"
                    >
                      <span className="truncate text-[#F5F3EF]">
                        {rec.shotId} · {rec.stepCategory}
                      </span>
                      <span className="text-[#9E9A93] tabular-nums">
                        {rec.outcome} (try {rec.tries}, {rec.durationMs}ms
                        {rec.softAcceptReason ? `, ${rec.softAcceptReason}` : ''}
                        {rec.mirroredAccepted ? ', mirrored' : ''}
                        {rec.abstainedJoints.length > 0
                          ? `, abstained:[${rec.abstainedJoints.join(',')}]`
                          : ''}
                        )
                      </span>
                    </div>
                  ))}
              </div>
            ) : (
              <p className="mt-2 font-mono text-[11px] text-[#66615B]">
                No step director records yet — step outcomes appear here during guided capture.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface DiagnosticCardProps {
  icon: React.ReactNode;
  title: string;
  threshold: string;
  status: DiagnosticStatus;
  summary?: string;
  actions: React.ReactNode;
}

const DiagnosticCard: React.FC<DiagnosticCardProps> = ({
  icon,
  title,
  threshold,
  status,
  summary,
  actions,
}) => {
  const badge = STATUS_BADGE[status];
  return (
    <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[#9E9A93]">{icon}</span>
            <h3 className="text-sm font-semibold text-[#F5F3EF]">{title}</h3>
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${badge.className}`}>
              {status === 'pass' && <CheckCircle2 className="h-3 w-3" />}
              {status === 'fail' && <XCircle className="h-3 w-3" />}
              {badge.label}
            </span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-[#9E9A93]">{threshold}</p>
          {summary && <p className="mt-2 text-xs text-[#F5F3EF]">{summary}</p>}
        </div>
        <div className="shrink-0">{actions}</div>
      </div>
    </div>
  );
};
