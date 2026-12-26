import React, { useEffect, useRef } from 'react';
import {
  Camera,
  ChevronRight,
  Images,
  LayoutGrid,
  QrCode,
  ShieldCheck,
  Sparkles,
  Timer,
  X,
} from 'lucide-react';
import type { Bc2PairingSession } from '@/src/utils/bc2Pairing';
import { DEFAULT_CADRE_THEME, type ResolvedStudioTheme } from '@/src/utils/studioTheme';

export interface HomeHubProps {
  pairingSession: Bc2PairingSession | null;
  studioName: string;
  studioShootTitle: string;
  studioOnlyMode: boolean;
  studioTheme?: ResolvedStudioTheme;
  photoCount: number;
  connectedStudiosCount: number;
  onResumeStudio: () => void;
  onBrowsePacks: () => void;
  onStartFreeShoot: () => void;
  onOpenPoseLikeThis: () => void;
  onConnectStudio: () => void;
  onOpenPhotos: () => void;
  onOpenStudios: () => void;
  toastMessage?: string | null;
  syncError?: string | null;
  submittedReceipt?: { studioName: string } | null;
  onDismissToast?: () => void;
  onDismissSyncError?: () => void;
  onDismissReceipt?: () => void;
}

export const HomeHub: React.FC<HomeHubProps> = ({
  pairingSession,
  studioName,
  studioShootTitle,
  studioOnlyMode,
  studioTheme = DEFAULT_CADRE_THEME,
  photoCount,
  connectedStudiosCount,
  onResumeStudio,
  onBrowsePacks,
  onStartFreeShoot,
  onOpenPoseLikeThis,
  onConnectStudio,
  onOpenPhotos,
  onOpenStudios,
  toastMessage = null,
  syncError = null,
  submittedReceipt = null,
  onDismissToast,
  onDismissSyncError,
  onDismissReceipt,
}) => {
  const hasActivePairing = Boolean(pairingSession);
  const resumeButtonRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (hasActivePairing) {
      resumeButtonRef.current?.focus();
    } else {
      headingRef.current?.focus();
    }
  }, [hasActivePairing]);

  return (
    <div
      data-testid="cadre-home-hub"
      className="flex min-h-[100dvh] w-full flex-col justify-between bg-[#0A0A0A] px-5 pt-safe pb-safe text-[#F5F3EF]"
    >
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-6 sm:py-10">
        {/* Calm Header & Privacy Assurance */}
        <header className="mb-7">
          <div className="flex items-center justify-between gap-3">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="font-display text-3xl font-normal tracking-tight text-[#F5F3EF] outline-none"
            >
              Cadre
            </h1>
            <span
              data-testid="home-camera-off-badge"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-2.5 py-1 font-mono text-[10px] font-medium text-[#10B981]"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Camera off · On-device
            </span>
          </div>
          <p className="mt-1.5 text-sm text-[#9E9A93]">
            Private portrait director. Camera stays off until you start a shoot.
          </p>
        </header>

        {/* Transient status & sync-error slot */}
        {submittedReceipt && (
          <div
            role="status"
            aria-live="polite"
            data-testid="home-submitted-receipt"
            className="mb-4 flex items-start justify-between gap-2.5 rounded-xl border border-[#262624] bg-[#0A0A0A] px-3.5 py-2.5 text-[#F5F3EF]"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#F5F3EF]">
                Shoot submitted to {submittedReceipt.studioName.trim() || 'Connected Studio'}{' '}
                <span className="text-[#10B981]" aria-hidden="true">✓</span>
              </p>
              <p className="mt-0.5 text-[11px] text-[#9E9A93]">
                Takes sent · cleared from temporary memory
              </p>
            </div>
            {onDismissReceipt && (
              <button
                type="button"
                onClick={onDismissReceipt}
                aria-label="Dismiss"
                className="flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-lg text-[#9E9A93] hover:text-[#F5F3EF]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            data-testid="home-toast-banner"
            className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 py-2.5 text-xs text-[#F5F3EF]"
          >
            <span className="min-w-0">{toastMessage}</span>
            {onDismissToast && (
              <button
                type="button"
                onClick={onDismissToast}
                aria-label="Dismiss notification"
                className="flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-lg text-[#9E9A93] hover:text-[#F5F3EF]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        {syncError && (
          <div
            role="alert"
            data-testid="home-sync-error"
            className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-[#E03E2D]/50 bg-[#E03E2D]/10 px-3.5 py-2.5 text-xs text-[#F5F3EF]"
          >
            <span className="min-w-0">{syncError}</span>
            {onDismissSyncError && (
              <button
                type="button"
                onClick={onDismissSyncError}
                aria-label="Dismiss error"
                className="flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-lg text-[#9E9A93] hover:text-[#F5F3EF]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Conditional Resume Active Studio Shoot Card */}
        {pairingSession && (
          <section
            aria-label="Active studio shoot"
            style={{
              borderColor: `${studioTheme.accentColor}66`,
              backgroundColor: studioTheme.surfaceColor,
            }}
            className="mb-4 rounded-2xl border p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9E9A93]">
                  Active Studio Shoot
                </p>
                <p className="mt-1 truncate font-display text-lg text-[#F5F3EF]">
                  {studioShootTitle}
                </p>
                <p className="mt-0.5 truncate text-xs text-[#D6D2CB]">
                  {studioName} · {studioOnlyMode ? 'Studio-Only (RAM)' : 'Local Copy'}
                </p>
              </div>
              <Camera
                className="h-5 w-5 shrink-0"
                style={{ color: studioTheme.accentColor }}
              />
            </div>
            <button
              ref={resumeButtonRef}
              type="button"
              data-testid="home-resume-studio"
              onClick={onResumeStudio}
              style={{
                backgroundColor: studioTheme.accentColor,
                color: studioTheme.accentForeground,
              }}
              className="mt-3.5 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-opacity hover:opacity-90"
            >
              <span>Resume Studio Shoot</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </section>
        )}

        {/* Primary Hub Actions */}
        <nav aria-label="Cadre actions" className="space-y-2.5">
          <button
            type="button"
            data-testid="home-browse-packs"
            onClick={onBrowsePacks}
            className="flex min-h-[64px] w-full items-center gap-3.5 rounded-2xl border border-[#262624] bg-[#141414] px-4 py-3.5 text-left transition-colors hover:border-[#F5F3EF]/35 hover:bg-[#191918]"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1C1C1B] text-[#F5F3EF]">
              <LayoutGrid className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#F5F3EF]">Browse Pose Packs</p>
              <p className="mt-0.5 text-xs text-[#9E9A93]">
                Headshots, editorial, modeling &amp; lifestyle guides
              </p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#9E9A93]" />
          </button>

          <button
            type="button"
            data-testid="home-free-shoot"
            onClick={onStartFreeShoot}
            className="flex min-h-[64px] w-full items-center gap-3.5 rounded-2xl border border-[#262624] bg-[#141414] px-4 py-3.5 text-left transition-colors hover:border-[#F5F3EF]/35 hover:bg-[#191918]"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1C1C1B] text-[#F5F3EF]">
              <Timer className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#F5F3EF]">Free-Shoot Self-Timer</p>
              <p className="mt-0.5 text-xs text-[#9E9A93]">
                Clean framing with 3s, 5s, or 10s timer
              </p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#9E9A93]" />
          </button>

          <button
            type="button"
            data-testid="home-pose-like-this"
            onClick={onOpenPoseLikeThis}
            className="flex min-h-[64px] w-full items-center gap-3.5 rounded-2xl border border-[#262624] bg-[#141414] px-4 py-3.5 text-left transition-colors hover:border-[#F5F3EF]/35 hover:bg-[#191918]"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1C1C1B] text-[#E03E2D]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#F5F3EF]">Pose Like This</p>
              <p className="mt-0.5 text-xs text-[#9E9A93]">
                Clone any reference photo privately on-device
              </p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#9E9A93]" />
          </button>

          <button
            type="button"
            data-testid="home-connect-studio"
            onClick={onConnectStudio}
            className="flex min-h-[64px] w-full items-center gap-3.5 rounded-2xl border border-[#262624] bg-[#141414] px-4 py-3.5 text-left transition-colors hover:border-[#F5F3EF]/35 hover:bg-[#191918]"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1C1C1B] text-[#F5F3EF]">
              <QrCode className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#F5F3EF]">Connect a Studio</p>
              <p className="mt-0.5 text-xs text-[#9E9A93]">
                Paste a link or scan a studio QR code
              </p>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#9E9A93]" />
          </button>
        </nav>

        {/* Secondary Utilities (only shown when populated) */}
        {(photoCount > 0 || connectedStudiosCount > 0) && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {photoCount > 0 && (
              <button
                type="button"
                data-testid="home-open-photos"
                onClick={onOpenPhotos}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 text-xs font-medium text-[#D6D2CB] hover:border-[#F5F3EF]/35 hover:text-[#F5F3EF]"
              >
                <Images className="h-4 w-4 text-[#9E9A93]" />
                <span>Your Photos ({photoCount})</span>
              </button>
            )}
            {connectedStudiosCount > 0 && (
              <button
                type="button"
                data-testid="home-open-studios"
                onClick={onOpenStudios}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#262624] bg-[#141414] px-3.5 text-xs font-medium text-[#D6D2CB] hover:border-[#F5F3EF]/35 hover:text-[#F5F3EF]"
              >
                <LayoutGrid className="h-4 w-4 text-[#9E9A93]" />
                <span>Studios ({connectedStudiosCount})</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
