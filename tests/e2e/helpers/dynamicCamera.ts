import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

const FIXTURE_IMAGES_DIR = path.resolve(import.meta.dirname, '../fixtures/images');
const DEFAULT_FIXTURE_VIDEOS_DIR = path.resolve(import.meta.dirname, '../fixtures/videos');

export function loadFixtureDataUrl(filename: string): string {
  const fullPath = path.join(FIXTURE_IMAGES_DIR, filename);
  const ext = path.extname(filename).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  const b64 = fs.readFileSync(fullPath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

export interface DynamicFeedOptions {
  width?: number;
  height?: number;
  fps?: number;
  filter?: string;
  loop?: boolean;
  playbackRate?: number;
  startTimeSec?: number;
}

export interface CadreVideoState {
  src: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
}

declare global {
  interface Window {
    __cadreFeed?: {
      setImageDataUrl: (dataUrl: string, opts?: DynamicFeedOptions) => Promise<void>;
      setSolidColor: (color: string, opts?: DynamicFeedOptions) => void;
      setVideoUrl: (url: string, opts?: DynamicFeedOptions) => Promise<void>;
      seekVideo: (timeSec: number) => Promise<void>;
      pauseVideo: () => void;
      playVideo: () => Promise<void>;
      getVideoState: () => CadreVideoState;
      getGetUserMediaCalls: () => Array<{
        video?: MediaTrackConstraints | boolean;
        audio?: MediaTrackConstraints | boolean;
      }>;
    };
  }
}

function readFileRange(filePath: string, start: number, length: number): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const bytesRead = fs.readSync(fd, buffer, totalRead, length - totalRead, start + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return totalRead === length ? buffer : buffer.subarray(0, totalRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Intercepts host-agnostic `**\/__cadre_videos__/*` requests and serves local `.mp4`
 * fixtures with full HTTP Range (`200`, `206`, `416`) and same-origin canvas-safe headers.
 */
export async function installDynamicVideoRoute(page: Page, videosDir?: string): Promise<void> {
  const targetDir = videosDir ?? process.env.CADRE_E2E_VIDEO_DIR ?? DEFAULT_FIXTURE_VIDEOS_DIR;
  const resolvedRoot = path.resolve(targetDir);

  await page.route('**/__cadre_videos__/**', async (route) => {
    const request = route.request();
    const method = request.method().toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      await route.fulfill({
        status: 405,
        contentType: 'text/plain',
        body: 'Method Not Allowed',
      });
      return;
    }

    let reqPathname: string;
    try {
      reqPathname = new URL(request.url()).pathname;
    } catch {
      await route.fulfill({ status: 400, contentType: 'text/plain', body: 'Invalid URL' });
      return;
    }

    const marker = '/__cadre_videos__/';
    const markerIdx = reqPathname.indexOf(marker);
    if (markerIdx === -1) {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
      return;
    }

    const rawRel = reqPathname.slice(markerIdx + marker.length);
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      await route.fulfill({ status: 400, contentType: 'text/plain', body: 'Malformed path' });
      return;
    }

    if (
      !decodedRel ||
      decodedRel.includes('\0') ||
      decodedRel.includes('\\') ||
      path.isAbsolute(decodedRel) ||
      decodedRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
    ) {
      await route.fulfill({ status: 403, contentType: 'text/plain', body: 'Forbidden path' });
      return;
    }

    const candidatePath = path.resolve(resolvedRoot, decodedRel);
    if (!candidatePath.startsWith(resolvedRoot + path.sep)) {
      await route.fulfill({ status: 403, contentType: 'text/plain', body: 'Path escapes videosDir' });
      return;
    }

    if (path.extname(candidatePath).toLowerCase() !== '.mp4') {
      await route.fulfill({ status: 403, contentType: 'text/plain', body: 'Only .mp4 files allowed' });
      return;
    }

    let realRoot: string;
    let realFile: string;
    let stat: fs.Stats;
    try {
      realRoot = fs.realpathSync(resolvedRoot);
      realFile = fs.realpathSync(candidatePath);
      if (!realFile.startsWith(realRoot + path.sep)) {
        await route.fulfill({ status: 403, contentType: 'text/plain', body: 'Symlink escapes videosDir' });
        return;
      }
      stat = fs.statSync(realFile);
      if (!stat.isFile()) {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not a file' });
        return;
      }
    } catch {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Video fixture not found' });
      return;
    }

    const total = stat.size;
    const baseHeaders: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Access-Control-Allow-Origin': '*',
    };

    const rangeHeader = request.headers()['range'];
    if (!rangeHeader) {
      await route.fulfill({
        status: 200,
        headers: {
          ...baseHeaders,
          'Content-Length': String(total),
        },
        body: method === 'HEAD' ? Buffer.alloc(0) : fs.readFileSync(realFile),
      });
      return;
    }

    const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!rangeMatch || (rangeMatch[1] === '' && rangeMatch[2] === '') || total === 0) {
      await route.fulfill({
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${total}`,
          'Content-Length': '0',
        },
        body: Buffer.alloc(0),
      });
      return;
    }

    let start: number;
    let end: number;
    if (rangeMatch[1] === '') {
      const suffixLength = Number(rangeMatch[2]);
      if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
        await route.fulfill({
          status: 416,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes */${total}`,
            'Content-Length': '0',
          },
          body: Buffer.alloc(0),
        });
        return;
      }
      start = Math.max(0, total - suffixLength);
      end = total - 1;
    } else {
      start = Number(rangeMatch[1]);
      end = rangeMatch[2] === '' ? total - 1 : Math.min(Number(rangeMatch[2]), total - 1);
    }

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= total ||
      start > end
    ) {
      await route.fulfill({
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${total}`,
          'Content-Length': '0',
        },
        body: Buffer.alloc(0),
      });
      return;
    }

    const chunkLength = end - start + 1;
    const body = method === 'HEAD' ? Buffer.alloc(0) : readFileRange(realFile, start, chunkLength);
    await route.fulfill({
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(chunkLength),
      },
      body,
    });
  });
}

/**
 * Convenience helper to load and play a fixture `.mp4` served by `installDynamicVideoRoute`.
 */
export async function playFixtureVideo(
  page: Page,
  filename: string,
  opts?: DynamicFeedOptions
): Promise<void> {
  const cleanName = filename.replace(/^\/+/, '');
  const encodedPath = cleanName
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const videoUrl = `/__cadre_videos__/${encodedPath}`;
  await page.evaluate(
    async ({ url, options }) => {
      if (!window.__cadreFeed) {
        throw new Error('window.__cadreFeed is not installed; call installDynamicCameraFeed first');
      }
      await window.__cadreFeed.setVideoUrl(url, options);
    },
    { url: videoUrl, options: opts }
  );
}

/**
 * Installs an initScript shimming `navigator.mediaDevices.getUserMedia` with a
 * live `<canvas>.captureStream()` feed controllable via `window.__cadreFeed`.
 */
export async function installDynamicCameraFeed(
  page: Page,
  initialDataUrl?: string,
  initialOpts: DynamicFeedOptions = {}
): Promise<void> {
  await page.addInitScript(
    ({ seedDataUrl, seedOpts }) => {
      const calls: Array<{
        video?: MediaTrackConstraints | boolean;
        audio?: MediaTrackConstraints | boolean;
      }> = [];

      const canvas = document.createElement('canvas');
      canvas.width = seedOpts.width ?? 1080;
      canvas.height = seedOpts.height ?? 1440;
      const ctx = canvas.getContext('2d');

      let activeMode: 'solid' | 'image' | 'video' = 'solid';
      let currentImage: HTMLImageElement | null = null;
      let videoEl: HTMLVideoElement | null = null;
      let videoLoadSeq = 0;
      let currentFilter = seedOpts.filter ?? 'none';
      let solidColor = '#808080';
      let tickCounter = 0;

      const ensureVideo = (): HTMLVideoElement => {
        if (!videoEl) {
          videoEl = document.createElement('video');
          videoEl.muted = true;
          videoEl.playsInline = true;
          videoEl.preload = 'auto';
          videoEl.crossOrigin = 'anonymous';
        }
        return videoEl;
      };

      const drawAspectPreserved = (
        source: CanvasImageSource,
        srcWidth: number,
        srcHeight: number,
        dstWidth: number,
        dstHeight: number
      ) => {
        if (!ctx || srcWidth <= 0 || srcHeight <= 0) return;
        const srcAspect = srcWidth / srcHeight;
        const dstAspect = dstWidth / dstHeight;
        if (
          (srcWidth === dstWidth && srcHeight === dstHeight) ||
          Math.abs(srcAspect - dstAspect) < 0.005
        ) {
          ctx.drawImage(source, 0, 0, dstWidth, dstHeight);
          return;
        }
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, dstWidth, dstHeight);
        const scale = Math.min(dstWidth / srcWidth, dstHeight / srcHeight);
        const drawW = srcWidth * scale;
        const drawH = srcHeight * scale;
        const drawX = (dstWidth - drawW) / 2;
        const drawY = (dstHeight - drawH) / 2;
        ctx.drawImage(source, drawX, drawY, drawW, drawH);
      };

      const drawCurrentScene = () => {
        if (!ctx) return;
        const w = canvas.width;
        const h = canvas.height;
        ctx.save();
        ctx.filter = currentFilter;
        if (
          activeMode === 'video' &&
          videoEl &&
          videoEl.hasAttribute('src') &&
          videoEl.readyState >= 2 &&
          videoEl.videoWidth > 0 &&
          videoEl.videoHeight > 0
        ) {
          drawAspectPreserved(videoEl, videoEl.videoWidth, videoEl.videoHeight, w, h);
        } else if (
          activeMode === 'image' &&
          currentImage &&
          currentImage.complete &&
          currentImage.naturalWidth > 0
        ) {
          ctx.drawImage(currentImage, 0, 0, w, h);
        } else {
          ctx.fillStyle = solidColor;
          ctx.fillRect(0, 0, w, h);
        }
        ctx.restore();

        // Toggle 2x2 corner pixel so captureStream emits new frames and advances video.currentTime
        // even when video playback is paused or video.ended is true.
        tickCounter = (tickCounter + 1) % 2;
        ctx.fillStyle = tickCounter === 0 ? 'rgba(128,128,128,0.02)' : 'rgba(132,132,132,0.02)';
        ctx.fillRect(w - 2, h - 2, 2, 2);
      };

      let currentFps = Math.max(5, seedOpts.fps ?? 15);
      let drawIntervalId = window.setInterval(drawCurrentScene, Math.round(1000 / currentFps));

      const updateDrawFps = (nextFps?: number) => {
        if (typeof nextFps !== 'number' || !Number.isFinite(nextFps)) return;
        const clamped = Math.max(5, nextFps);
        if (clamped !== currentFps) {
          currentFps = clamped;
          window.clearInterval(drawIntervalId);
          drawIntervalId = window.setInterval(drawCurrentScene, Math.round(1000 / currentFps));
        }
      };

      const stopVideoPlayback = () => {
        videoLoadSeq += 1;
        if (activeMode === 'video') {
          activeMode = currentImage ? 'image' : 'solid';
        }
        if (videoEl) {
          videoEl.pause();
          videoEl.removeAttribute('src');
          videoEl.load();
        }
      };

      const loadImage = (dataUrl: string, opts: DynamicFeedOptions = {}): Promise<void> => {
        stopVideoPlayback();
        const seq = videoLoadSeq;
        return new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            if (seq !== videoLoadSeq) {
              resolve();
              return;
            }
            updateDrawFps(opts.fps);
            if (opts.width) canvas.width = opts.width;
            if (opts.height) canvas.height = opts.height;
            currentFilter = opts.filter ?? 'none';
            currentImage = img;
            activeMode = 'image';
            drawCurrentScene();
            resolve();
          };
          img.onerror = () => reject(new Error('Failed to decode synthetic feed image'));
          img.src = dataUrl;
        });
      };

      const seekVideoElement = (vid: HTMLVideoElement, timeSec: number): Promise<void> => {
        const clampedTarget = Math.max(
          0,
          Number.isFinite(vid.duration) && vid.duration > 0
            ? Math.min(timeSec, vid.duration)
            : timeSec
        );
        if (Math.abs(vid.currentTime - clampedTarget) <= 0.001 && vid.readyState >= 2) {
          return Promise.resolve();
        }
        return new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            vid.removeEventListener('seeked', onSeeked);
            vid.removeEventListener('error', onError);
          };
          const onSeeked = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          };
          const onError = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(`Failed to seek synthetic video to ${clampedTarget}s`));
          };
          vid.addEventListener('seeked', onSeeked);
          vid.addEventListener('error', onError);
          vid.currentTime = clampedTarget;
        });
      };

      const loadVideo = async (url: string, opts: DynamicFeedOptions = {}): Promise<void> => {
        const seq = ++videoLoadSeq;
        const vid = ensureVideo();
        vid.pause();
        updateDrawFps(opts.fps);

        const targetLoop = opts.loop ?? false;
        const targetRate =
          typeof opts.playbackRate === 'number' &&
          Number.isFinite(opts.playbackRate) &&
          opts.playbackRate > 0
            ? opts.playbackRate
            : 1;
        const startTimeSec =
          typeof opts.startTimeSec === 'number' &&
          Number.isFinite(opts.startTimeSec) &&
          opts.startTimeSec >= 0
            ? opts.startTimeSec
            : 0;

        vid.loop = targetLoop;
        vid.defaultPlaybackRate = targetRate;
        vid.playbackRate = targetRate;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            vid.removeEventListener('loadeddata', onReady);
            vid.removeEventListener('canplay', onReady);
            vid.removeEventListener('error', onError);
          };
          const onReady = () => {
            if (settled) return;
            if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
              settled = true;
              cleanup();
              resolve();
            }
          };
          const onError = () => {
            if (settled) return;
            settled = true;
            cleanup();
            const mediaErr = vid.error;
            reject(
              new Error(
                `Failed to load synthetic video (${url}): code=${mediaErr?.code ?? 'unknown'} ${mediaErr?.message ?? ''}`.trim()
              )
            );
          };
          vid.addEventListener('loadeddata', onReady);
          vid.addEventListener('canplay', onReady);
          vid.addEventListener('error', onError);
          vid.src = url;
          vid.load();
          onReady();
        });

        if (seq !== videoLoadSeq) return;

        if (startTimeSec > 0) {
          await seekVideoElement(vid, startTimeSec);
        }

        if (seq !== videoLoadSeq) return;

        const vw = vid.videoWidth;
        const vh = vid.videoHeight;
        if (opts.width && opts.height) {
          canvas.width = opts.width;
          canvas.height = opts.height;
        } else if (opts.width) {
          canvas.width = opts.width;
          canvas.height = Math.max(1, Math.round((opts.width * vh) / vw));
        } else if (opts.height) {
          canvas.height = opts.height;
          canvas.width = Math.max(1, Math.round((opts.height * vw) / vh));
        } else {
          canvas.width = vw;
          canvas.height = vh;
        }

        currentFilter = opts.filter ?? 'none';
        currentImage = null;
        activeMode = 'video';
        vid.loop = targetLoop;
        vid.playbackRate = targetRate;

        const firstFramePromise = new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const rvfc = (
            vid as HTMLVideoElement & {
              requestVideoFrameCallback?: (cb: () => void) => number;
            }
          ).requestVideoFrameCallback;
          if (typeof rvfc === 'function') {
            rvfc.call(vid, finish);
            window.setTimeout(finish, 300);
          } else {
            window.requestAnimationFrame(() => finish());
          }
        });

        await vid.play();
        if (seq !== videoLoadSeq) return;
        await firstFramePromise;
        if (seq !== videoLoadSeq) return;

        drawCurrentScene();
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      };

      if (seedDataUrl) {
        void loadImage(seedDataUrl, seedOpts);
      } else {
        drawCurrentScene();
      }

      window.__cadreFeed = {
        setImageDataUrl: (dataUrl: string, opts?: DynamicFeedOptions) => loadImage(dataUrl, opts),
        setSolidColor: (color: string, opts: DynamicFeedOptions = {}) => {
          stopVideoPlayback();
          updateDrawFps(opts.fps);
          if (opts.width) canvas.width = opts.width;
          if (opts.height) canvas.height = opts.height;
          currentFilter = opts.filter ?? 'none';
          currentImage = null;
          activeMode = 'solid';
          solidColor = color;
          drawCurrentScene();
        },
        setVideoUrl: (url: string, opts?: DynamicFeedOptions) => loadVideo(url, opts),
        seekVideo: async (timeSec: number) => {
          if (!videoEl || !videoEl.src) {
            throw new Error('No active synthetic video loaded');
          }
          await seekVideoElement(videoEl, timeSec);
          drawCurrentScene();
        },
        pauseVideo: () => {
          if (videoEl) {
            videoEl.pause();
          }
        },
        playVideo: async () => {
          if (!videoEl || !videoEl.src) {
            throw new Error('No active synthetic video loaded');
          }
          activeMode = 'video';
          await videoEl.play();
          drawCurrentScene();
        },
        getVideoState: () => {
          const hasSrc = Boolean(videoEl?.hasAttribute('src'));
          return {
            src: hasSrc ? videoEl?.currentSrc || videoEl?.src || '' : '',
            currentTime: hasSrc ? (videoEl?.currentTime ?? 0) : 0,
            duration:
              hasSrc && Number.isFinite(videoEl?.duration ?? NaN) ? (videoEl?.duration ?? 0) : 0,
            paused: hasSrc ? (videoEl?.paused ?? true) : true,
            ended: hasSrc ? (videoEl?.ended ?? false) : false,
            readyState: hasSrc ? (videoEl?.readyState ?? 0) : 0,
            videoWidth: hasSrc ? (videoEl?.videoWidth ?? 0) : 0,
            videoHeight: hasSrc ? (videoEl?.videoHeight ?? 0) : 0,
          };
        },
        getGetUserMediaCalls: () => calls.slice(),
      };

      const getUserMediaMock = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
        calls.push({
          video: constraints?.video as MediaTrackConstraints | boolean | undefined,
          audio: constraints?.audio as MediaTrackConstraints | boolean | undefined,
        });
        drawCurrentScene();
        const captureStreamFn = (
          canvas as HTMLCanvasElement & { captureStream?: (frameRate?: number) => MediaStream }
        ).captureStream;
        if (typeof captureStreamFn !== 'function') {
          throw new Error('canvas.captureStream is unavailable');
        }
        return captureStreamFn.call(canvas, currentFps);
      };

      const fakeMediaDevices: Partial<MediaDevices> = {
        getUserMedia: getUserMediaMock,
        enumerateDevices: async () => [
          {
            deviceId: 'cadre-e2e-rear',
            groupId: 'cadre-e2e-group',
            kind: 'videoinput',
            label: 'Cadre Virtual Rear Camera',
            toJSON: () => ({}),
          } as MediaDeviceInfo,
        ],
        getSupportedConstraints: () => ({
          facingMode: true,
          width: true,
          height: true,
          zoom: true,
        }),
      };

      if (navigator.mediaDevices) {
        try {
          Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
            configurable: true,
            value: getUserMediaMock,
          });
          Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
            configurable: true,
            value: fakeMediaDevices.enumerateDevices,
          });
        } catch {
          Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: fakeMediaDevices,
          });
        }
      } else {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: fakeMediaDevices,
        });
      }
    },
    { seedDataUrl: initialDataUrl ?? null, seedOpts: initialOpts }
  );
}
