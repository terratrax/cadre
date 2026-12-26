import React from 'react';
import { Cloud, ShieldAlert } from 'lucide-react';
import type { CapturedFrame } from '@/src/types/shoot';

export function triggerFrameDownload(frame: CapturedFrame): void {
  if (!frame.dataUrl) return;
  const link = document.createElement('a');
  link.href = frame.dataUrl;
  const slug = frame.shotTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  link.download = `cadre-${slug}-${frame.id.slice(-4)}.jpg`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

interface CloudSyncWarningDialogProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const CloudSyncWarningDialog: React.FC<CloudSyncWarningDialogProps> = ({
  isOpen,
  onConfirm,
  onCancel,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="cloud-sync-warning-title"
        aria-describedby="cloud-sync-warning-desc"
        className="w-full max-w-sm rounded-2xl border border-[#262624] bg-[#141414] p-5 text-[#F5F3EF] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]">
            <Cloud className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2
              id="cloud-sync-warning-title"
              className="font-display text-lg font-normal text-[#F5F3EF]"
            >
              Save to your phone&apos;s storage?
            </h2>
            <p
              id="cloud-sync-warning-desc"
              className="mt-1.5 text-sm leading-relaxed text-[#9E9A93]"
            >
              Photos saved to your phone&apos;s storage may be automatically backed up to iCloud or
              Google Photos depending on your device settings.
            </p>
          </div>
        </div>

        <p className="mt-3 flex items-center gap-1.5 rounded-lg border border-[#262624] bg-[#0E0E0D] px-3 py-2 text-[11px] text-[#9E9A93]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
          <span>This reminder only appears once on this device.</span>
        </p>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] rounded-xl border border-[#262624] bg-[#0E0E0D] px-4 text-xs font-medium text-[#9E9A93] hover:border-[#F5F3EF]/40 hover:text-[#F5F3EF]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[44px] rounded-xl bg-[#E03E2D] px-4 text-xs font-semibold text-[#F5F3EF] hover:opacity-90"
          >
            Got it, Save Photo
          </button>
        </div>
      </div>
    </div>
  );
};
