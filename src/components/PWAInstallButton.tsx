import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '@/src/hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (Capacitor.isNativePlatform() || isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[#32322F] bg-[#1C1C1B] text-[#F5F3EF] transition-colors hover:border-[#F5F3EF]/40 hover:bg-[#252523] whitespace-nowrap shrink-0 ${
          compact ? 'min-h-[40px] px-3 text-xs font-medium' : 'w-full min-h-[44px] px-4 text-sm font-medium'
        }`}
      >
        <Download className="h-4 w-4 shrink-0" />
        <span>Install Companion</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[#32322F] bg-[#1C1C1B] text-[#F5F3EF] transition-colors hover:border-[#F5F3EF]/40 hover:bg-[#252523] whitespace-nowrap shrink-0 ${
            compact ? 'min-h-[40px] px-3 text-xs font-medium' : 'w-full min-h-[44px] px-4 text-sm font-medium'
          }`}
        >
          <Smartphone className="h-4 w-4 shrink-0" />
          <span>Install on iPhone</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-[#262624] bg-[#141414] p-6 text-[#F5F3EF]">
              <div className="flex items-start justify-between gap-4">
                <h3 className="font-display text-xl font-normal">Install Cadre on iOS</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-[#9E9A93]">
                Run Cadre full-screen without Safari toolbars during hands-free shoots:
              </p>
              <ol className="mt-4 space-y-2.5 text-sm text-[#F5F3EF]">
                <li>1. Tap the Share icon in the Safari bottom bar.</li>
                <li>2. Scroll down and select Add to Home Screen.</li>
                <li>3. Launch Cadre directly from your home screen.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 w-full min-h-[44px] rounded-xl bg-[#F5F3EF] text-sm font-semibold text-[#0A0A0A] transition-opacity hover:opacity-90"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC<{ inline?: boolean }> = ({ inline = false }) => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className={
        inline
          ? 'pointer-events-none shrink-0 flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F59E0B]/40 bg-[#141414]/90 px-2.5 py-1 text-[11px] leading-4 text-[#F5F3EF] backdrop-blur-md'
          : 'pointer-events-none fixed right-3 top-[68px] z-30 flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#F59E0B]/40 bg-[#141414]/95 px-2.5 py-1 text-[11px] leading-4 text-[#F5F3EF] shadow-lg backdrop-blur-md'
      }
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
      <span>Offline Mode — cached shoots active</span>
    </div>
  );
};
