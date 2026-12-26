import React from 'react';
import {
  Activity,
  Camera,
  Check,
  ChevronDown,
  Eye,
  Focus,
  Hand,
  Layers,
  QrCode,
  Radio,
  ScanFace,
  ShieldCheck,
  Sliders,
  Sparkles,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { EXPRESSION_LIST, EXPRESSION_PROFILES } from '@/src/data/expressions';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { SimulatorControls } from '@/src/hooks/useVisionDirector';
import type {
  CameraPrefs,
  ExposureStatus,
  ExpressionProfileId,
  LensMode,
  QRShootManifest,
  ShotDirective,
  VisionTelemetry,
} from '@/src/types/shoot';
import type { LensApplyResult } from '@/src/utils/capturePipeline';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import { isExpressionGatedShot, isSkeletonGatedShot } from '@/src/utils/poseEngine';
import { resolveStudioName } from '@/src/utils/studioStorageMode';
import { LightingDiagram } from './LightingDiagram';
import { PWAInstallButton } from './PWAInstallButton';

interface DirectorRailProps {
  manifest: QRShootManifest;
  pairingSession?: Bc2PairingSession | null;
  studioName?: string;
  activeShotIndex: number;
  activeShot: ShotDirective;
  telemetry: VisionTelemetry;
  prefs: CameraPrefs;
  lensApplyResult?: LensApplyResult;
  simulator: SimulatorControls;
  capturedCountsByShot: Record<string, number>;
  debugHud?: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectShot: (index: number) => void;
  onSelectManifest: (manifest: QRShootManifest) => void;
  onOpenQRScanner: () => void;
  onOpenSetupSheet: () => void;
  onOpenDiagnostics: () => void;
  onToggleDebugHud?: () => void;
  onUpdatePrefs: (patch: Partial<CameraPrefs>) => void;
  onOverrideExpression: (expressionId: ExpressionProfileId) => void;
  onToggleShotGating: (gate: 'skeleton' | 'expression') => void;
  onUpdateSimulator: (patch: Partial<SimulatorControls>) => void;
}

const EXPOSURE_LABELS: Record<ExposureStatus, { label: string; color: string }> = {
  balanced: { label: 'Balanced', color: 'text-[#10B981]' },
  backlit: { label: 'Backlit', color: 'text-[#F59E0B]' },
  'low-light': { label: 'Low Light', color: 'text-[#F59E0B]' },
  bright: { label: 'Bright', color: 'text-[#F59E0B]' },
};

export function shouldDiagnosticsStartOpen(p: {
  simulatorEnabled: boolean;
  debugHud: boolean;
}): boolean {
  return p.simulatorEnabled || p.debugHud;
}

export const DirectorRail: React.FC<DirectorRailProps> = ({
  manifest,
  pairingSession = null,
  studioName,
  activeShotIndex,
  activeShot,
  telemetry,
  prefs,
  lensApplyResult,
  simulator,
  capturedCountsByShot,
  debugHud = false,
  mobileOpen,
  onCloseMobile,
  onSelectShot,
  onSelectManifest,
  onOpenQRScanner,
  onOpenSetupSheet,
  onOpenDiagnostics,
  onToggleDebugHud,
  onUpdatePrefs,
  onOverrideExpression,
  onToggleShotGating,
  onUpdateSimulator,
}) => {
  const activeExpression = EXPRESSION_PROFILES[activeShot.expressionId];
  const resolvedStudioName = studioName || resolveStudioName(pairingSession, manifest);
  const [diagOpen, setDiagOpen] = React.useState(() =>
    shouldDiagnosticsStartOpen({ simulatorEnabled: simulator.enabled, debugHud })
  );
  const exposureBadge = EXPOSURE_LABELS[telemetry.exposureStatus];
  const skelGated = isSkeletonGatedShot(activeShot);
  const exprGated = isExpressionGatedShot(activeShot);
  const exprLockedOffByPose =
    activeShot.faceless === true ||
    activeShot.facelessMode === 'native_faceless' ||
    activeShot.gaze === 'face_hidden' ||
    activeShot.gaze === 'eyes_down_closed' ||
    activeShot.gaze === 'detail_crop' ||
    activeShot.gaze === 'over_shoulder_away' ||
    activeShot.gaze === 'away';
  const activeLens: LensMode = prefs.lensMode ?? '1x';
  const lensStatusLabel =
    activeLens === '2x'
      ? lensApplyResult?.appliedMode === 'hardware-zoom'
        ? '2x optical'
        : '2x digital crop (center 50%)'
      : 'native-1x';

  const railContent = (
    <div className="flex h-full flex-col bg-[#141414] text-[#F5F3EF]">
      {/* Shoot Header & QR Scan Trigger */}
      <div className="flex items-start justify-between gap-3 border-b border-[#262624] px-5 py-4">
        <div className="min-w-0">
          <p className="truncate font-mono text-[11px] text-[#9E9A93]">
            {manifest.sourceLabel} · {manifest.shots.length} shots
          </p>
          <h1 className="mt-0.5 line-clamp-2 break-words font-display text-xl font-normal text-[#F5F3EF]">
            {manifest.shootTitle}
          </h1>
          {pairingSession && (
            <p className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-[#10B981]/40 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] text-[#10B981]">
              {resolvedStudioName} · {prefs.keepLocalCopyWhenPaired ? 'Local Copy' : 'Studio-Only'} ·{' '}
              {pairingSession.shootId.slice(0, 8)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onOpenQRScanner();
            }}
            className="hidden lg:inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#E03E2D] px-3 text-xs font-semibold text-[#F5F3EF] transition-opacity hover:opacity-90 whitespace-nowrap"
          >
            <QrCode className="h-3.5 w-3.5" />
            <span>Scan QR</span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close director panel"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Director Content */}
      <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {/* Live Telemetry Readout */}
        <section>
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-[#9E9A93]">Live Coaching Telemetry</h2>
            <span className={`font-mono text-xs tabular-nums ${exposureBadge.color}`}>
              Light · {exposureBadge.label}
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3">
              <p className="text-[11px] text-[#9E9A93]">Posture Match</p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-2xl font-medium tabular-nums text-[#F5F3EF]">
                  {!skelGated ? 'FREE' : telemetry.postureSuspended ? '—' : `${telemetry.postureScore}%`}
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    !skelGated || telemetry.postureSuspended
                      ? 'text-[#9E9A93]'
                      : telemetry.postureScore >= 78
                        ? 'text-[#10B981]'
                        : 'text-[#9E9A93]'
                  }`}
                >
                  {!skelGated
                    ? 'Optional'
                    : telemetry.postureSuspended
                      ? 'Rotate'
                      : telemetry.postureScore >= 78
                        ? 'Locked'
                        : 'Adjust'}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3">
              <p className="text-[11px] text-[#9E9A93]">Facial Expression</p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="font-mono text-2xl font-medium tabular-nums text-[#F5F3EF]">
                  {!exprGated ? 'FREE' : telemetry.expressionSuspended ? '—' : `${telemetry.expressionScore}%`}
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    !exprGated || telemetry.expressionSuspended
                      ? 'text-[#9E9A93]'
                      : telemetry.expressionScore >= 75
                        ? 'text-[#10B981]'
                        : 'text-[#9E9A93]'
                  }`}
                >
                  {!exprGated
                    ? activeShot.gaze === 'face_hidden'
                      ? 'Faceless'
                      : 'Optional'
                    : telemetry.expressionSuspended
                      ? 'No face'
                      : telemetry.expressionScore >= 75
                        ? 'Locked'
                        : 'Cueing'}
                </span>
              </div>
            </div>
          </div>

          {/* Step-by-Step Director Progress */}
          {telemetry.directorStage && (
            <div
              data-testid="step-director-progress"
              className="mt-3 rounded-xl border border-[#262624] bg-[#0E0E0D] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-mono text-[11px] font-medium text-[#F5F3EF] tabular-nums">
                  {telemetry.directorStage === 'stage1_opening'
                    ? 'Stage 1 · Ready Gate'
                    : telemetry.directorStage === 'detail_free'
                      ? 'Detail Framing'
                      : telemetry.directorStage === 'stage2_locked'
                        ? 'All Steps Locked'
                        : `Step ${(telemetry.currentStepIndex ?? 0) + 1} of ${Math.max(1, telemetry.totalSteps ?? 1)}`}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {telemetry.directorStage === 'stage2_steps' && telemetry.currentStepTry && (
                    <span className="rounded border border-[#262624] bg-[#141414] px-1.5 py-0.5 font-mono text-[10px] text-[#9E9A93] tabular-nums">
                      Try {telemetry.currentStepTry}/3
                    </span>
                  )}
                  {telemetry.mirroredPoseActive && (
                    <span className="rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#38BDF8]">
                      Mirrored
                    </span>
                  )}
                  {(telemetry.softAcceptedStepIds?.length ?? 0) > 0 && (
                    <span className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#F59E0B] tabular-nums">
                      Soft {telemetry.softAcceptedStepIds?.length}
                    </span>
                  )}
                </div>
              </div>

              {telemetry.directorStage === 'stage2_steps' && telemetry.currentStepLabel && (
                <p className="mt-1 truncate text-xs text-[#9E9A93]">
                  Focus: <span className="text-[#F5F3EF]">{telemetry.currentStepLabel}</span>
                </p>
              )}

              {telemetry.stepStatuses && telemetry.stepStatuses.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {telemetry.stepStatuses.map((step) => {
                    const pillClass =
                      step.status === 'completed'
                        ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]'
                        : step.status === 'soft_accepted'
                          ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]'
                          : step.status === 'active'
                            ? 'border-[#F5F3EF]/60 bg-[#1C1C1B] text-[#F5F3EF]'
                            : step.status === 'skipped'
                              ? 'border-[#262624] bg-[#141414] text-[#66615B] line-through'
                              : 'border-[#262624] bg-[#141414] text-[#9E9A93]';
                    return (
                      <span
                        key={step.id}
                        className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${pillClass}`}
                      >
                        {step.label}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Joint Angle Breakdown */}
          {telemetry.joints.length > 0 && (
            <div className="mt-3 space-y-1.5 border-t border-[#262624]/80 pt-3">
              {telemetry.joints.map((joint) => (
                <div key={joint.id} className="flex items-center justify-between text-xs">
                  <span className="text-[#9E9A93]">{joint.label}</span>
                  <span className="font-mono tabular-nums text-[#F5F3EF]">
                    {joint.score}%{' '}
                    <span className={joint.aligned ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                      · {joint.aligned ? 'Aligned' : 'Shift'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Lens & Shot Gating Controls */}
        <section className="border-t border-[#262624] pt-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-xs font-semibold text-[#9E9A93]">Lens & Shot Gating</h2>
            {activeLens === '2x' && (
              <span className="font-mono text-[11px] text-[#9E9A93]">
                {lensStatusLabel}
              </span>
            )}
          </div>

          {/* 1x / 2x Lens Selector */}
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            {(['1x', '2x'] as const).map((mode) => {
              const selected = activeLens === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onUpdatePrefs({ lensMode: mode })}
                  aria-pressed={selected}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors ${
                    selected
                      ? 'border-[#F5F3EF] bg-[#F5F3EF] font-semibold text-[#0A0A0A]'
                      : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93] hover:border-[#55524D] hover:text-[#F5F3EF]'
                  }`}
                >
                  <Focus className="h-3.5 w-3.5" />
                  <span>{mode === '1x' ? '1x (24mm)' : '2x (50mm)'}</span>
                </button>
              );
            })}
          </div>

          {/* Optional Skeleton & Expression Gating Toggles */}
          <div className="mt-2.5 space-y-2">
            <ToggleRow
              icon={<UserCheck className="h-4 w-4" />}
              label="Skeleton Pose Gate"
              detail={
                skelGated
                  ? 'Require body alignment for auto-shutter'
                  : 'Off — use Reference PiP + 3s Timer'
              }
              active={skelGated}
              onToggle={() => onToggleShotGating('skeleton')}
            />
            <ToggleRow
              icon={<ScanFace className="h-4 w-4" />}
              label="Expression Gate"
              detail={
                exprLockedOffByPose
                  ? 'Locked off for faceless / non-frontal pose'
                  : exprGated
                    ? 'Require facial expression match'
                    : 'Off — faceless / back-view ready'
              }
              active={exprGated}
              disabled={exprLockedOffByPose}
              onToggle={() => onToggleShotGating('expression')}
            />
          </div>

          {!skelGated && !exprGated && (
            <p className="mt-2 rounded-lg border border-[#262624] bg-[#0E0E0D] px-3 py-2 text-[11px] text-[#9E9A93]">
              Both pose & expression gates are off. Use the Reference PiP, 3s Timer, or Burst shutter.
            </p>
          )}
        </section>

        {/* Expression Target Selector */}
        <section className="border-t border-[#262624] pt-5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-[#9E9A93]">Expression Direction</h2>
            <span className="text-xs text-[#F5F3EF]">{activeExpression.shortLabel}</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[#9E9A93]">{activeExpression.moodNote}</p>

          <div className="mt-3 grid grid-cols-2 gap-1.5">
            {EXPRESSION_LIST.map((expr) => {
              const selected = expr.id === activeShot.expressionId;
              return (
                <button
                  key={expr.id}
                  type="button"
                  onClick={() => onOverrideExpression(expr.id)}
                  className={`min-h-[44px] rounded-lg border px-2.5 text-left text-xs transition-colors truncate ${
                    selected
                      ? 'border-[#F5F3EF] bg-[#F5F3EF] font-semibold text-[#0A0A0A]'
                      : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93] hover:border-[#55524D] hover:text-[#F5F3EF]'
                  }`}
                >
                  {expr.shortLabel}
                </button>
              );
            })}
          </div>
        </section>

        {/* Shot Sequence Queue */}
        <section className="border-t border-[#262624] pt-5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-[#9E9A93]">Shoot Packs & Shot Deck</h2>
            <span className="font-mono text-xs text-[#9E9A93] tabular-nums">
              {activeShotIndex + 1}/{manifest.shots.length}
            </span>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            {SAMPLE_SHOOT_PACKS.map((pack) => {
              const selected = pack.id === manifest.id;
              return (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => {
                    onSelectManifest(pack);
                    onCloseMobile();
                  }}
                  className={`min-h-[44px] rounded-lg border px-2 text-left text-[11px] transition-colors truncate ${
                    selected
                      ? 'border-[#E03E2D]/70 bg-[#1C1C1B] font-semibold text-[#F5F3EF]'
                      : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93] hover:border-[#55524D] hover:text-[#F5F3EF]'
                  }`}
                >
                  {pack.shootTitle}
                </button>
              );
            })}
          </div>

          <div className="mt-3 space-y-2">
            {manifest.shots.map((s, idx) => {
              const isCurrent = idx === activeShotIndex;
              const shotCaptures = capturedCountsByShot[s.id] || 0;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    onSelectShot(idx);
                    onCloseMobile();
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${
                    isCurrent
                      ? 'border-[#E03E2D]/70 bg-[#1C1C1B]'
                      : 'border-[#262624] bg-[#0E0E0D] hover:border-[#3A3A37]'
                  }`}
                >
                  {s.referenceImage ? (
                    <img
                      src={s.referenceImage}
                      alt={s.title}
                      referrerPolicy="no-referrer"
                      className="h-16 w-12 shrink-0 rounded-md object-cover"
                    />
                  ) : (
                    <div className="flex h-16 w-12 shrink-0 items-center justify-center rounded-md bg-[#1C1C1B] font-mono text-xs text-[#9E9A93]">
                      {idx + 1}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[#F5F3EF]">{s.title}</p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-[#9E9A93] tabular-nums">
                      {s.camera.aspectRatio} · {s.camera.focalEquivalentMm}mm ·{' '}
                      {isExpressionGatedShot(s)
                        ? EXPRESSION_PROFILES[s.expressionId].shortLabel
                        : 'Faceless'}
                    </p>
                  </div>
                  {shotCaptures > 0 && (
                    <span className="inline-flex items-center gap-1 font-mono text-xs text-[#10B981] tabular-nums shrink-0">
                      <Check className="h-3.5 w-3.5" />
                      {shotCaptures}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* Compact Lighting Floorplan */}
        <section className="border-t border-[#262624] pt-5">
          <div className="mb-2.5 flex items-baseline justify-between">
            <h2 className="text-xs font-semibold text-[#9E9A93]">Lighting & Rig Plan</h2>
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenSetupSheet();
              }}
              className="inline-flex min-h-[44px] items-center text-xs font-medium text-[#F5F3EF] hover:underline whitespace-nowrap"
            >
              Full Set Card
            </button>
          </div>
          <LightingDiagram lighting={activeShot.lighting} camera={activeShot.camera} compact />
          <p className="mt-2 text-xs leading-relaxed text-[#9E9A93]">
            {activeShot.lighting.keyLightLabel} · {activeShot.camera.heightLabel}
          </p>
        </section>

        {/* Companion Coaching & Capture Controls */}
        <section className="border-t border-[#262624] pt-5">
          <h2 className="text-xs font-semibold text-[#9E9A93]">Director Controls</h2>
          <div className="mt-3 space-y-2">
            <ToggleRow
              icon={prefs.voiceCoach ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              label="Voice Director"
              detail="Spoken pose & expression cues"
              active={prefs.voiceCoach}
              onToggle={() => onUpdatePrefs({ voiceCoach: !prefs.voiceCoach })}
            />
            <ToggleRow
              icon={<Radio className="h-4 w-4" />}
              label="Rear-Cam Audio Sonar"
              detail="Rising chime for blind rear shooting"
              active={prefs.audioSonar}
              onToggle={() => onUpdatePrefs({ audioSonar: !prefs.audioSonar })}
            />
            <ToggleRow
              icon={<Camera className="h-4 w-4" />}
              label="Hands-Free Auto-Shutter"
              detail="3-2-1 snap when pose & face lock"
              active={prefs.autoShutter}
              onToggle={() => onUpdatePrefs({ autoShutter: !prefs.autoShutter })}
            />
            <ToggleRow
              icon={<Hand className="h-4 w-4" />}
              label="Ready Gesture Gate"
              detail="Raise one hand overhead to start each shot"
              active={prefs.requireReadyGesture !== false}
              onToggle={() =>
                onUpdatePrefs({ requireReadyGesture: prefs.requireReadyGesture === false })
              }
            />
            <ToggleRow
              icon={<Layers className="h-4 w-4" />}
              label="Burst-on-Lock (3 Frames)"
              detail="Captures subtle micro-movement sequence"
              active={prefs.burstOnLock}
              onToggle={() => onUpdatePrefs({ burstOnLock: !prefs.burstOnLock })}
            />
            <ToggleRow
              icon={<Eye className="h-4 w-4" />}
              label="Target Reference Thumbnail"
              detail="Show corner pose preview in viewfinder"
              active={prefs.showReferencePip}
              onToggle={() => onUpdatePrefs({ showReferencePip: !prefs.showReferencePip })}
            />
            {pairingSession && (
              <>
                <ToggleRow
                  icon={<ShieldCheck className="h-4 w-4" />}
                  label="Keep a copy on this device"
                  detail="Off = Studio-Only (temporary memory, cleared on send)"
                  active={Boolean(prefs.keepLocalCopyWhenPaired)}
                  onToggle={() =>
                    onUpdatePrefs({
                      keepLocalCopyWhenPaired: !prefs.keepLocalCopyWhenPaired,
                    })
                  }
                />
                <ToggleRow
                  icon={<Camera className="h-4 w-4" />}
                  label="Review each shot right away"
                  detail="Preview & send right after each capture"
                  active={Boolean(prefs.reviewEachShotImmediately)}
                  onToggle={() =>
                    onUpdatePrefs({
                      reviewEachShotImmediately: !prefs.reviewEachShotImmediately,
                    })
                  }
                />
              </>
            )}
          </div>

          <div className="mt-4">
            <div className="flex items-center justify-between text-xs text-[#9E9A93]">
              <span>Ghost Skeleton Opacity</span>
              <span className="font-mono tabular-nums text-[#F5F3EF]">
                {Math.round(prefs.skeletonOpacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={prefs.skeletonOpacity}
              onChange={(e) => onUpdatePrefs({ skeletonOpacity: parseFloat(e.target.value) })}
              aria-label="Ghost skeleton opacity"
              className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#262624] accent-[#F5F3EF]"
            />
          </div>
        </section>

        {/* Diagnostics & Simulator Disclosure */}
        <section data-testid="rail-diagnostics" className="border-t border-[#262624] pt-4">
          <button
            type="button"
            aria-expanded={diagOpen}
            aria-controls="rail-diagnostics-panel"
            onClick={() => setDiagOpen((open) => !open)}
            className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-1 text-left text-xs font-semibold text-[#9E9A93] hover:text-[#F5F3EF]"
          >
            <span className="inline-flex items-center gap-1.5">
              <Sliders className="h-3.5 w-3.5" />
              <span>Diagnostics &amp; Simulator</span>
              {(simulator.enabled || debugHud) && (
                <span className="rounded border border-[#10B981]/50 bg-[#10B981]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#10B981]">
                  Active
                </span>
              )}
            </span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${diagOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {diagOpen && (
            <div id="rail-diagnostics-panel" className="mt-3 space-y-3">
              {typeof telemetry.inferenceFps === 'number' && telemetry.inferenceFps > 0 && (
                <p className="font-mono text-[10px] text-[#9E9A93] tabular-nums">
                  Tracker: {telemetry.inferenceFps} FPS
                  {telemetry.inferenceResolution
                    ? ` · ${telemetry.inferenceResolution.width}×${telemetry.inferenceResolution.height}`
                    : ''}
                </p>
              )}

              <p className="font-mono text-[11px] text-[#9E9A93]">
                Lens pipeline · {lensStatusLabel}
              </p>

              {onToggleDebugHud && (
                <ToggleRow
                  icon={<Activity className="h-4 w-4" />}
                  label="Live Debug HUD"
                  detail="Show live joint angles & lock telemetry"
                  active={debugHud}
                  onToggle={onToggleDebugHud}
                />
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9E9A93]">
                    <Sliders className="h-3.5 w-3.5" />
                    Studio Simulator
                  </span>
                  <button
                    type="button"
                    onClick={() => onUpdateSimulator({ enabled: !simulator.enabled })}
                    className={`min-h-[44px] rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      simulator.enabled
                        ? 'border-[#10B981]/60 bg-[#10B981]/15 text-[#10B981]'
                        : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93] hover:text-[#F5F3EF]'
                    }`}
                  >
                    {simulator.enabled ? 'Simulator Active' : 'Try Simulator'}
                  </button>
                </div>

                {simulator.enabled && (
                  <div className="space-y-3 rounded-xl border border-[#262624] bg-[#0E0E0D] p-3.5">
                    <div>
                      <div className="flex justify-between text-xs">
                        <span className="text-[#9E9A93]">Simulated Posture Match</span>
                        <span className="font-mono tabular-nums text-[#F5F3EF]">
                          {simulator.postureMatch}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={35}
                        max={98}
                        value={simulator.postureMatch}
                        onChange={(e) => onUpdateSimulator({ postureMatch: Number(e.target.value) })}
                        className="mt-1.5 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#262624] accent-[#10B981]"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-xs">
                        <span className="text-[#9E9A93]">Simulated Expression Match</span>
                        <span className="font-mono tabular-nums text-[#F5F3EF]">
                          {simulator.expressionMatch}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={35}
                        max={98}
                        value={simulator.expressionMatch}
                        onChange={(e) =>
                          onUpdateSimulator({ expressionMatch: Number(e.target.value) })
                        }
                        className="mt-1.5 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#262624] accent-[#10B981]"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => onUpdateSimulator({ postureMatch: 91, expressionMatch: 89 })}
                      className="inline-flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#262624] bg-[#141414] text-xs font-medium text-[#F5F3EF] hover:border-[#10B981]/60"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-[#10B981]" />
                      <span>Simulate Perfect Pose Lock</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenDiagnostics();
                }}
                className="inline-flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 text-xs font-medium text-[#F5F3EF] transition-colors hover:border-[#F5F3EF]/40"
              >
                <Activity className="h-4 w-4 text-[#10B981]" />
                <span>Device Check (T1–T7)</span>
              </button>
            </div>
          )}
        </section>

        {/* PWA Install */}
        <div className="pt-1">
          <PWAInstallButton />
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop / Tablet Persistent Companion Rail */}
      <aside className="hidden h-full w-[360px] shrink-0 border-l border-[#262624] lg:block">
        {railContent}
      </aside>

      {/* Mobile Slide-Over Companion Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm lg:hidden"
          onClick={onCloseMobile}
        >
          <div
            className="h-full w-full max-w-sm border-l border-[#262624] bg-[#141414]"
            onClick={(e) => e.stopPropagation()}
          >
            {railContent}
          </div>
        </div>
      )}
    </>
  );
};

interface ToggleRowProps {
  icon: React.ReactNode;
  label: string;
  detail: string;
  active: boolean;
  disabled?: boolean;
  onToggle: () => void;
}

export const ToggleRow: React.FC<ToggleRowProps> = ({
  icon,
  label,
  detail,
  active,
  disabled = false,
  onToggle,
}) => (
  <button
    type="button"
    role="switch"
    disabled={disabled}
    onClick={onToggle}
    aria-checked={active}
    aria-label={label}
    className={`flex w-full min-h-[48px] items-center justify-between gap-3 rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 py-2.5 text-left transition-colors ${
      disabled ? 'cursor-not-allowed opacity-60' : 'hover:border-[#3A3A37]'
    }`}
  >
    <div className="flex items-center gap-3 min-w-0">
      <span className={active ? 'text-[#F5F3EF]' : 'text-[#9E9A93]'}>{icon}</span>
      <div className="min-w-0">
        <p className="text-xs font-medium leading-snug text-[#F5F3EF]">{label}</p>
        <p className="text-[11px] leading-snug text-[#9E9A93]">{detail}</p>
      </div>
    </div>
    <span
      aria-hidden="true"
      className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold shrink-0 ${active ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]' : 'border-[#3A3A37] bg-[#1C1C1A] text-[#9E9A93]'}`}
    >
      {active ? 'ON' : 'OFF'}
    </span>
  </button>
);
