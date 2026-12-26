import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  MoreHorizontal,
  RotateCcw,
  Send,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type { CapturedFrame, ShotDirective } from '@/src/types/shoot';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import type { ConnectedStudio } from '@/src/utils/studioConnectionsStore';
import { isExpressionGatedShot } from '@/src/utils/poseEngine';
import {
  acknowledgeCloudSyncWarning,
  hasAcknowledgedCloudSyncWarning,
  resolveStudioName,
} from '@/src/utils/studioStorageMode';
import { CloudSyncWarningDialog, triggerFrameDownload } from './CloudSyncWarningDialog';

export const DELETE_CONFIRM_TIMEOUT_MS = 8_000;

export function resolveContactSheetFrameFaceless(
  frame: CapturedFrame,
  shots?: ShotDirective[],
  isFrameFaceless?: (frame: CapturedFrame) => boolean
): boolean {
  if (isFrameFaceless) return isFrameFaceless(frame);
  const matched = shots?.find((s) => s.id === frame.shotId);
  if (matched) return !isExpressionGatedShot(matched);
  return frame.expressionName.trim().toLowerCase() === 'faceless';
}

export function resolveContactSheetDeleteAction(
  confirmDeleteId: string | null,
  frameId: string
): { action: 'arm' | 'confirm'; nextConfirmDeleteId: string | null } {
  if (confirmDeleteId === frameId) {
    return { action: 'confirm', nextConfirmDeleteId: null };
  }
  return { action: 'arm', nextConfirmDeleteId: frameId };
}

interface ContactSheetModalProps {
  isOpen: boolean;
  frames: CapturedFrame[];
  shots?: ShotDirective[];
  isFrameFaceless?: (frame: CapturedFrame) => boolean;
  shootScopeLabel?: string;
  totalAllShootsCount?: number;
  showingAllShoots?: boolean;
  onToggleShowAllShoots?: () => void;
  canRetakeFrame?: (frame: CapturedFrame) => boolean;
  pairingSession?: Bc2PairingSession | null;
  studioName?: string;
  studioShootTitle?: string;
  studioOnlyMode?: boolean;
  unsentRamCount?: number;
  sendingFrameId?: string | null;
  isUploading?: boolean;
  isSubmitting?: boolean;
  syncProgress?: string | null;
  syncError?: string | null;
  onSendFrame?: (frameId: string) => void;
  onUploadPending?: () => void;
  onSubmitShoot?: () => void;
  onUnpair?: () => void;
  onSavePhoto?: (frame: CapturedFrame) => void;
  onRetakeShot: (shotIndex: number, frame?: CapturedFrame) => void;
  onDeleteFrame: (frameId: string) => void;
  onClearAllFrames: () => void;
  onClose: () => void;
  initialConfirmDeleteId?: string | null;
  initialMoreMenuOpen?: boolean;
  retouchStudios?: ConnectedStudio[];
  onSubmitRetouch?: (params: {
    studio: ConnectedStudio;
    frameIds: string[];
    retouchNote: string;
  }) => Promise<{ submissionId: string; uploadedCount: number; portalUrl?: string }>;
  onOpenConnectStudio?: () => void;
}

const UPLOAD_BADGE: Record<
  NonNullable<CapturedFrame['uploadStatus']>,
  { label: string; className: string }
> = {
  pending: { label: 'Ready', className: 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]' },
  uploading: { label: 'Sending', className: 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]' },
  uploaded: { label: 'Sent', className: 'border-[#10B981]/60 bg-[#10B981]/20 text-[#10B981]' },
  failed: { label: 'Retry', className: 'border-[#E03E2D]/50 bg-[#E03E2D]/15 text-[#E03E2D]' },
};

export const ContactSheetModal: React.FC<ContactSheetModalProps> = ({
  isOpen,
  frames,
  shots,
  isFrameFaceless,
  shootScopeLabel,
  totalAllShootsCount,
  showingAllShoots = false,
  onToggleShowAllShoots,
  canRetakeFrame,
  pairingSession = null,
  studioName,
  studioShootTitle,
  studioOnlyMode = false,
  unsentRamCount = 0,
  sendingFrameId = null,
  isUploading = false,
  isSubmitting = false,
  syncProgress = null,
  syncError = null,
  onSendFrame,
  onUploadPending,
  onSubmitShoot,
  onUnpair,
  onSavePhoto,
  onRetakeShot,
  onDeleteFrame,
  onClearAllFrames,
  onClose,
  initialConfirmDeleteId = null,
  initialMoreMenuOpen = false,
  retouchStudios = [],
  onSubmitRetouch,
  onOpenConnectStudio,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareRef, setCompareRef] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(initialMoreMenuOpen);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [pendingLocalSaveFrame, setPendingLocalSaveFrame] = useState<CapturedFrame | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(initialConfirmDeleteId);
  const [retouchOpen, setRetouchOpen] = useState(false);
  const [retouchSelectedIds, setRetouchSelectedIds] = useState<string[]>([]);
  const [retouchStudioId, setRetouchStudioId] = useState<string>('');
  const [retouchNote, setRetouchNote] = useState('');
  const [retouchBusy, setRetouchBusy] = useState(false);
  const [retouchError, setRetouchError] = useState<string | null>(null);
  const [retouchReceipt, setRetouchReceipt] = useState<{
    studioName: string;
    uploadedCount: number;
    portalUrl?: string;
  } | null>(null);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);

  const activeFrame = frames.find((f) => f.id === selectedId) || frames[0] || null;
  const activeFrameId = activeFrame?.id ?? null;

  useEffect(() => {
    if (isOpen) {
      titleRef.current?.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
        setConfirmWipe(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!confirmDeleteId || !activeFrameId || activeFrameId !== confirmDeleteId) return;
    const timer = setTimeout(() => {
      setConfirmDeleteId(null);
    }, DELETE_CONFIRM_TIMEOUT_MS);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeFrameId, confirmDeleteId]);

  if (!isOpen) return null;

  const isActiveFrameFaceless = activeFrame
    ? resolveContactSheetFrameFaceless(activeFrame, shots, isFrameFaceless)
    : false;
  const isActiveFrameFreeShoot = Boolean(
    activeFrame &&
      (activeFrame.freeShoot ??
        shots?.find((s) => s.id === activeFrame.shotId)?.freeShoot ??
        shots?.[activeFrame.shotIndex]?.freeShoot)
  );
  const hasUnpurgedFrames = frames.some((f) => !f.imagePurged);
  const canShowRetouchInMenu = Boolean(
    !pairingSession && retouchStudios.length === 0 && onSubmitRetouch && hasUnpurgedFrames
  );
  const canShowRetouchPrimary = Boolean(
    !pairingSession && retouchStudios.length > 0 && onSubmitRetouch && hasUnpurgedFrames
  );
  const showClearAllInMenu = frames.length > 0 && hasUnpurgedFrames;
  const showMoreMenuButton = canShowRetouchInMenu || showClearAllInMenu;
  const hideSavePhoto = Boolean(studioOnlyMode && pairingSession);
  const isConfirmingDelete = Boolean(activeFrame && confirmDeleteId === activeFrame.id);
  const uploadBadge = activeFrame?.uploadStatus
    ? UPLOAD_BADGE[activeFrame.uploadStatus]
    : UPLOAD_BADGE.pending;
  const inMemoryCount = frames.filter((f) => !f.imagePurged).length;
  const sentPurgedCount = frames.length - inMemoryCount;
  const pendingOrFailedCount = frames.filter(
    (f) => !f.uploadStatus || f.uploadStatus === 'pending' || f.uploadStatus === 'failed'
  ).length;
  const failedCount = frames.filter((f) => f.uploadStatus === 'failed').length;
  const uploadedCount = frames.filter((f) => f.uploadStatus === 'uploaded').length;
  const busy = isUploading || isSubmitting;
  const resolvedStudioName = studioName || resolveStudioName(pairingSession, null);
  const resolvedShootTitle = studioShootTitle?.trim() || '';
  const isSendingActiveFrame = Boolean(
    activeFrame && (sendingFrameId === activeFrame.id || activeFrame.uploadStatus === 'uploading')
  );
  const formatFrameLabel = (frame: CapturedFrame) =>
    `Shot ${frame.shotIndex + 1}: ${frame.shotTitle}${
      typeof frame.takeIndex === 'number' ? `, Take ${frame.takeIndex}` : ''
    }`;

  const handleRetouchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!onSubmitRetouch || retouchBusy || retouchSelectedIds.length === 0 || !retouchStudioId) {
      return;
    }
    const studio = retouchStudios.find((s) => s.id === retouchStudioId);
    if (!studio) return;
    setRetouchBusy(true);
    setRetouchError(null);
    void onSubmitRetouch({
      studio,
      frameIds: retouchSelectedIds,
      retouchNote,
    })
      .then((res) => {
        setRetouchReceipt({
          studioName: studio.studioName,
          uploadedCount: res.uploadedCount,
          portalUrl: res.portalUrl,
        });
      })
      .catch((err) => {
        setRetouchError(err instanceof Error ? err.message : 'Unable to send photos.');
      })
      .finally(() => setRetouchBusy(false));
  };

  const handleDownload = (frame: CapturedFrame) => {
    if (onSavePhoto) {
      onSavePhoto(frame);
      return;
    }
    if (!hasAcknowledgedCloudSyncWarning()) {
      setPendingLocalSaveFrame(frame);
      return;
    }
    triggerFrameDownload(frame);
  };

  const storageSubtitle = !pairingSession
    ? 'saved only on this device'
    : studioOnlyMode
      ? 'Studio-Only (temporary memory, not saved on phone)'
      : `saved in Cadre · connected to ${resolvedStudioName}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="contact-sheet-title"
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#262624] bg-[#141414] text-[#F5F3EF]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262624] px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2
              ref={titleRef}
              id="contact-sheet-title"
              tabIndex={-1}
              className="font-display text-xl font-normal outline-none"
            >
              Your Photos
            </h2>
            {pairingSession && studioOnlyMode ? (
              <>
                <p className="mt-0.5 font-mono text-xs text-[#9E9A93] tabular-nums">
                  {inMemoryCount} {inMemoryCount === 1 ? 'photo' : 'photos'} in phone memory ·{' '}
                  {sentPurgedCount} sent
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-[#9E9A93]">
                  Studio-Only (temporary memory, not saved on phone)
                </p>
              </>
            ) : (
              <p className="mt-0.5 font-mono text-xs text-[#9E9A93] tabular-nums">
                {frames.length} {frames.length === 1 ? 'photo' : 'photos'} · {storageSubtitle}
                {shootScopeLabel && !showingAllShoots ? ` · ${shootScopeLabel}` : ''}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onToggleShowAllShoots &&
              typeof totalAllShootsCount === 'number' &&
              (showingAllShoots || totalAllShootsCount > frames.length) && (
                <button
                  type="button"
                  onClick={onToggleShowAllShoots}
                  className="min-h-[44px] rounded-lg border border-[#262624] bg-[#0E0E0D] px-3 text-xs text-[#9E9A93] hover:border-[#F5F3EF]/40 hover:text-[#F5F3EF]"
                >
                  {showingAllShoots
                    ? 'Active Shoot Only'
                    : `All Shoots (${totalAllShootsCount})`}
                </button>
              )}
            {showMoreMenuButton && (
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  aria-label="More photo actions"
                  aria-expanded={moreMenuOpen}
                  onClick={() => {
                    setMoreMenuOpen((v) => !v);
                    setConfirmWipe(false);
                  }}
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
                >
                  <MoreHorizontal className="h-5 w-5" />
                </button>
                {moreMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full z-30 mt-1.5 min-w-[220px] rounded-xl border border-[#262624] bg-[#141414] p-1.5 shadow-2xl"
                  >
                    {canShowRetouchInMenu && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          const avail = frames.filter((f) => !f.imagePurged).map((f) => f.id);
                          setRetouchSelectedIds(
                            activeFrame && !activeFrame.imagePurged
                              ? [activeFrame.id]
                              : avail.slice(0, 1)
                          );
                          setRetouchStudioId(retouchStudios[0]?.id ?? '');
                          setRetouchError(null);
                          setRetouchReceipt(null);
                          setRetouchOpen(true);
                        }}
                        className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-xs font-medium text-[#F5F3EF] hover:bg-[#1C1C1B]"
                      >
                        <Sparkles className="h-4 w-4 text-[#10B981]" />
                        <span>Send to Retoucher</span>
                      </button>
                    )}
                    {showClearAllInMenu && (
                      confirmWipe ? (
                        <div className="space-y-1.5 p-1.5">
                          <p className="text-[11px] text-[#9E9A93]">
                            Remove {frames.length} {frames.length === 1 ? 'photo' : 'photos'}?
                          </p>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                onClearAllFrames();
                                setConfirmWipe(false);
                                setMoreMenuOpen(false);
                                setSelectedId(null);
                              }}
                              className="min-h-[36px] flex-1 rounded-lg bg-[#E03E2D] px-2.5 text-xs font-semibold text-[#F5F3EF]"
                            >
                              Confirm ({frames.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmWipe(false)}
                              className="min-h-[36px] rounded-lg border border-[#262624] px-2.5 text-xs text-[#9E9A93] hover:text-[#F5F3EF]"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => setConfirmWipe(true)}
                          className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-xs font-medium text-[#E03E2D] hover:bg-[#E03E2D]/10"
                        >
                          <Trash2 className="h-4 w-4" />
                          <span>Clear all photos…</span>
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close contact sheet"
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        {pairingSession && (
          <div className="border-b border-[#262624] bg-[#0E0E0D] px-5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono text-xs text-[#F5F3EF] tabular-nums">
                  {resolvedStudioName}
                  {resolvedShootTitle ? ` · ${resolvedShootTitle}` : ''} · {uploadedCount}/
                  {frames.length} sent
                </p>
                <p className="mt-0.5 text-[11px] text-[#9E9A93]">
                  Don&apos;t stress duplicates — {resolvedStudioName} will sort through your takes
                  and pick the best frames.
                  {studioOnlyMode ? ' Sent photos are removed from phone memory right away.' : ''}
                </p>
                {syncProgress ? (
                  <p className="mt-0.5 text-[11px] text-[#10B981]">{syncProgress}</p>
                ) : syncError ? (
                  <p className="mt-0.5 text-[11px] text-[#E03E2D]">{syncError}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(pendingOrFailedCount >= 2 || failedCount > 0) && onUploadPending && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onUploadPending}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#E03E2D] px-3.5 text-xs font-semibold text-[#F5F3EF] hover:opacity-90 disabled:opacity-50"
                  >
                    <CloudUpload className="h-3.5 w-3.5" />
                    <span>
                      {isUploading
                        ? 'Sending...'
                        : failedCount > 0
                          ? `Retry Failed (${failedCount})`
                          : `Send All to ${resolvedStudioName} (${pendingOrFailedCount})`}
                    </span>
                  </button>
                )}
                {frames.length > 0 && onSubmitShoot && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onSubmitShoot}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#10B981]/50 bg-[#10B981]/15 px-3.5 text-xs font-semibold text-[#10B981] hover:bg-[#10B981]/25 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{isSubmitting ? 'Submitting...' : 'Finish & Submit Shoot'}</span>
                  </button>
                )}
                {onUnpair && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (unsentRamCount > 0) {
                        setConfirmDisconnect(true);
                        return;
                      }
                      onUnpair();
                    }}
                    aria-label={`Disconnect ${resolvedStudioName} shoot`}
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#262624] px-3 text-xs text-[#9E9A93] hover:text-[#F5F3EF] disabled:opacity-50"
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    <span>Disconnect</span>
                  </button>
                )}
              </div>
            </div>

            {confirmDisconnect && onUnpair && (
              <div
                role="alertdialog"
                aria-label="Confirm disconnect with unsent photos"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2.5 text-xs text-[#F5F3EF]"
              >
                <span>
                  {unsentRamCount}{' '}
                  {unsentRamCount === 1 ? 'unsent photo is' : 'unsent photos are'} only in temporary
                  memory and will be lost if you disconnect.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(false)}
                    className="min-h-[36px] rounded-lg border border-[#262624] bg-[#141414] px-3 text-xs font-medium text-[#F5F3EF]"
                  >
                    Review Unsent
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDisconnect(false);
                      onUnpair();
                    }}
                    className="min-h-[36px] rounded-lg bg-[#E03E2D] px-3 text-xs font-semibold text-[#F5F3EF]"
                  >
                    Discard &amp; Disconnect
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {frames.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
            <p className="font-display text-xl text-[#F5F3EF]">No frames captured yet</p>
            <p className="mt-2 max-w-sm text-sm text-[#9E9A93]">
              {shots && shots.length > 0 && !shots.some(isExpressionGatedShot)
                ? 'Step into the viewfinder until your pose locks, or tap the shutter button to record your first frame.'
                : 'Step into the viewfinder until your pose and expression lock, or tap the shutter button to record your first frame.'}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 min-h-[44px] rounded-xl bg-[#E03E2D] px-5 text-sm font-semibold text-[#F5F3EF]"
            >
              Back to Camera
            </button>
          </div>
        ) : (
          <div className="grid flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[1fr_280px]">
            {/* Selected Frame Stage */}
            {activeFrame && (
              <div className="flex flex-col justify-between bg-[#0A0A0A] p-3 sm:p-3.5">
                <div className="pb-2 text-xs text-[#9E9A93]" aria-live="polite">
                  <p className="truncate font-mono tabular-nums">
                    Shot {activeFrame.shotIndex + 1} · {activeFrame.shotTitle}
                    {activeFrame.burstTotal
                      ? ` · Burst ${activeFrame.burstIndex}/${activeFrame.burstTotal}`
                      : ''}
                    {' · '}
                    {activeFrame.aspectRatio}
                    {activeFrame.lensMode ? ` · ${activeFrame.lensMode}` : ''}
                  </p>
                </div>

                {activeFrame.imagePurged ? (
                  <div className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center rounded-xl border border-[#10B981]/35 bg-[#0E0E0D] px-6 py-12 text-center">
                    <CheckCircle2 className="h-10 w-10 text-[#10B981]" />
                    <h3 className="mt-3 font-display text-xl text-[#F5F3EF]">
                      Sent to {resolvedStudioName} ✓
                    </h3>
                    <p className="mt-1 font-mono text-xs text-[#9E9A93] tabular-nums">
                      {activeFrame.shotTitle}
                      {typeof activeFrame.takeIndex === 'number'
                        ? ` · Take ${activeFrame.takeIndex}`
                        : ''}
                      {activeFrame.sentAt
                        ? ` · ${new Date(activeFrame.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </p>
                    <p className="mt-2 max-w-xs text-xs leading-relaxed text-[#9E9A93]">
                      Removed from phone memory — safely delivered to {resolvedStudioName}.
                    </p>
                    <button
                      type="button"
                      disabled={canRetakeFrame ? !canRetakeFrame(activeFrame) : false}
                      onClick={() => {
                        onRetakeShot(activeFrame.shotIndex, activeFrame);
                        onClose();
                      }}
                      className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-4 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>Retake</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <div
                      className={`mx-auto grid w-full max-w-xl items-center gap-3 ${
                        compareRef && activeFrame.referenceImage ? 'grid-cols-2' : 'grid-cols-1'
                      }`}
                    >
                      <div className="overflow-hidden rounded-xl border border-[#262624] bg-[#141414]">
                        <img
                          src={activeFrame.dataUrl}
                          alt={formatFrameLabel(activeFrame)}
                          className="mx-auto max-h-[34vh] w-full object-contain sm:max-h-[50vh]"
                        />
                      </div>
                      {compareRef && activeFrame.referenceImage && (
                        <div className="overflow-hidden rounded-xl border border-[#262624] bg-[#141414]">
                          <img
                            src={activeFrame.referenceImage}
                            alt={`Target reference for ${activeFrame.shotTitle}`}
                            referrerPolicy="no-referrer"
                            className="mx-auto max-h-[34vh] w-full object-contain opacity-90 sm:max-h-[50vh]"
                          />
                        </div>
                      )}
                    </div>

                    {activeFrame.uploadError && (
                      <p
                        role="alert"
                        className="mt-2 rounded-lg border border-[#E03E2D]/40 bg-[#E03E2D]/10 px-3 py-2 text-xs text-[#F5F3EF]"
                      >
                        {activeFrame.uploadError} — your photo is still safe here. Tap Retry Send
                        when ready.
                      </p>
                    )}

                    <details className="mt-2.5 text-xs text-[#9E9A93]">
                      <summary className="cursor-pointer select-none py-1 font-medium text-[#D6D2CB] hover:text-[#F5F3EF]">
                        Details
                      </summary>
                      <div className="mt-1.5 space-y-1 rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 py-2 font-mono text-[11px] tabular-nums">
                        {!isActiveFrameFreeShoot && (
                          <p className="text-[#F5F3EF]">
                            Pose {activeFrame.postureScore}%
                            {!isActiveFrameFaceless
                              ? ` · ${activeFrame.expressionName} ${activeFrame.expressionScore}%`
                              : ''}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            title={
                              [
                                activeFrame.captureSource
                                  ? `Source: ${activeFrame.captureSource}`
                                  : null,
                                activeFrame.poseGroupKey
                                  ? `Key: ${activeFrame.poseGroupKey}${
                                      typeof activeFrame.takeIndex === 'number'
                                        ? `#${activeFrame.takeIndex}`
                                        : ''
                                    }`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || undefined
                            }
                          >
                            {typeof activeFrame.megapixels === 'number' && activeFrame.megapixels > 0
                              ? `${activeFrame.megapixels.toFixed(2)} MP (${activeFrame.width}×${activeFrame.height})`
                              : 'Resolution pending'}
                            {typeof activeFrame.takeIndex === 'number'
                              ? ` · Take ${activeFrame.takeIndex}`
                              : ''}
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            {!(isActiveFrameFreeShoot && uploadBadge.label === 'Ready') && (
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${uploadBadge.className}`}
                              >
                                {uploadBadge.label}
                              </span>
                            )}
                            {activeFrame.softFocusWarning && (
                              <span className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 text-[10px] text-[#F59E0B]">
                                Soft focus
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                    </details>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#262624] pt-2 sm:mt-3 sm:pt-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {!isActiveFrameFreeShoot && activeFrame.referenceImage && (
                          <button
                            type="button"
                            onClick={() => setCompareRef((v) => !v)}
                            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                              compareRef
                                ? 'border-[#F5F3EF] bg-[#F5F3EF] text-[#0A0A0A]'
                                : 'border-[#262624] bg-[#141414] text-[#9E9A93] hover:border-[#F5F3EF]/40 hover:text-[#F5F3EF]'
                            }`}
                          >
                            <SplitSquareHorizontal className="h-4 w-4" />
                            <span>{compareRef ? 'Hide Target' : 'Compare Target'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={canRetakeFrame ? !canRetakeFrame(activeFrame) : false}
                          onClick={() => {
                            onRetakeShot(activeFrame.shotIndex, activeFrame);
                            onClose();
                          }}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                        >
                          <RotateCcw className="h-4 w-4" />
                          <span>Retake</span>
                        </button>
                        <button
                          ref={deleteButtonRef}
                          type="button"
                          onClick={() => {
                            const result = resolveContactSheetDeleteAction(
                              confirmDeleteId,
                              activeFrame.id
                            );
                            setConfirmDeleteId(result.nextConfirmDeleteId);
                            if (result.action === 'confirm') {
                              onDeleteFrame(activeFrame.id);
                            } else {
                              deleteButtonRef.current?.focus();
                            }
                          }}
                          aria-label={isConfirmingDelete ? 'Confirm delete frame' : 'Delete frame'}
                          className={
                            isConfirmingDelete
                              ? 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-xl border border-[#E03E2D] bg-[#E03E2D]/15 px-3.5 text-xs font-semibold text-[#E03E2D] whitespace-nowrap'
                              : 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 text-xs font-medium text-[#9E9A93] hover:border-[#E03E2D]/50 hover:text-[#E03E2D] whitespace-nowrap'
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                          <span>{isConfirmingDelete ? 'Delete?' : 'Delete'}</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {pairingSession && onSendFrame && activeFrame.uploadStatus !== 'uploaded' && (
                          <button
                            type="button"
                            disabled={busy || isSendingActiveFrame}
                            onClick={() => onSendFrame(activeFrame.id)}
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#E03E2D] px-4 text-xs font-semibold text-[#F5F3EF] hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Send className="h-4 w-4" />
                            <span>
                              {isSendingActiveFrame
                                ? 'Sending...'
                                : activeFrame.uploadStatus === 'failed'
                                  ? 'Retry Send'
                                  : `Send to ${resolvedStudioName}`}
                            </span>
                          </button>
                        )}
                        {canShowRetouchPrimary && (
                          <button
                            type="button"
                            onClick={() => {
                              const avail = frames.filter((f) => !f.imagePurged).map((f) => f.id);
                              setRetouchSelectedIds(activeFrame && !activeFrame.imagePurged ? [activeFrame.id] : avail.slice(0, 1));
                              setRetouchStudioId(retouchStudios[0]?.id ?? '');
                              setRetouchError(null);
                              setRetouchReceipt(null);
                              setRetouchOpen(true);
                            }}
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 whitespace-nowrap"
                          >
                            <Sparkles className="h-4 w-4 text-[#10B981]" />
                            <span>Send to Retoucher</span>
                          </button>
                        )}
                        {!hideSavePhoto && (
                          <button
                            type="button"
                            onClick={() => handleDownload(activeFrame)}
                            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 text-xs font-semibold whitespace-nowrap ${
                              pairingSession && onSendFrame && activeFrame.uploadStatus !== 'uploaded'
                                ? 'border border-[#262624] bg-[#141414] text-[#F5F3EF] hover:border-[#F5F3EF]/40'
                                : 'bg-[var(--studio-accent,#E03E2D)] text-[var(--studio-accent-fg,#F5F3EF)] hover:opacity-90'
                            }`}
                          >
                            <Download className="h-4 w-4" />
                            <span>Save Photo</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Filmstrip Sidebar — strictly uses lightweight thumbnailUrl to prevent iOS GPU OOM across 60+ frames */}
            <div className="border-t border-[#262624] bg-[#141414] p-3 md:border-l md:border-t-0 md:p-4">
              <p className="mb-2 font-mono text-xs text-[#9E9A93] md:mb-3">
                All photos ({frames.length})
              </p>
              <div className="flex gap-2 overflow-x-auto md:grid md:grid-cols-2 md:gap-2.5">
                {frames.map((frame) => {
                  const isSelected = activeFrame?.id === frame.id;
                  return (
                    <button
                      key={frame.id}
                      type="button"
                      aria-label={formatFrameLabel(frame)}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => {
                        setSelectedId(frame.id);
                        setConfirmDeleteId(null);
                      }}
                      className={`group w-16 shrink-0 overflow-hidden rounded-xl border text-left transition-colors md:w-auto ${
                        isSelected ? 'border-[#E03E2D]' : 'border-[#262624] hover:border-[#55524D]'
                      }`}
                    >
                      <div className="aspect-[3/4] w-full overflow-hidden bg-[#0A0A0A]">
                        {frame.imagePurged ? (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-center text-[#10B981]">
                            <CheckCircle2 className="h-4 w-4" />
                            <span className="font-mono text-[9px] leading-tight">Sent ✓</span>
                          </div>
                        ) : (
                          <img
                            src={frame.thumbnailUrl ?? frame.dataUrl}
                            alt={frame.shotTitle}
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.03]"
                          />
                        )}
                      </div>
                      <div className="hidden bg-[#0E0E0D] px-2 py-1.5 md:block">
                        <p className="truncate text-[11px] font-medium text-[#F5F3EF]">
                          {frame.shotTitle}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
      <CloudSyncWarningDialog
        isOpen={Boolean(pendingLocalSaveFrame)}
        onCancel={() => setPendingLocalSaveFrame(null)}
        onConfirm={() => {
          acknowledgeCloudSyncWarning();
          if (pendingLocalSaveFrame) {
            triggerFrameDownload(pendingLocalSaveFrame);
          }
          setPendingLocalSaveFrame(null);
        }}
      />
      {retouchOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/80 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setRetouchOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Send to Studio or Retoucher"
            className="flex max-h-[min(88dvh,100svh)] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-[#262624] bg-[#141414] text-[#F5F3EF] sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[#262624] px-5 py-4">
              <h3 className="font-display text-lg">Send for Retouching</h3>
              <button
                type="button"
                onClick={() => setRetouchOpen(false)}
                aria-label="Close retouch dialog"
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRetouchSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5 text-xs">
              {retouchReceipt ? (
                <div
                  role="status"
                  className="rounded-2xl border border-[#10B981]/40 bg-[#0E0E0D] p-5 text-center"
                >
                  <CheckCircle2 className="mx-auto h-8 w-8 text-[#10B981]" />
                  <p className="mt-2 font-display text-lg text-[#F5F3EF]">
                    Sent {retouchReceipt.uploadedCount}{' '}
                    {retouchReceipt.uploadedCount === 1 ? 'photo' : 'photos'} to{' '}
                    {retouchReceipt.studioName}
                  </p>
                  <p className="mt-1.5 text-xs text-[#9E9A93]">
                    {retouchReceipt.uploadedCount === 1
                      ? 'Your original is still saved on this device.'
                      : 'Your originals are still saved on this device.'}
                  </p>
                  {retouchReceipt.portalUrl && (
                    <a
                      href={retouchReceipt.portalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#0A0A0A]"
                    >
                      <span>Open Studio Portal</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              ) : retouchStudios.length === 0 ? (
                <div className="rounded-2xl border border-[#262624] bg-[#0E0E0D] p-5 text-center">
                  <p className="text-sm font-medium text-[#F5F3EF]">
                    No retouching studio connected yet
                  </p>
                  <p className="mt-1.5 text-xs text-[#9E9A93]">
                    Connect a studio or retoucher via QR code or pairing link to send full-sensor photos externally.
                  </p>
                  {onOpenConnectStudio && (
                    <button
                      type="button"
                      onClick={() => {
                        setRetouchOpen(false);
                        onOpenConnectStudio();
                      }}
                      className="mt-4 min-h-[44px] rounded-xl bg-[#E03E2D] px-4 text-xs font-semibold text-[#F5F3EF]"
                    >
                      Connect Studio
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div>
                    <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#9E9A93]">
                      Choose Retouching Studio
                    </p>
                    <div className="space-y-1.5">
                      {retouchStudios.map((studio) => {
                        const selected = retouchStudioId === studio.id;
                        return (
                          <button
                            key={studio.id}
                            type="button"
                            onClick={() => setRetouchStudioId(studio.id)}
                            className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-3 py-2 text-left ${
                              selected
                                ? 'border-[#10B981] bg-[#10B981]/10 text-[#F5F3EF]'
                                : 'border-[#262624] bg-[#0E0E0D] text-[#D6D2CB]'
                            }`}
                          >
                            <span className="font-medium">{studio.studioName}</span>
                            <span className="font-mono text-[10px] text-[#9E9A93]">Retouching</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#9E9A93]">
                      Select Photos ({retouchSelectedIds.length})
                    </p>
                    <div className="grid grid-cols-4 gap-2">
                      {frames
                        .filter((f) => !f.imagePurged)
                        .map((frame) => {
                          const picked = retouchSelectedIds.includes(frame.id);
                          return (
                            <button
                              key={frame.id}
                              type="button"
                              onClick={() =>
                                setRetouchSelectedIds((prev) =>
                                  prev.includes(frame.id)
                                    ? prev.filter((id) => id !== frame.id)
                                    : [...prev, frame.id]
                                )
                              }
                              className={`relative aspect-[3/4] overflow-hidden rounded-lg border-2 ${
                                picked ? 'border-[#10B981]' : 'border-[#262624]'
                              }`}
                            >
                              <img
                                src={frame.thumbnailUrl ?? frame.dataUrl}
                                alt={frame.shotTitle}
                                className="h-full w-full object-cover"
                              />
                              {picked && (
                                <span className="absolute right-1 top-1 rounded-full bg-[#10B981] p-0.5 text-[#0A0A0A]">
                                  <CheckCircle2 className="h-3 w-3" />
                                </span>
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="retouch-note-input"
                      className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#9E9A93]"
                    >
                      Retouch Note (Optional)
                    </label>
                    <textarea
                      id="retouch-note-input"
                      rows={2}
                      maxLength={500}
                      value={retouchNote}
                      onChange={(e) => setRetouchNote(e.target.value)}
                      onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
                      placeholder="e.g., Natural skin, keep freckles, warm balanced tone"
                      className="w-full rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 py-2 text-xs text-[#F5F3EF] focus:border-[#F5F3EF]/40 focus:outline-none"
                    />
                  </div>
                  {retouchError && (
                    <p className="rounded-lg border border-[#E03E2D]/40 bg-[#E03E2D]/10 px-3 py-2 text-xs text-[#E03E2D]">
                      {retouchError}
                    </p>
                  )}
                </>
              )}
            </div>
            {!retouchReceipt && retouchStudios.length > 0 && onSubmitRetouch && (
              <div className="relative z-10 shrink-0 border-t border-[#262624] bg-[#141414] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <button
                  type="submit"
                  disabled={retouchBusy || retouchSelectedIds.length === 0 || !retouchStudioId}
                  className="min-h-[44px] w-full rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#0A0A0A] disabled:opacity-50"
                >
                  {retouchBusy
                    ? 'Sending...'
                    : `Send ${retouchSelectedIds.length} ${retouchSelectedIds.length === 1 ? 'Photo' : 'Photos'} for Retouching`}
                </button>
              </div>
            )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
