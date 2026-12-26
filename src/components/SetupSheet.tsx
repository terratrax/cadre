import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronRight,
  Compass,
  Focus,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sun,
  Unlink,
  Volume2,
  X,
} from 'lucide-react';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type {
  CameraPrefs,
  ExposureStatus,
  LensMode,
  QRShootManifest,
  ShotDirective,
  SubjectStyle,
} from '@/src/types/shoot';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import type { LensApplyResult } from '@/src/utils/capturePipeline';
import type { TiltManagerState, WakeLockState } from '@/src/utils/mobileCapabilities';
import { isExpressionGatedShot } from '@/src/utils/poseEngine';
import type {
  ConnectedStudio,
  StudioDirectoryEntry,
} from '@/src/utils/studioConnectionsStore';
import { resolveStudioName } from '@/src/utils/studioStorageMode';
import { sanitizeStudioTheme } from '@/src/utils/studioTheme';
import { LightingDiagram } from './LightingDiagram';

interface SetupSheetProps {
  isOpen: boolean;
  initialTab?: 'setup' | 'packs' | 'studios';
  manifest?: QRShootManifest;
  pairingSession?: Bc2PairingSession | null;
  studioName?: string;
  keepLocalCopyWhenPaired?: boolean;
  reviewEachShotImmediately?: boolean;
  nativeCameraActive?: boolean;
  fastBurst12Mp?: boolean;
  shot: ShotDirective;
  shotIndex: number;
  totalShots: number;
  deviceTiltDeg: number;
  exposureStatus: ExposureStatus;
  lensMode?: LensMode;
  lensApplyResult?: LensApplyResult;
  wakeLockState?: WakeLockState;
  tiltState?: TiltManagerState;
  onSelectManifest?: (manifest: QRShootManifest) => void;
  onUpdatePrefs?: (patch: Partial<CameraPrefs>) => void;
  onRequestTiltPermission?: () => void;
  onRequestWakeLock?: () => void;
  onReadInstructionsAloud?: () => void;
  onStartGuidedCapture?: () => void;
  onClose: () => void;
  customPosesManifest?: QRShootManifest | null;
  connectedStudios?: ConnectedStudio[];
  directoryEntries?: StudioDirectoryEntry[];
  directoryConfigured?: boolean;
  directoryLoading?: boolean;
  studiosSyncing?: boolean;
  syncingShootKey?: string | null;
  shootLoadError?: { shootKey: string; message: string } | null;
  onOpenPoseLikeThis?: () => void;
  onOpenConnectStudio?: () => void;
  onRefreshStudios?: () => void;
  onSelectStudioShoot?: (studio: ConnectedStudio, shootId: string) => Promise<boolean | void> | void;
  onDisconnectStudio?: (studioId: string) => void;
  onOpenRetouchForStudio?: (studio: ConnectedStudio) => void;
  retouchableFrameCount?: number;
  onStudiosTabOpened?: () => void;
}

export function resolveSetupCtaHandler(
  onStartGuidedCapture: (() => void) | undefined,
  onClose: () => void
): () => void {
  return onStartGuidedCapture ?? onClose;
}

const EXPOSURE_COPY: Record<ExposureStatus, { label: string; guidance: string; toneClass: string }> = {
  balanced: {
    label: 'Balanced Exposure',
    guidance: 'Face luminance and background contrast look clean for this shot.',
    toneClass: 'text-[#10B981]',
  },
  backlit: {
    label: 'Backlit Warning',
    guidance: 'Background is much brighter than your face. Turn 45° toward your window light.',
    toneClass: 'text-[#F59E0B]',
  },
  'low-light': {
    label: 'Low Light',
    guidance: 'Step closer to the window or raise a bright lamp on your key-light side.',
    toneClass: 'text-[#F59E0B]',
  },
  bright: {
    label: 'Strong Highlights',
    guidance: 'Step slightly away from direct glare or pull a sheer curtain across the window.',
    toneClass: 'text-[#F59E0B]',
  },
};

export const SetupSheet: React.FC<SetupSheetProps> = ({
  isOpen,
  initialTab,
  manifest,
  pairingSession = null,
  studioName,
  keepLocalCopyWhenPaired = false,
  reviewEachShotImmediately = false,
  nativeCameraActive = false,
  fastBurst12Mp = false,
  shot,
  shotIndex,
  totalShots,
  deviceTiltDeg,
  exposureStatus,
  lensMode = '1x',
  lensApplyResult,
  wakeLockState,
  tiltState,
  onSelectManifest,
  onUpdatePrefs,
  onRequestTiltPermission,
  onRequestWakeLock,
  onReadInstructionsAloud,
  onStartGuidedCapture,
  onClose,
  customPosesManifest = null,
  connectedStudios = [],
  directoryEntries = [],
  directoryConfigured = false,
  directoryLoading = false,
  studiosSyncing = false,
  syncingShootKey = null,
  shootLoadError = null,
  onOpenPoseLikeThis,
  onOpenConnectStudio,
  onRefreshStudios,
  onSelectStudioShoot,
  onDisconnectStudio,
  onOpenRetouchForStudio,
  retouchableFrameCount = 0,
  onStudiosTabOpened,
}) => {
  const resolvedInitialTab = initialTab ?? 'packs';
  const [activeTab, setActiveTab] = useState<'setup' | 'packs' | 'studios'>(resolvedInitialTab);
  const [subjectFilter, setSubjectFilter] = useState<SubjectStyle>('all');
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setActiveTab(resolvedInitialTab);
    }
  }
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current && resolvedInitialTab === 'studios') {
      onStudiosTabOpened?.();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, resolvedInitialTab, onStudiosTabOpened]);
  if (!isOpen) return null;

  const allBalancedOrderIds = [
    'executive-headshots',
    'mens-executive-headshots',
    'free-shoot-timer',
    'window-light-editorial',
    'mens-window-editorial',
    'modeling-comp-card',
    'mens-modeling-comp-card',
    'natural-lifestyle-portraits',
    'mens-lifestyle-dating',
  ];
  const byId = new Map(SAMPLE_SHOOT_PACKS.map((p) => [p.id, p]));
  const interleavedSamples: QRShootManifest[] = [
    ...allBalancedOrderIds
      .map((id) => byId.get(id))
      .filter((p): p is QRShootManifest => Boolean(p)),
    ...SAMPLE_SHOOT_PACKS.filter((p) => !allBalancedOrderIds.includes(p.id)),
  ];
  const filteredSamples = interleavedSamples.filter((pack) => {
    if (subjectFilter === 'all') return true;
    const style = pack.subjectStyle ?? 'all';
    return style === 'all' || style === subjectFilter;
  });
  const lookbookPacks: QRShootManifest[] = [
    ...(customPosesManifest ? [customPosesManifest] : []),
    ...filteredSamples,
  ];
  const activePackId = manifest?.id ?? SAMPLE_SHOOT_PACKS[0]?.id;

  const expression = EXPRESSION_PROFILES[shot.expressionId];
  const exprGated = isExpressionGatedShot(shot);
  const resolvedStudioName = studioName || resolveStudioName(pairingSession, manifest);
  const studiosDisclosureName = pairingSession
    ? resolvedStudioName
    : connectedStudios[0]?.studioName || resolvedStudioName;
  const collapsePartnerDirectory =
    connectedStudios.length > 0 && directoryEntries.length === 0 && !directoryLoading;
  const exposureInfo = EXPOSURE_COPY[exposureStatus];
  const tiltDelta = Math.abs(deviceTiltDeg - shot.camera.tiltDeg);
  const tiltAligned = tiltDelta <= 4;
  const tiltNeedsPrompt = tiltState?.permissionState === 'prompt';
  const tiltDenied = tiltState?.permissionState === 'denied';
  const lensStatusLabel =
    lensMode === '2x'
      ? lensApplyResult?.appliedMode === 'hardware-zoom'
        ? '2x optical'
        : '2x digital crop (center 50%)'
      : 'native-1x';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#262624] bg-[#141414] p-0 text-[#F5F3EF] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 ${
            activeTab === 'setup'
              ? 'pb-4 sm:pb-4'
              : 'pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-6'
          }`}
        >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[#32322F] sm:hidden" />

        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-normal text-[#F5F3EF]">
            Shoots &amp; Studios
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup sheet"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Unified Hub Switcher: Current Shot | Pose Packs | Studios */}
        <div
          role="tablist"
          aria-label="Shoots and Studios"
          className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-[#262624] bg-[#0E0E0D] p-1"
        >
          {(
            [
              { id: 'setup', label: 'Shot Setup' },
              { id: 'packs', label: 'Pose Packs' },
              {
                id: 'studios',
                label:
                  connectedStudios.length > 0
                    ? `Studios (${connectedStudios.length})`
                    : 'Studios',
              },
            ] as const
          ).map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(t.id);
                  if (t.id === 'studios') onStudiosTabOpened?.();
                }}
                className={`min-h-[36px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#F5F3EF] text-[#0A0A0A] font-semibold'
                    : 'text-[#9E9A93] hover:text-[#F5F3EF]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {activeTab === 'packs' && (
          <div className="space-y-3">
            {onOpenPoseLikeThis && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPoseLikeThis();
                }}
                className="flex min-h-[56px] w-full items-center gap-3 rounded-xl border border-[#262624] bg-[#0E0E0D] px-3.5 py-2.5 text-left transition-colors hover:border-[#F5F3EF]/40"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1C1C1B] text-[#F5F3EF]">
                  <Camera className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold leading-tight text-[#F5F3EF]">
                    Pose Like This
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#9E9A93]">
                    Any photo · on-device, never uploaded
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#9E9A93]" />
              </button>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9E9A93]">
                Built-in Packs
              </span>
              <div
                role="group"
                aria-label="Filter pose packs"
                data-testid="packs-subject-filter"
                className="inline-flex items-center gap-0.5 rounded-full border border-[#262624] bg-[#0E0E0D] p-0.5"
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'women', label: 'Women' },
                    { id: 'men', label: 'Men' },
                  ] as const
                ).map((opt) => {
                  const active = subjectFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSubjectFilter(opt.id)}
                      className={`min-h-[28px] rounded-full px-2.5 text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-[#F5F3EF] text-[#0A0A0A] font-semibold'
                          : 'text-[#9E9A93] hover:text-[#F5F3EF]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {lookbookPacks.map((pack) => {
                const isActive = pack.id === activePackId;
                const cover = pack.coverImage || pack.shots[0]?.referenceImage;
                return (
                  <button
                    key={pack.id}
                    type="button"
                    onClick={() => {
                      onSelectManifest?.(pack);
                      onClose();
                    }}
                    className={`group overflow-hidden rounded-xl border text-left transition-all ${
                      isActive
                        ? 'border-[#E03E2D] ring-1 ring-[#E03E2D]/50'
                        : 'border-[#262624] hover:border-[#F5F3EF]/40'
                    }`}
                  >
                    <div className="relative aspect-[4/5] w-full overflow-hidden bg-[#0A0A0A]">
                      {cover && (
                        <img
                          src={cover}
                          alt={pack.shootTitle}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-transparent" />
                      {pack.packTag && (
                        <span className="absolute left-1.5 top-1.5 rounded-full border border-white/15 bg-black/60 px-1.5 py-0.5 font-mono text-[8px] font-semibold uppercase tracking-wider text-[#F5F3EF] backdrop-blur-sm">
                          {pack.packTag}
                        </span>
                      )}
                      <div className="absolute inset-x-0 bottom-0 p-2">
                        <p className="line-clamp-2 font-display text-xs leading-tight text-[#F5F3EF]">
                          {pack.shootTitle}
                        </p>
                        <p className="mt-0.5 font-mono text-[9px] text-[#D6D2CB]">
                          {pack.shots.length}{' '}
                          {pack.shots.length === 1 ? 'shot' : 'shots'}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'studios' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-lg text-[#F5F3EF]">Connected Studios</h3>
                <p className="text-xs text-[#9E9A93]">
                  Guided shoots &amp; retouching partners synced over Cadre Protocol v2.
                </p>
              </div>
              {connectedStudios.length > 0 && onRefreshStudios && (
                <button
                  type="button"
                  onClick={onRefreshStudios}
                  disabled={studiosSyncing}
                  aria-label="Sync studios"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#9E9A93] transition-colors hover:bg-[#1C1C1B] hover:text-[#F5F3EF] disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${studiosSyncing ? 'animate-spin' : ''}`} />
                  <span className="sr-only">Sync</span>
                </button>
              )}
            </div>

            {connectedStudios.length === 0 ? (
              <div className="rounded-2xl border border-[#262624] bg-[#0E0E0D] p-5 text-center">
                <p className="text-sm font-medium text-[#F5F3EF]">No studios connected yet</p>
                <p className="mt-1 text-xs text-[#9E9A93]">
                  Scan a studio QR code or paste a link to sync guided shoots or send photos for retouching.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div
                  data-testid="studios-storage-disclosure"
                  className="rounded-2xl border border-[#10B981]/35 bg-[#0E0E0D] p-3.5"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#10B981]">
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>
                      {keepLocalCopyWhenPaired
                        ? `Local Copy · ${studiosDisclosureName}`
                        : `Studio-Only Mode · ${studiosDisclosureName}`}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[#D6D2CB]">
                    {keepLocalCopyWhenPaired
                      ? `Photos are also saved in Cadre's Contact Sheet on this phone, and are only sent to ${studiosDisclosureName} when you tap Send.`
                      : `Photos stay in temporary memory only, are never saved on this phone, and are only sent to ${studiosDisclosureName} when you tap Send. Sent photos are removed from phone memory right away.`}
                  </p>
                </div>
                {connectedStudios.map((studio) => {
                  const sTheme = sanitizeStudioTheme(studio.theme);
                  return (
                    <div
                      key={studio.id}
                      style={{
                        borderColor: `${sTheme.accentColor}55`,
                        backgroundColor: sTheme.surfaceColor,
                      }}
                      className="rounded-2xl border p-3.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {sTheme.logoUrl ? (
                            <img
                              src={sTheme.logoUrl}
                              alt={studio.studioName}
                              className="h-9 w-9 rounded-xl border border-white/10 object-cover"
                            />
                          ) : (
                            <div
                              style={{
                                backgroundColor: sTheme.accentColor,
                                color: sTheme.accentForeground,
                              }}
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-display text-sm font-semibold"
                            >
                              {studio.studioName.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[#F5F3EF]">
                              {studio.studioName}
                            </p>
                            {sTheme.tagline && (
                              <p className="truncate text-[11px] text-[#9E9A93]">
                                {sTheme.tagline}
                              </p>
                            )}
                          </div>
                        </div>
                        {onDisconnectStudio && (
                          <button
                            type="button"
                            onClick={() => onDisconnectStudio(studio.id)}
                            aria-label={`Disconnect ${studio.studioName}`}
                            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[#9E9A93] hover:bg-black/30 hover:text-[#E03E2D]"
                          >
                            <Unlink className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {studio.capabilities.includes('guided_shoot') && (
                          <span className="rounded-full border border-white/15 bg-black/30 px-2 py-0.5 font-mono text-[10px] text-[#F5F3EF]">
                            Guided Shoots
                          </span>
                        )}
                        {studio.capabilities.includes('retouching') && (
                          <span className="rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] text-[#10B981]">
                            Retouching
                          </span>
                        )}
                      </div>

                      {studio.shoots.length > 0 && (
                        <div className="mt-3 space-y-1.5 border-t border-white/10 pt-2.5">
                          {studio.shoots.map((s) => {
                            const shootKey = `${studio.id}:${s.shootId}`;
                            const isSyncingThis = syncingShootKey === shootKey;
                            const anyShootSyncing = Boolean(syncingShootKey);
                            const rowError =
                              shootLoadError?.shootKey === shootKey
                                ? shootLoadError.message
                                : null;
                            const isActiveShoot = Boolean(
                              pairingSession &&
                                pairingSession.shootId === s.shootId &&
                                pairingSession.endpoint.replace(/\/+$/, '') ===
                                  studio.endpoint.replace(/\/+$/, '')
                            );
                            const statusBadge = isSyncingThis
                              ? {
                                  label: 'Loading shoot…',
                                  cls: 'text-[#F5F3EF] border-white/30 bg-white/10',
                                }
                              : rowError
                                ? {
                                    label: 'Retry',
                                    cls: 'text-[#E03E2D] border-[#E03E2D]/50 bg-[#E03E2D]/10',
                                  }
                                : isActiveShoot
                                  ? {
                                      label: 'Loaded',
                                      cls: 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10',
                                    }
                                  : s.status === 'complete'
                                    ? { label: 'Complete', cls: 'text-[#9E9A93] border-[#32322F]' }
                                    : s.status === 'in_progress'
                                      ? { label: 'In Progress', cls: 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10' }
                                      : { label: 'Ready', cls: 'text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10' };
                            return (
                              <div key={s.shootId}>
                                <button
                                  type="button"
                                  disabled={anyShootSyncing}
                                  aria-disabled={anyShootSyncing || undefined}
                                  aria-busy={isSyncingThis || undefined}
                                  aria-current={isActiveShoot ? 'true' : undefined}
                                  onClick={() => {
                                    if (anyShootSyncing) return;
                                    void onSelectStudioShoot?.(studio, s.shootId);
                                  }}
                                  className={`flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl border bg-black/30 px-3 py-2 text-left text-xs disabled:opacity-55 ${
                                    isActiveShoot
                                      ? 'border-[var(--studio-accent,#E03E2D)]'
                                      : rowError
                                        ? 'border-[#E03E2D]/50'
                                        : 'border-white/10 hover:border-white/30'
                                  } ${isSyncingThis ? 'disabled:opacity-100' : ''}`}
                                >
                                  <span className="min-w-0 truncate font-medium text-[#F5F3EF]">
                                    {s.title}
                                  </span>
                                  <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] ${statusBadge.cls}`}>
                                    {isSyncingThis && (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    )}
                                    {!isSyncingThis && !rowError && !isActiveShoot && s.status === 'complete' && (
                                      <CheckCircle2 className="h-3 w-3" />
                                    )}
                                    {statusBadge.label}
                                  </span>
                                </button>
                                {rowError && !isSyncingThis && (
                                  <p
                                    role="alert"
                                    data-testid="studio-shoot-error"
                                    className="mt-1 px-1 text-[11px] leading-snug text-[#E03E2D]"
                                  >
                                    {rowError}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {studio.capabilities.includes('retouching') &&
                        onOpenRetouchForStudio &&
                        retouchableFrameCount > 0 &&
                        !pairingSession && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenRetouchForStudio(studio);
                          }}
                          style={{
                            backgroundColor: sTheme.accentColor,
                            color: sTheme.accentForeground,
                          }}
                          className="mt-3 min-h-[40px] w-full rounded-xl px-3 text-xs font-semibold hover:opacity-90"
                        >
                          Send Photos for Retouching
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {onOpenConnectStudio && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenConnectStudio();
                }}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#262624] bg-[#1C1C1B] px-4 text-xs font-semibold text-[#F5F3EF] hover:border-[#F5F3EF]/40"
              >
                <QrCode className="h-4 w-4 text-[#E03E2D]" />
                <span>Connect Studio via QR or Link</span>
              </button>
            )}

            {collapsePartnerDirectory ? (
              <details className="border-t border-[#262624] pt-4">
                <summary className="cursor-pointer select-none font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9E9A93] hover:text-[#F5F3EF]">
                  Partner Directory
                </summary>
                <p className="mt-1.5 text-xs text-[#9E9A93]">
                  {directoryConfigured
                    ? 'Partner directory is currently offline. Your connected studios remain available.'
                    : 'Scan any studio or retoucher QR code above to connect. Partner listings load automatically when a directory is configured.'}
                </p>
              </details>
            ) : (
              <div className="border-t border-[#262624] pt-4">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9E9A93]">
                  Partner Directory
                </p>
                {directoryLoading ? (
                  <p className="mt-2 text-xs text-[#9E9A93]">Loading partner directory...</p>
                ) : directoryEntries.length > 0 ? (
                  <div className="mt-2.5 space-y-2">
                    {directoryEntries.map((entry) => (
                      <a
                        key={entry.id}
                        href={entry.connectUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block rounded-xl border border-[#262624] bg-[#0E0E0D] p-3 hover:border-[#F5F3EF]/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[#F5F3EF]">{entry.name}</span>
                          {entry.region && (
                            <span className="font-mono text-[10px] text-[#9E9A93]">
                              {entry.region}
                            </span>
                          )}
                        </div>
                        {entry.tagline && (
                          <p className="mt-0.5 text-xs text-[#9E9A93]">{entry.tagline}</p>
                        )}
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1.5 text-xs text-[#9E9A93]">
                    {directoryConfigured
                      ? 'Partner directory is currently offline. Your connected studios remain available.'
                      : 'Scan any studio or retoucher QR code above to connect. Partner listings load automatically when a directory is configured.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'setup' && (
        <>
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate font-mono text-xs text-[#9E9A93] tabular-nums">
              Shot {String(shotIndex + 1).padStart(2, '0')} of {String(totalShots).padStart(2, '0')} · {shot.category} · {shot.camera.aspectRatio}
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('packs')}
              className="shrink-0 text-xs font-medium text-[#D6D2CB] hover:text-[#F5F3EF] whitespace-nowrap"
            >
              Change pack ›
            </button>
          </div>
          <h3 className="mt-1 font-display text-2xl font-normal text-[#F5F3EF]">
            {shot.title}
          </h3>
        </div>

        {/* Storage & Privacy Disclosure */}
        {pairingSession ? (
          <div
            data-testid="setup-storage-disclosure"
            className="mt-4 rounded-2xl border border-[#10B981]/35 bg-[#0E0E0D] p-3.5"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#10B981]">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                {keepLocalCopyWhenPaired
                  ? `Local Copy · ${resolvedStudioName}`
                  : `Studio-Only Mode · ${resolvedStudioName}`}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[#D6D2CB]">
              {keepLocalCopyWhenPaired
                ? `Photos are also saved in Cadre's Contact Sheet on this phone, and are only sent to ${resolvedStudioName} when you tap Send.`
                : `Photos stay in temporary memory only, are never saved on this phone, and are only sent to ${resolvedStudioName} when you tap Send.`}
            </p>
            {onUpdatePrefs && (
              <div className="mt-3 space-y-2 border-t border-[#262624] pt-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(keepLocalCopyWhenPaired)}
                  onClick={() =>
                    onUpdatePrefs({ keepLocalCopyWhenPaired: !keepLocalCopyWhenPaired })
                  }
                  className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-[#262624] bg-[#141414] px-3 py-2 text-left text-xs hover:border-[#F5F3EF]/30"
                >
                  <span className="min-w-0">
                    <span className="block font-medium text-[#F5F3EF]">
                      Keep a copy on this device
                    </span>
                    <span className="block text-[11px] text-[#9E9A93]">
                      Off = Studio-Only (temporary memory, cleared on send)
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      keepLocalCopyWhenPaired
                        ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]'
                        : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93]'
                    }`}
                  >
                    {keepLocalCopyWhenPaired ? 'ON' : 'OFF'}
                  </span>
                </button>
                <details className="pt-0.5 text-xs text-[#9E9A93]">
                  <summary className="cursor-pointer select-none py-1 font-medium text-[#D6D2CB] hover:text-[#F5F3EF]">
                    More options
                  </summary>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(reviewEachShotImmediately)}
                    onClick={() =>
                      onUpdatePrefs({ reviewEachShotImmediately: !reviewEachShotImmediately })
                    }
                    className="mt-2 flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-[#262624] bg-[#141414] px-3 py-2 text-left text-xs hover:border-[#F5F3EF]/30"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium text-[#F5F3EF]">
                        Review each shot right away
                      </span>
                      <span className="block text-[11px] text-[#9E9A93]">
                        Pause after each photo to preview &amp; send immediately
                      </span>
                    </span>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                        reviewEachShotImmediately
                          ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]'
                          : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93]'
                      }`}
                    >
                      {reviewEachShotImmediately ? 'ON' : 'OFF'}
                    </span>
                  </button>
                </details>
              </div>
            )}
          </div>
        ) : (
          <div
            data-testid="setup-storage-disclosure"
            className="mt-4 flex items-center gap-2 rounded-xl border border-[#262624] bg-[#0E0E0D] px-3.5 py-2.5 text-xs text-[#9E9A93]"
          >
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#10B981]" />
            <span>
              <span className="font-medium text-[#F5F3EF]">Device-Only</span> — Saved only in
              Cadre on this phone (never uploaded).
            </span>
          </div>
        )}

        {/* Large Hero Target Pose Preview */}
        {shot.referenceImage ? (
          <div className="mt-5 overflow-hidden rounded-2xl border border-[#262624] bg-[#0A0A0A]">
            <img
              src={shot.referenceImage}
              alt={shot.title}
              referrerPolicy="no-referrer"
              className="mx-auto max-h-[24dvh] w-full object-contain sm:max-h-[38dvh]"
            />
          </div>
        ) : null}

        {/* Numbered Step-by-Step Guide (Designed for Eyes-Free Rear Camera Use) */}
        <ol className="mt-5 space-y-2.5">
          <li className="rounded-xl border border-[#262624] bg-[#0E0E0D] px-4 py-3 text-sm text-[#F5F3EF]">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#9E9A93]">
              Step 1 · Place Phone &amp; Light
            </span>
            <p className="mt-1 leading-relaxed">
              Set phone at <span className="font-medium">{shot.camera.heightLabel}</span>,{' '}
              <span className="font-mono">{shot.camera.distanceMeters}m</span> back, facing{' '}
              <span className="font-medium">{shot.lighting.keyLightLabel}</span>.
            </p>
            {shot.startingPosition && (
              <p className="mt-1.5 text-xs leading-relaxed text-[#D6D2CB]">
                <span className="font-medium text-[#10B981]">Where to stand:</span>{' '}
                {shot.startingPosition}
              </p>
            )}
          </li>
          <li className="rounded-xl border border-[#262624] bg-[#0E0E0D] px-4 py-3 text-sm text-[#F5F3EF]">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#9E9A93]">
              Step 2 · Get Into Pose
            </span>
            <p className="mt-1 leading-relaxed">{shot.poseBrief}</p>
          </li>
          <li className="rounded-xl border border-[#262624] bg-[#0E0E0D] px-4 py-3 text-sm text-[#F5F3EF]">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#9E9A93]">
              Step 3 · Expression
            </span>
            <p className="mt-1 leading-relaxed">
              {exprGated ? (
                <>
                  <span className="font-medium">{expression.name}:</span> {expression.moodNote}{' '}
                  <span className="text-[#9E9A93]">{expression.breathingTip}</span>
                </>
              ) : (
                'Faceless pose — keep your head turned away from the camera.'
              )}
            </p>
          </li>
          <li className="rounded-xl border border-[#262624] bg-[#0E0E0D] px-4 py-3 text-sm text-[#F5F3EF]">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#9E9A93]">
              Step 4 · Listen Hands-Free
            </span>
            <p className="mt-1 text-xs leading-relaxed text-[#9E9A93]">
              No need to see the screen: voice cues + rising sonar chimes guide you into position,
              then count down <span className="text-[#F5F3EF]">3-2-1</span> aloud before snapping.
            </p>
          </li>
        </ol>

        {/* Top-Down Studio Lighting Floorplan */}
        <div className="mt-6 border-t border-[#262624] pt-5">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F5F3EF]">Lighting & Phone Rig</h3>
            <span className="font-mono text-xs text-[#9E9A93] tabular-nums">
              {shot.lighting.kelvinTarget}K · {shot.camera.focalEquivalentMm}mm · {shot.camera.exposureBiasEv}
            </span>
          </div>

          <LightingDiagram lighting={shot.lighting} camera={shot.camera} />

          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-[#9E9A93]">Key Light</dt>
              <dd className="mt-0.5 text-[#F5F3EF]">{shot.lighting.keyLightLabel}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#9E9A93]">Phone Height</dt>
              <dd className="mt-0.5 text-[#F5F3EF]">{shot.camera.heightLabel}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-xs text-[#9E9A93]">Fill & Bounce Tip</dt>
              <dd className="mt-0.5 text-[#F5F3EF]">{shot.lighting.fillTip}</dd>
            </div>
          </dl>
        </div>

        {/* Lens Mode & Wake Lock Ergonomics */}
        <div className="mt-6 grid grid-cols-1 gap-3 border-t border-[#262624] pt-5 sm:grid-cols-2">
          {onUpdatePrefs && (
            <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs text-[#9E9A93]">
                <span className="inline-flex items-center gap-1.5">
                  <Focus className="h-3.5 w-3.5" />
                  Capture Lens
                </span>
                <span className="font-mono text-[11px] text-[#9E9A93]">
                  {lensStatusLabel}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                {(['1x', '2x'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdatePrefs({ lensMode: mode })}
                    aria-pressed={lensMode === mode}
                    className={`min-h-[44px] rounded-lg border font-mono text-xs transition-colors ${
                      lensMode === mode
                        ? 'border-[#F5F3EF] bg-[#F5F3EF] font-semibold text-[#0A0A0A]'
                        : 'border-[#262624] bg-[#141414] text-[#9E9A93] hover:text-[#F5F3EF]'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
              {nativeCameraActive && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(fastBurst12Mp)}
                  onClick={() => onUpdatePrefs({ fastBurst12Mp: !fastBurst12Mp })}
                  className="mt-2.5 flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-[#262624] bg-[#141414] px-3 py-2 text-left text-xs hover:border-[#F5F3EF]/30"
                >
                  <span className="min-w-0">
                    <span className="block font-medium text-[#F5F3EF]">12MP Fast-Burst</span>
                    <span className="block text-[11px] text-[#9E9A93]">
                      Off = Max sensor quality (AI retouching)
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      fastBurst12Mp
                        ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]'
                        : 'border-[#262624] bg-[#0E0E0D] text-[#9E9A93]'
                    }`}
                  >
                    {fastBurst12Mp ? 'ON' : 'OFF'}
                  </span>
                </button>
              )}
            </div>
          )}

          {wakeLockState && (
            <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3.5">
              <div className="flex items-center justify-between text-xs text-[#9E9A93]">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5" />
                  Screen Wake Lock
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    wakeLockState.status === 'active'
                      ? 'text-[#10B981]'
                      : wakeLockState.status === 'error'
                        ? 'text-[#E03E2D]'
                        : 'text-[#9E9A93]'
                  }`}
                >
                  {wakeLockState.status.toUpperCase()}
                </span>
              </div>
              <p className="mt-2 text-xs text-[#9E9A93]">
                {wakeLockState.status === 'active'
                  ? `Screen stays awake across room (reacquires: ${wakeLockState.reacquireCount}).`
                  : wakeLockState.status === 'unsupported'
                    ? 'Wake Lock API unavailable in this browser.'
                    : 'Tap below or press shutter to hold screen awake.'}
              </p>
              {onRequestWakeLock && wakeLockState.supported && wakeLockState.status !== 'active' && (
                <button
                  type="button"
                  onClick={onRequestWakeLock}
                  className="mt-2 min-h-[44px] w-full rounded-lg border border-[#262624] bg-[#141414] text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                >
                  Keep Screen Awake
                </button>
              )}
            </div>
          )}
        </div>

        {/* Live Rig Telemetry: Spirit Level & Ambient Exposure */}
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3.5">
            <div className="flex items-center justify-between text-xs text-[#9E9A93]">
              <span className="inline-flex items-center gap-1.5">
                <Compass className="h-3.5 w-3.5" />
                Phone Tilt Level
              </span>
              <span className={`font-mono tabular-nums ${tiltAligned ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                {deviceTiltDeg > 0 ? `+${deviceTiltDeg}°` : `${deviceTiltDeg}°`} / target {shot.camera.tiltDeg > 0 ? `+${shot.camera.tiltDeg}°` : `${shot.camera.tiltDeg}°`}
              </span>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#262624]">
              <div
                className={`h-full transition-transform duration-150 ${tiltAligned ? 'bg-[#10B981]' : 'bg-[#F59E0B]'}`}
                style={{
                  width: '28%',
                  transform: `translateX(${Math.max(0, Math.min(257, ((deviceTiltDeg + 30) / 60) * 257))}%)`,
                }}
              />
            </div>
            {tiltNeedsPrompt && onRequestTiltPermission && (
              <button
                type="button"
                onClick={onRequestTiltPermission}
                className="mt-3 min-h-[44px] w-full rounded-lg border border-[#F5F3EF]/40 bg-[#141414] text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]"
              >
                Enable Motion Level
              </button>
            )}
            {tiltDenied && (
              <p className="mt-2 text-[11px] text-[#F59E0B]">
                Motion access denied in Safari settings.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-3.5">
            <div className="flex items-center justify-between text-xs text-[#9E9A93]">
              <span className="inline-flex items-center gap-1.5">
                <Sun className="h-3.5 w-3.5" />
                Ambient Meter
              </span>
              <span className={`font-medium ${exposureInfo.toneClass}`}>{exposureInfo.label}</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#9E9A93]">{exposureInfo.guidance}</p>
          </div>
        </div>
        </>
        )}
        </div>

        {activeTab === 'setup' && (
          <div className="flex shrink-0 flex-col items-center gap-1 border-t border-[#262624] bg-[#141414] px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <button
              type="button"
              data-testid="setup-start-cta"
              onClick={resolveSetupCtaHandler(onStartGuidedCapture, onClose)}
              className="min-h-[48px] w-full rounded-xl bg-[#E03E2D] px-4 text-sm font-semibold text-[#F5F3EF] transition-opacity hover:opacity-90"
            >
              Start Guided Capture
            </button>
            {onReadInstructionsAloud && (
              <button
                type="button"
                onClick={onReadInstructionsAloud}
                className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium text-[#9E9A93] transition-colors hover:text-[#F5F3EF]"
              >
                <Volume2 className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Read Instructions Aloud</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
