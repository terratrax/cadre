import React from 'react';
import { Download, RotateCcw, Send, ShieldCheck } from 'lucide-react';
import type { CapturedFrame } from '@/src/types/shoot';

interface ShotReviewModalProps {
  isOpen: boolean;
  frame: CapturedFrame | null;
  studioName: string;
  studioOnlyMode: boolean;
  isSending?: boolean;
  sendError?: string | null;
  onSendFrame: (frameId: string) => void;
  onRetakeFrame: (frame: CapturedFrame) => void;
  onKeepInTray: () => void;
  onSaveToPhone: (frame: CapturedFrame) => void;
}

export const ShotReviewModal: React.FC<ShotReviewModalProps> = ({
  isOpen,
  frame,
  studioName,
  studioOnlyMode,
  isSending = false,
  sendError = null,
  onSendFrame,
  onRetakeFrame,
  onKeepInTray,
  onSaveToPhone,
}) => {
  if (!isOpen || !frame) return null;

  const errorMessage = sendError || frame.uploadError || null;
  const failed = frame.uploadStatus === 'failed' || Boolean(errorMessage);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Review ${frame.shotTitle}`}
    >
      <div className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[#262624] bg-[#141414] text-[#F5F3EF] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262624] px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[#10B981]/40 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] text-[#10B981]">
              <ShieldCheck className="h-3 w-3 shrink-0" />
              <span>
                {studioOnlyMode ? `Studio-Only · ${studioName}` : `Local Copy · ${studioName}`}
              </span>
            </span>
            <h2 className="mt-1.5 truncate font-display text-lg font-normal text-[#F5F3EF]">
              {frame.shotTitle}
            </h2>
            <p className="font-mono text-[11px] text-[#9E9A93] tabular-nums">
              {typeof frame.megapixels === 'number' && frame.megapixels > 0
                ? `${frame.megapixels.toFixed(2)} MP (${frame.width}×${frame.height})`
                : 'Captured frame'}
              {typeof frame.takeIndex === 'number' ? ` · Take ${frame.takeIndex}` : ''}
            </p>
          </div>
        </div>

        {/* Preview */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-[#0A0A0A] p-4">
          <div className="overflow-hidden rounded-xl border border-[#262624] bg-[#141414]">
            <img
              src={frame.dataUrl}
              alt={frame.shotTitle}
              className="mx-auto max-h-[45dvh] w-full object-contain"
            />
          </div>

          <p className="mt-3 text-xs leading-relaxed text-[#9E9A93]">
            {studioOnlyMode
              ? `Held in temporary memory — only sent to ${studioName} when you tap Send, then removed from this phone.`
              : `Saved in Cadre on this phone — only sent to ${studioName} when you tap Send.`}
          </p>

          {errorMessage && (
            <p
              role="alert"
              className="mt-2.5 rounded-lg border border-[#E03E2D]/40 bg-[#E03E2D]/10 px-3 py-2 text-xs text-[#F5F3EF]"
            >
              {errorMessage} Your photo is still safe in memory — tap Retry Send when ready.
            </p>
          )}
        </div>

        {/* Actions */}
        <div className="space-y-2 border-t border-[#262624] bg-[#141414] p-4">
          <button
            type="button"
            disabled={isSending}
            onClick={() => onSendFrame(frame.id)}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#E03E2D] px-4 text-sm font-semibold text-[#F5F3EF] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            <span>
              {isSending
                ? 'Sending...'
                : failed
                  ? 'Retry Send'
                  : `Send to ${studioName}`}
            </span>
          </button>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={isSending}
              onClick={() => onRetakeFrame(frame)}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#262624] bg-[#0E0E0D] px-2 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Retake</span>
            </button>
            <button
              type="button"
              disabled={isSending}
              onClick={onKeepInTray}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#262624] bg-[#0E0E0D] px-2 text-xs font-medium text-[#9E9A93] hover:border-[#F5F3EF]/40 hover:text-[#F5F3EF] disabled:opacity-50"
            >
              Keep in Review Tray
            </button>
            <button
              type="button"
              disabled={isSending}
              onClick={() => onSaveToPhone(frame)}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#262624] bg-[#0E0E0D] px-2 text-xs font-medium text-[#9E9A93] hover:border-[#F5F3EF]/40 hover:text-[#F5F3EF] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Save Photo</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
