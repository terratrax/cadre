import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import { getNativeCameraBridge } from '@/src/native/cadreCameraBridge';
import { Check, Code2, Copy, QrCode, ScanLine, X } from 'lucide-react';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { QRShootManifest } from '@/src/types/shoot';
import { parseBc2PairUri, type Bc2PairingSession } from '@/src/utils/bc2Pairing';
import { decodeManifestPayload, encodeManifestForQR } from '@/src/utils/qrManifest';

export const QR_CAMERA_START_TIMEOUT_MS = 5_000;
export const QR_CAMERA_BLOCKED_MESSAGE =
  'Camera access is blocked or unavailable. Use Paste Link or Sample Packs below.';
export const QR_IDLE_HINT_DELAY_MS = 6_000;
export const QR_IDLE_HINT_MESSAGE = 'No QR code detected yet — try Paste Link';

export interface QrIdleHintController {
  reset: () => void;
  clear: () => void;
}

export function createQrIdleHintController(
  onHint: (message: string) => void,
  delayMs = QR_IDLE_HINT_DELAY_MS
): QrIdleHintController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const reset = () => {
    clear();
    timer = setTimeout(() => {
      timer = null;
      onHint(QR_IDLE_HINT_MESSAGE);
    }, delayMs);
  };
  reset();
  return { reset, clear };
}

export interface QrCameraStartController {
  cancel: () => void;
  promise: Promise<'started' | 'timeout' | 'error' | 'cancelled' | 'unavailable'>;
}

export function startQrScannerCamera(opts: {
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null;
  attachAndPlay: (stream: MediaStream) => Promise<void>;
  onStarted: (stream: MediaStream) => void;
  onStatus?: (status: string) => void;
  onError: (message: string) => void;
  timeoutMs?: number;
}): QrCameraStartController {
  let active = true;
  let stream: MediaStream | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (startTimer !== null) {
      clearTimeout(startTimer);
      startTimer = null;
    }
  };

  const stopStream = (target: MediaStream | null) => {
    if (!target) return;
    target.getTracks().forEach((t) => t.stop());
  };

  const promise = (async (): Promise<
    'started' | 'timeout' | 'error' | 'cancelled' | 'unavailable'
  > => {
    let timedOut = false;
    await Promise.resolve();
    if (!active) return 'cancelled';
    opts.onStatus?.('Starting QR scanner camera...');
    if (!opts.mediaDevices?.getUserMedia) {
      opts.onError(
        'Camera unavailable here. Load a sample shoot pack or paste a manifest payload instead.'
      );
      return 'unavailable';
    }

    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      startTimer = setTimeout(() => {
        startTimer = null;
        if (!active) {
          resolve('timeout');
          return;
        }
        timedOut = true;
        active = false;
        stopStream(stream);
        stream = null;
        opts.onError(QR_CAMERA_BLOCKED_MESSAGE);
        resolve('timeout');
      }, opts.timeoutMs ?? QR_CAMERA_START_TIMEOUT_MS);
    });

    const startPromise = (async (): Promise<'started' | 'error' | 'cancelled'> => {
      try {
        const nextStream = await opts.mediaDevices!.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (!active || timedOut) {
          stopStream(nextStream);
          return 'cancelled';
        }
        stream = nextStream;
        await opts.attachAndPlay(nextStream);
        if (!active || timedOut) {
          stopStream(nextStream);
          stream = null;
          return 'cancelled';
        }
        clearTimer();
        opts.onStarted(nextStream);
        return 'started';
      } catch {
        clearTimer();
        if (active && !timedOut) {
          opts.onError(QR_CAMERA_BLOCKED_MESSAGE);
          return 'error';
        }
        return 'cancelled';
      }
    })();

    return Promise.race([startPromise, timeoutPromise]);
  })();

  return {
    cancel: () => {
      active = false;
      clearTimer();
      stopStream(stream);
      stream = null;
    },
    promise,
  };
}

interface QRScannerModalProps {
  isOpen: boolean;
  activePackId: string;
  onLoadManifest: (manifest: QRShootManifest) => void;
  onPairBc2Session?: (session: Bc2PairingSession) => void;
  onClose: () => void;
}

type ModalTab = 'manifest' | 'scan' | 'packs';

export const QRScannerModal: React.FC<QRScannerModalProps> = ({
  isOpen,
  activePackId,
  onLoadManifest,
  onPairBc2Session,
  onClose,
}) => {
  const [tab, setTab] = useState<ModalTab>('manifest');
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState<string>('Point camera at a compatible Cadre photoshoot QR code');
  const [pasteInput, setPasteInput] = useState<string>('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [rawJsonMode, setRawJsonMode] = useState(false);
  const [previewPack, setPreviewPack] = useState<QRShootManifest | null>(null);
  const [previewQr, setPreviewQr] = useState<{ packId: string; dataUrl: string } | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const previewQrDataUrl =
    previewPack && previewQr?.packId === previewPack.id ? previewQr.dataUrl : '';

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Render scannable QR code when user inspects a Sample Pack QR card
  useEffect(() => {
    if (!previewPack) return;
    let cancelled = false;
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : undefined;
    const payload = encodeManifestForQR(previewPack, baseUrl);
    QRCode.toDataURL(payload, {
      width: 240,
      margin: 2,
      color: { dark: '#0A0A0A', light: '#F5F3EF' },
    })
      .then((dataUrl) => {
        if (!cancelled) setPreviewQr({ packId: previewPack.id, dataUrl });
      })
      .catch(() => {
        if (!cancelled) setPreviewQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewPack]);

  // Run live camera QR decoding when modal is open on the Scan tab
  useEffect(() => {
    if (!isOpen || tab !== 'scan') return;

    let active = true;
    let rafId = 0;
    let idleHintTimer: QrIdleHintController | null = null;
    const nativeBridge = getNativeCameraBridge();

    // Native Capacitor shell: reuse active native camera analysis frames directly into jsQR (zero teardown)
    if (nativeBridge.isAvailable()) {
      let inFlight = false;
      let lastSeq = -1;
      let cleanupListener: (() => void) | null = null;

      queueMicrotask(() => {
        if (active) {
          setScanError(null);
          setScanStatus('Align a Cadre shoot QR code inside the frame');
        }
      });
      idleHintTimer = createQrIdleHintController((msg) => {
        if (active) setScanStatus(msg);
      });

      void nativeBridge
        .setAnalysisMode({ mode: 'qr', maxWidth: 640, maxHeight: 480, targetFps: 8 })
        .catch(() => {});

      void nativeBridge
        .addAnalysisFrameListener((event) => {
          if (!active || inFlight || event.seq === lastSeq) return;
          lastSeq = event.seq;
          inFlight = true;
          void (async () => {
            try {
              const res = await fetch(event.frameUrl, { cache: 'no-store' });
              if (!res.ok || !active) return;
              const blob = await res.blob();
              if (!blob.size || !active) return;
              const bitmap = await createImageBitmap(blob);
              try {
                if (!active) return;
                const canvas = canvasRef.current;
                if (!canvas) return;
                const w = Math.min(720, bitmap.width);
                const h = Math.max(1, Math.round((bitmap.height / Math.max(1, bitmap.width)) * w));
                if (canvas.width !== w) canvas.width = w;
                if (canvas.height !== h) canvas.height = h;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (!ctx) return;
                ctx.drawImage(bitmap, 0, 0, w, h);
                const imageData = ctx.getImageData(0, 0, w, h);
                const code = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
                if (code?.data) {
                  if (onPairBc2Session) {
                    const paired = parseBc2PairUri(code.data);
                    if (paired.ok) {
                      active = false;
                      idleHintTimer?.clear();
                      onPairBc2Session(paired.session);
                      onClose();
                      return;
                    }
                  }
                  const decoded = decodeManifestPayload(code.data);
                  if (decoded.ok) {
                    active = false;
                    idleHintTimer?.clear();
                    onLoadManifest(decoded.manifest);
                    onClose();
                  } else {
                    setScanStatus(decoded.error);
                    idleHintTimer?.reset();
                  }
                }
              } finally {
                bitmap.close();
              }
            } catch {
              // Ignore transient frame decode errors
            } finally {
              inFlight = false;
            }
          })();
        })
        .then((handle) => {
          if (!active) {
            void handle.remove();
          } else {
            cleanupListener = () => {
              void handle.remove();
            };
          }
        })
        .catch(() => {
          if (active) {
            setScanError('Unable to read QR frames from native camera.');
          }
        });

      return () => {
        active = false;
        idleHintTimer?.clear();
        cleanupListener?.();
        void nativeBridge
          .setAnalysisMode({ mode: 'pose', maxWidth: 320, maxHeight: 480, targetFps: 15 })
          .catch(() => {});
      };
    }

    const controller = startQrScannerCamera({
      mediaDevices: typeof navigator !== 'undefined' ? navigator.mediaDevices : null,
      onStatus: (status) => {
        if (active) {
          if (status === 'Starting QR scanner camera...') {
            setScanError(null);
          }
          setScanStatus(status);
        }
      },
      onError: (msg) => {
        if (active) setScanError(msg);
      },
      attachAndPlay: async (stream) => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      },
      onStarted: () => {
        if (!active) return;
        setScanStatus('Align a Cadre shoot QR code inside the frame');
        idleHintTimer = createQrIdleHintController((msg) => {
          if (active) setScanStatus(msg);
        });

        const scanFrame = () => {
          if (!active) return;
          rafId = requestAnimationFrame(scanFrame);

          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;

          const w = Math.min(720, video.videoWidth);
          const h = Math.round((video.videoHeight / video.videoWidth) * w);
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;

          ctx.drawImage(video, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const code = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });

          if (code?.data) {
            if (onPairBc2Session) {
              const paired = parseBc2PairUri(code.data);
              if (paired.ok) {
                active = false;
                idleHintTimer?.clear();
                onPairBc2Session(paired.session);
                onClose();
                return;
              }
            }
            const decoded = decodeManifestPayload(code.data);
            if (decoded.ok) {
              active = false;
              idleHintTimer?.clear();
              onLoadManifest(decoded.manifest);
              onClose();
            } else {
              setScanStatus(decoded.error);
              idleHintTimer?.reset();
            }
          }
        };

        rafId = requestAnimationFrame(scanFrame);
      },
    });

    return () => {
      active = false;
      idleHintTimer?.clear();
      cancelAnimationFrame(rafId);
      controller.cancel();
    };
  }, [isOpen, tab, onClose, onLoadManifest, onPairBc2Session]);

  if (!isOpen) return null;

  const runPasteImport = () => {
    if (isImporting) return;
    setIsImporting(true);
    try {
      if (onPairBc2Session) {
        const paired = parseBc2PairUri(pasteInput);
        if (paired.ok) {
          setPasteError(null);
          onPairBc2Session(paired.session);
          onClose();
          return;
        }
      }
      const res = decodeManifestPayload(pasteInput);
      if (res.ok) {
        setPasteError(null);
        onLoadManifest(res.manifest);
        onClose();
      } else {
        setPasteError(res.error);
      }
    } finally {
      setIsImporting(false);
    }
  };

  const handlePasteImport = (e: React.FormEvent) => {
    e.preventDefault();
    runPasteImport();
  };

  const handleCopySpec = (pack: QRShootManifest) => {
    const uri = encodeManifestForQR(pack, window.location.origin);
    navigator.clipboard?.writeText(uri).catch(() => {});
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-[#262624] bg-[#141414] p-6 text-[#F5F3EF] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-[#32322F] sm:hidden" />

        <div className="pointer-events-none relative z-0 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-2xl font-normal">Connect a Shoot</h2>
            <p className="mt-1 text-xs text-[#9E9A93]">
              Paste a studio link or scan its QR
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR loader"
            className="pointer-events-auto relative z-10 flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#1C1C1B] hover:text-[#F5F3EF]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Interactive Mode Switcher */}
        <div
          role="tablist"
          aria-label="Load shoot pack"
          className="relative z-10 mt-5 grid grid-cols-2 gap-1 rounded-xl border border-[#262624] bg-[#0A0A0A] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'manifest'}
            onClick={() => setTab('manifest')}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'manifest' ? 'bg-[#1C1C1B] text-[#F5F3EF]' : 'text-[#9E9A93] hover:text-[#F5F3EF]'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>Paste Link</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'scan'}
            onClick={() => setTab('scan')}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              tab === 'scan' ? 'bg-[#1C1C1B] text-[#F5F3EF]' : 'text-[#9E9A93] hover:text-[#F5F3EF]'
            }`}
          >
            <ScanLine className="h-3.5 w-3.5" />
            <span>Scan QR</span>
          </button>
        </div>

        {/* Tab 1 (default): Paste Link / Code / Raw JSON */}
        {tab === 'manifest' && (
          <form onSubmit={handlePasteImport} noValidate className="relative z-10 mt-5 space-y-3">
            <label htmlFor="cadre-manifest-input" className="block text-xs font-medium text-[#F5F3EF]">
              Studio invite link
            </label>
            {rawJsonMode ? (
              <textarea
                id="cadre-manifest-input"
                rows={5}
                value={pasteInput}
                onChange={(e) => {
                  setPasteInput(e.target.value);
                  setPasteError(null);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    runPasteImport();
                  }
                }}
                placeholder='{ "schemaVersion": … }'
                className="w-full rounded-xl border-[1.5px] border-[#55524D] bg-[#0A0A0A] p-3 font-mono text-xs text-[#F5F3EF] placeholder:text-[#78746D] focus:border-[#F5F3EF] focus:outline-none focus:ring-2 focus:ring-[#F5F3EF]/40"
              />
            ) : (
              <input
                id="cadre-manifest-input"
                type="url"
                inputMode="url"
                enterKeyHint="go"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={pasteInput}
                onChange={(e) => {
                  setPasteInput(e.target.value);
                  setPasteError(null);
                }}
                placeholder="cadre://connect#…"
                className="min-h-[48px] w-full rounded-xl border-[1.5px] border-[#55524D] bg-[#0A0A0A] px-3 font-mono text-xs text-[#F5F3EF] placeholder:text-[#78746D] focus:border-[#F5F3EF] focus:outline-none focus:ring-2 focus:ring-[#F5F3EF]/40"
              />
            )}
            <p className="text-xs text-[#9E9A93]">
              Accepts studio invite links (v2) and shoot pack links.
            </p>
            {pasteError && (
              <p role="alert" className="text-xs text-[#E03E2D]">
                {pasteError}
              </p>
            )}
            <div className="block">
              <button
                type="submit"
                disabled={isImporting}
                className="min-h-[48px] w-full rounded-xl bg-[#E03E2D] px-5 text-sm font-semibold text-[#F5F3EF] transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {isImporting ? 'Importing…' : 'Import Shoot'}
              </button>
            </div>
            <details className="pt-1 text-xs text-[#9E9A93]">
              <summary className="cursor-pointer select-none py-1.5 hover:text-[#F5F3EF]">
                Other ways to load
              </summary>
              <div className="mt-2 space-y-2 border-l border-[#262624] pl-3">
                <button
                  type="button"
                  onClick={() => {
                    setRawJsonMode((v) => !v);
                    setPasteError(null);
                  }}
                  className="block min-h-[36px] text-left text-xs text-[#9E9A93] hover:text-[#F5F3EF]"
                >
                  {rawJsonMode ? 'Paste link instead' : 'Paste raw JSON instead'}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('packs')}
                  className="inline-flex min-h-[36px] items-center gap-1.5 text-xs text-[#9E9A93] hover:text-[#F5F3EF]"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  <span>Open Sample Packs</span>
                </button>
                <details className="text-xs text-[#9E9A93]">
                  <summary className="cursor-pointer select-none py-1 hover:text-[#F5F3EF]">
                    Developer: insert example schema
                  </summary>
                  <button
                    type="button"
                    onClick={() => {
                      setRawJsonMode(true);
                      setPasteInput(JSON.stringify(SAMPLE_SHOOT_PACKS[0], null, 2));
                      setPasteError(null);
                    }}
                    className="mt-1.5 min-h-[36px] rounded-lg border border-[#262624] bg-[#0A0A0A] px-3 text-xs text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                  >
                    Insert Example Schema
                  </button>
                </details>
              </div>
            </details>
          </form>
        )}

        {/* Tab 2: Live Camera QR Scanner */}
        {tab === 'scan' && (
          <div className="relative z-10 mt-5">
            {scanError ? (
              <div className="rounded-xl border border-[#262624] bg-[#0E0E0D] p-5 text-center">
                <p className="text-sm text-[#F5F3EF]">{scanError}</p>
                <div className="mt-4 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('manifest')}
                    className="min-h-[44px] rounded-xl bg-[#E03E2D] px-4 text-xs font-semibold text-[#F5F3EF] whitespace-nowrap"
                  >
                    Paste Link
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('packs')}
                    className="min-h-[44px] rounded-xl border border-[#262624] bg-[#1C1C1B] px-4 text-xs font-medium text-[#F5F3EF] whitespace-nowrap"
                  >
                    Open Sample Packs
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative overflow-hidden rounded-2xl border border-[#262624] bg-[#0A0A0A]">
                {getNativeCameraBridge().isAvailable() ? (
                  <canvas ref={canvasRef} className="aspect-square w-full object-cover" />
                ) : (
                  <>
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      className="aspect-square w-full object-cover"
                    />
                    <canvas ref={canvasRef} className="hidden" />
                  </>
                )}
                {/* Rangefinder QR targeting brackets */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative h-52 w-52">
                    <span className="absolute left-0 top-0 h-6 w-6 border-l-2 border-t-2 border-[#F5F3EF]" />
                    <span className="absolute right-0 top-0 h-6 w-6 border-r-2 border-t-2 border-[#F5F3EF]" />
                    <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-[#F5F3EF]" />
                    <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-[#F5F3EF]" />
                  </div>
                </div>
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-4 text-center">
                  <p aria-live="polite" className="text-xs text-[#F5F3EF]">{scanStatus}</p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Secondary View: Curated Sample Shoot Packs + Test QR Code Preview */}
        {tab === 'packs' && (
          <div className="relative z-10 mt-5 space-y-3">
            {!previewPack && (
              <button
                type="button"
                onClick={() => setTab('manifest')}
                className="min-h-[36px] text-xs text-[#9E9A93] hover:text-[#F5F3EF]"
              >
                ‹ Back to Paste Link
              </button>
            )}
            {previewPack ? (
              <div className="rounded-2xl border border-[#262624] bg-[#0E0E0D] p-5 text-center">
                <p className="font-mono text-xs text-[#9E9A93]">Scannable Test QR · {previewPack.sourceLabel}</p>
                <h3 className="mt-1 font-display text-xl text-[#F5F3EF]">{previewPack.shootTitle}</h3>
                {previewQrDataUrl && (
                  <img
                    src={previewQrDataUrl}
                    alt={`QR code for ${previewPack.shootTitle}`}
                    className="mx-auto mt-4 h-48 w-48 rounded-xl bg-[#F5F3EF] p-2"
                  />
                )}
                <p className="mt-3 text-xs text-[#9E9A93]">
                  Scan this from another phone to test instant QR handoff, or load it directly on this device.
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onLoadManifest(previewPack);
                      onClose();
                    }}
                    className="min-h-[44px] rounded-xl bg-[#E03E2D] px-4 text-xs font-semibold text-[#F5F3EF] whitespace-nowrap"
                  >
                    Load Into Camera
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopySpec(previewPack)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#262624] bg-[#1C1C1B] px-3.5 text-xs font-medium text-[#F5F3EF] whitespace-nowrap"
                  >
                    {copiedUri ? <Check className="h-3.5 w-3.5 text-[#10B981]" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedUri ? 'Link Copied' : 'Copy Shoot URI'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewPack(null)}
                    className="min-h-[44px] rounded-xl px-3 text-xs text-[#9E9A93] hover:text-[#F5F3EF] whitespace-nowrap"
                  >
                    Back
                  </button>
                </div>
              </div>
            ) : (
              SAMPLE_SHOOT_PACKS.map((pack) => {
                const isActive = pack.id === activePackId;
                return (
                  <div
                    key={pack.id}
                    className={`flex items-center gap-3.5 rounded-xl border p-3 transition-colors ${
                      isActive ? 'border-[#E03E2D]/60 bg-[#1C1C1B]' : 'border-[#262624] bg-[#0E0E0D]'
                    }`}
                  >
                    {pack.shots[0]?.referenceImage && (
                      <img
                        src={pack.shots[0].referenceImage}
                        alt={pack.shootTitle}
                        referrerPolicy="no-referrer"
                        className="h-16 w-12 shrink-0 rounded-lg object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-base text-[#F5F3EF]">{pack.shootTitle}</p>
                      <p className="mt-0.5 truncate text-xs text-[#9E9A93]">
                        {pack.sourceLabel} · {pack.shots.length} shots
                      </p>
                      <div className="mt-2 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            onLoadManifest(pack);
                            onClose();
                          }}
                          className="text-xs font-semibold text-[#E03E2D] hover:underline whitespace-nowrap"
                        >
                          {isActive ? 'Reload Shoot' : 'Load Shoot'}
                        </button>
                        <span className="text-[#262624]" aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => setPreviewPack(pack)}
                          className="text-xs text-[#9E9A93] hover:text-[#F5F3EF] whitespace-nowrap"
                        >
                          Show QR Code
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
