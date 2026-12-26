import React, { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck, Sparkles, Upload, X } from 'lucide-react';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import { REFERENCE_IMAGES } from '@/src/data/samplePacks';
import type { PoseSkeletonTemplate, ShotDirective, SubjectStyle } from '@/src/types/shoot';

const SAMPLE_REFERENCE_PORTRAITS: ReadonlyArray<{
  label: string;
  src: string;
  style: Exclude<SubjectStyle, 'all'>;
}> = [
  { label: 'Executive Front', src: REFERENCE_IMAGES.execClassicFront, style: 'women' },
  { label: "Men's Executive", src: REFERENCE_IMAGES.maleExecFront, style: 'men' },
  { label: 'Model Digital', src: REFERENCE_IMAGES.modelFrontDigital, style: 'women' },
  { label: "Men's Editorial", src: REFERENCE_IMAGES.maleEditorialWindow, style: 'men' },
  { label: 'Seated Smile', src: REFERENCE_IMAGES.lifestyleSeated, style: 'women' },
  { label: "Men's Seated", src: REFERENCE_IMAGES.maleLifestyleSeated, style: 'men' },
];
import {
  analyzeReferenceImageOnDevice,
  type ClonedPoseResult,
} from '@/src/utils/poseCloneEngine';

const BONE_PAIRS: Array<[keyof PoseSkeletonTemplate, keyof PoseSkeletonTemplate]> = [
  ['nose', 'leftEye'],
  ['nose', 'rightEye'],
  ['leftShoulder', 'rightShoulder'],
  ['leftShoulder', 'leftElbow'],
  ['leftElbow', 'leftWrist'],
  ['rightShoulder', 'rightElbow'],
  ['rightElbow', 'rightWrist'],
  ['leftShoulder', 'leftHip'],
  ['rightShoulder', 'rightHip'],
  ['leftHip', 'rightHip'],
];

export const POSE_SAVE_CONFIRM_MS = 700;

export function schedulePoseSaveClose(
  onClose: () => void,
  onReset?: () => void,
  delayMs = POSE_SAVE_CONFIRM_MS
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    onReset?.();
    onClose();
  }, delayMs);
}

interface PoseLikeThisModalProps {
  isOpen: boolean;
  onSaveAndShoot: (shot: ShotDirective) => void;
  onUseOnce: (shot: ShotDirective) => void;
  onClose: () => void;
}

export const PoseLikeThisModal: React.FC<PoseLikeThisModalProps> = ({
  isOpen,
  onSaveAndShoot,
  onUseOnce,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ClonedPoseResult | null>(null);
  const [poseTitle, setPoseTitle] = useState('Reference Pose');
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [sampleFilter, setSampleFilter] = useState<SubjectStyle>('all');
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setSavedConfirmed(false);
    }
  }

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, []);

  // Render reference image + extracted ghost skeleton preview
  useEffect(() => {
    if (!result || !previewCanvasRef.current || !result.shot.referenceImage) return;
    const canvas = previewCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 480;
      const h = img.naturalHeight || 640;
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(img, 0, 0, w, h);

      ctx.fillStyle = 'rgba(10,10,10,0.35)';
      ctx.fillRect(0, 0, w, h);

      const sk = result.shot.skeleton;
      ctx.strokeStyle = '#10B981';
      ctx.lineWidth = Math.max(3, Math.round(w * 0.008));
      ctx.lineCap = 'round';
      for (const [aKey, bKey] of BONE_PAIRS) {
        const a = sk[aKey];
        const b = sk[bKey];
        ctx.beginPath();
        ctx.moveTo(a.x * w, a.y * h);
        ctx.lineTo(b.x * w, b.y * h);
        ctx.stroke();
      }
      ctx.fillStyle = '#F5F3EF';
      for (const pt of Object.values(sk)) {
        ctx.beginPath();
        ctx.arc(pt.x * w, pt.y * h, Math.max(4, Math.round(w * 0.011)), 0, Math.PI * 2);
        ctx.fill();
      }
    };
    img.src = result.shot.referenceImage;
  }, [result]);

  if (!isOpen) return null;

  const handleAnalyzeBlob = async (blob: Blob, title: string) => {
    setError(null);
    setResult(null);
    setIsAnalyzing(true);
    try {
      const analyzed = await analyzeReferenceImageOnDevice(blob, { title });
      setPoseTitle(title);
      setResult(analyzed);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to extract pose from this image.'
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
    const suggested =
      cleanName.length >= 2 && cleanName.length <= 36 ? cleanName : 'Reference Pose';
    await handleAnalyzeBlob(file, suggested);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handlePickSample = async (label: string, src: string) => {
    setError(null);
    setIsAnalyzing(true);
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error('Unable to load sample portrait.');
      const blob = await res.blob();
      await handleAnalyzeBlob(blob, label);
    } catch (err) {
      setIsAnalyzing(false);
      setError(err instanceof Error ? err.message : 'Unable to load sample portrait.');
    }
  };

  const finalizedShot = result
    ? { ...result.shot, title: poseTitle.trim() || 'Reference Pose' }
    : null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/80 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pose Like This"
        className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-[#262624] bg-[#141414] text-[#F5F3EF] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#262624] px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#E03E2D]" />
            <h2 className="font-display text-xl font-normal">Pose Like This</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Pose Like This"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 pt-3">
          <div className="sticky top-0 z-10 flex items-center gap-2 rounded-xl border border-[#10B981]/60 bg-[#10B981]/10 px-3.5 py-2.5 text-xs font-medium text-[#F5F3EF] backdrop-blur-md">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#10B981]" />
            <span>Analyzed 100% on this phone — photo never uploaded</span>
          </div>

          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />

          {!result && !isAnalyzing && (
            <>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="mt-4 flex w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[#32322F] bg-[#0E0E0D] px-6 py-8 text-center transition-colors hover:border-[#F5F3EF]/40"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#262624] bg-[#141414] text-[#F5F3EF]">
                  <Upload className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-sm font-medium text-[#F5F3EF]">
                    Choose a reference portrait
                  </p>
                  <p className="mt-1 text-xs text-[#9E9A93]">
                    Screenshot, headshot, editorial photo, or saved inspiration
                  </p>
                </div>
              </button>

              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9E9A93]">
                    Or try a sample portrait
                  </p>
                  <div
                    role="group"
                    aria-label="Filter sample portraits"
                    data-testid="pose-samples-filter"
                    className="inline-flex items-center gap-0.5 rounded-full border border-[#262624] bg-[#0E0E0D] p-0.5"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'women', label: 'Women' },
                        { id: 'men', label: 'Men' },
                      ] as const
                    ).map((opt) => {
                      const active = sampleFilter === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSampleFilter(opt.id)}
                          className={`min-h-[26px] rounded-full px-2 text-[10px] font-medium transition-colors ${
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
                  {SAMPLE_REFERENCE_PORTRAITS.filter(
                    (sample) => sampleFilter === 'all' || sample.style === sampleFilter
                  ).map((sample) => (
                    <button
                      key={sample.label}
                      type="button"
                      onClick={() => void handlePickSample(sample.label, sample.src)}
                      className="group overflow-hidden rounded-xl border border-[#262624] bg-[#0E0E0D] text-left transition-colors hover:border-[#10B981]"
                    >
                      <div className="aspect-[3/4] w-full overflow-hidden bg-[#0A0A0A]">
                        <img
                          src={sample.src}
                          alt={sample.label}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                        />
                      </div>
                      <span className="block truncate px-1.5 py-1.5 text-center text-[10px] font-medium text-[#D6D2CB]">
                        {sample.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {isAnalyzing && (
            <div className="mt-4 flex flex-col items-center justify-center gap-3 rounded-2xl border border-[#262624] bg-[#0E0E0D] px-6 py-12 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[#10B981]" />
              <p className="text-sm text-[#F5F3EF]">Mapping pose &amp; expression on-device...</p>
            </div>
          )}

          {error && (
            <div className="mt-4 rounded-xl border border-[#E03E2D]/40 bg-[#E03E2D]/10 px-4 py-3 text-xs text-[#F5F3EF]">
              {error}
            </div>
          )}

          {result && finalizedShot && (
            <div className="mt-4 space-y-4">
              <div className="overflow-hidden rounded-2xl border border-[#262624] bg-[#0A0A0A]">
                <canvas
                  ref={previewCanvasRef}
                  className="mx-auto max-h-[34dvh] w-full object-contain"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-wider text-[#9E9A93]">
                  Pose Title
                </label>
                <input
                  type="text"
                  value={poseTitle}
                  maxLength={40}
                  onChange={(e) => setPoseTitle(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 py-2.5 text-sm text-[#F5F3EF] focus:border-[#F5F3EF]/50 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-2.5">
                  <span className="block font-mono text-[10px] text-[#9E9A93]">MOOD</span>
                  <span className="mt-0.5 block truncate text-xs font-medium text-[#F5F3EF]">
                    {EXPRESSION_PROFILES[result.expressionId].shortLabel}
                  </span>
                </div>
                <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-2.5">
                  <span className="block font-mono text-[10px] text-[#9E9A93]">MATCH</span>
                  <span className="mt-0.5 block font-mono text-sm font-semibold text-[#10B981]">
                    {result.confidence}%
                  </span>
                </div>
              </div>

              <details className="rounded-xl border border-[#262624] bg-[#0E0E0D] px-3 py-2 text-xs text-[#9E9A93]">
                <summary className="cursor-pointer select-none font-medium text-[#D6D2CB] hover:text-[#F5F3EF]">
                  Details
                </summary>
                <p className="mt-1.5 font-mono text-[11px] text-[#D6D2CB]">
                  Shoulder tilt {result.detectedAngles.shoulderTiltDeg}°
                </p>
              </details>

              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="w-full text-center text-xs text-[#9E9A93] underline-offset-4 hover:text-[#F5F3EF] hover:underline"
              >
                Pick a different photo
              </button>
            </div>
          )}
        </div>

        {finalizedShot && (
          <div className="flex flex-col gap-1.5 border-t border-[#262624] bg-[#141414] p-4">
            <button
              type="button"
              disabled={savedConfirmed}
              aria-live="polite"
              onClick={() => {
                if (savedConfirmed) return;
                setSavedConfirmed(true);
                onSaveAndShoot(finalizedShot);
                if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
                saveTimerRef.current = schedulePoseSaveClose(onClose, () => {
                  saveTimerRef.current = null;
                  setSavedConfirmed(false);
                });
              }}
              className="min-h-[48px] w-full rounded-xl bg-[#E03E2D] px-4 text-sm font-semibold text-[#F5F3EF] hover:opacity-90 disabled:bg-[#10B981] disabled:text-[#0A0A0A]"
            >
              {savedConfirmed ? '✓ Saved to My Poses' : 'Save to My Poses & Shoot'}
            </button>
            <button
              type="button"
              disabled={savedConfirmed}
              onClick={() => {
                onUseOnce(finalizedShot);
                onClose();
              }}
              className="min-h-[40px] w-full rounded-xl px-4 text-xs font-medium text-[#9E9A93] hover:text-[#F5F3EF] disabled:opacity-40"
            >
              Use once without saving
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
