import { describe, expect, it, vi } from 'vitest';
import {
  applyTrackLensMode,
  captureHighResPhoto,
  computeCenteredDigitalZoomRect,
  computeFullBleedAspectCropRect,
  computeInferenceDimensions,
  createCaptureMutex,
  generateThumbnailBlob,
  getHighResStreamConstraints,
  runSequentialBurst,
  type CaptureCanvasLike,
  type CapturePipelineDeps,
  type ImageBitmapLike,
  type ImageCaptureConstructor,
  type ImageCaptureLike,
  type TrackLensCapable,
} from './capturePipeline';

function createMockCanvasFactory(recordedDraws: Array<{
  canvasW: number;
  canvasH: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  quality?: number;
}> = []): CapturePipelineDeps['createCanvasFn'] {
  return (width: number, height: number): CaptureCanvasLike => {
    const canvas: CaptureCanvasLike = {
      width,
      height,
      getContext: () => ({
        fillStyle: '#000000',
        fillRect: () => {},
        drawImage: (_img, sx, sy, sw, sh, dx, dy, dw, dh) => {
          recordedDraws.push({
            canvasW: canvas.width,
            canvasH: canvas.height,
            sx,
            sy,
            sw,
            sh,
            dx,
            dy,
            dw,
            dh,
          });
        },
      }),
      toBlob: (cb, type = 'image/jpeg', quality) => {
        const last = recordedDraws[recordedDraws.length - 1];
        if (last) last.quality = quality;
        cb(new Blob([`mock-${canvas.width}x${canvas.height}`], { type }));
      },
    };
    return canvas;
  };
}

describe('capturePipeline', () => {
  describe('computeFullBleedAspectCropRect', () => {
    it('crops 100% of the limiting dimension for 3:4, 4:5, and 9:16 (>= 4.0 MP on 12 MP sensor)', () => {
      // Landscape 12 MP sensor (4032 x 3024) cropped to 3:4 portrait -> 2268 x 3024 = 6.858 MP
      const crop34FromLandscape = computeFullBleedAspectCropRect(4032, 3024, '3:4');
      expect(crop34FromLandscape).toEqual({ x: 882, y: 0, width: 2268, height: 3024 });
      expect((crop34FromLandscape.width * crop34FromLandscape.height) / 1_000_000).toBeGreaterThanOrEqual(4.0);

      // Portrait 12 MP sensor (3024 x 4032) cropped to 4:5 -> 3024 x 3780 = 11.43 MP
      const crop45FromPortrait = computeFullBleedAspectCropRect(3024, 4032, '4:5');
      expect(crop45FromPortrait).toEqual({ x: 0, y: 126, width: 3024, height: 3780 });
      expect((crop45FromPortrait.width * crop45FromPortrait.height) / 1_000_000).toBeGreaterThanOrEqual(4.0);

      // Portrait 12 MP sensor (3024 x 4032) cropped to 9:16 -> 2268 x 4032 = 9.14 MP
      const crop916FromPortrait = computeFullBleedAspectCropRect(3024, 4032, '9:16');
      expect(crop916FromPortrait).toEqual({ x: 378, y: 0, width: 2268, height: 4032 });
      expect((crop916FromPortrait.width * crop916FromPortrait.height) / 1_000_000).toBeGreaterThanOrEqual(4.0);
    });

    it('applies centered 0.5x crop when zoomCropFactor is 2', () => {
      const crop2x = computeFullBleedAspectCropRect(3024, 4032, '3:4', 2);
      expect(crop2x).toEqual({ x: 756, y: 1008, width: 1512, height: 2016 });
      const mp = (crop2x.width * crop2x.height) / 1_000_000;
      expect(mp).toBeGreaterThanOrEqual(2.174);
    });

    it('clamps invalid zero dimensions safely', () => {
      expect(computeFullBleedAspectCropRect(0, 0, '3:4')).toEqual({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      });
    });
  });

  describe('computeCenteredDigitalZoomRect', () => {
    it('crops centered 0.5x region preserving source sensor orientation', () => {
      expect(computeCenteredDigitalZoomRect(960, 1280, 2)).toEqual({
        x: 240,
        y: 320,
        width: 480,
        height: 640,
      });
      expect(computeCenteredDigitalZoomRect(3024, 4032, 2)).toEqual({
        x: 756,
        y: 1008,
        width: 1512,
        height: 2016,
      });
      expect(computeCenteredDigitalZoomRect(0, 0, 2)).toEqual({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      });
    });
  });

  describe('getHighResStreamConstraints', () => {
    it('requests 4032x3024 ideal constraints without exact bounds', () => {
      const constraints = getHighResStreamConstraints('environment');
      expect(constraints.audio).toBe(false);
      expect(constraints.video).toEqual({
        facingMode: { ideal: 'environment' },
        width: { ideal: 4032 },
        height: { ideal: 3024 },
      });
      expect(JSON.stringify(constraints)).not.toContain('exact');
    });
  });

  describe('applyTrackLensMode', () => {
    it('applies hardware zoom when capabilities.zoom.max >= 2', async () => {
      const applyConstraints = vi.fn().mockResolvedValue(undefined);
      const track: TrackLensCapable = {
        getCapabilities: () => ({ zoom: { min: 0.5, max: 6, step: 0.1 } }) as MediaTrackCapabilities,
        applyConstraints,
      };

      const res2x = await applyTrackLensMode(track, '2x');
      expect(res2x).toEqual({ appliedMode: 'hardware-zoom', zoomFactor: 2 });
      expect(applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 2 }] });

      // Switching back to 1x clamps at >= 1 (never selects 0.5x ultrawide)
      const res1x = await applyTrackLensMode(track, '1x');
      expect(res1x).toEqual({ appliedMode: 'native-1x', zoomFactor: 1 });
      expect(applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ zoom: 1 }] });
    });

    it('falls back to digital-crop when zoom capability is missing or applyConstraints rejects', async () => {
      const noZoomTrack: TrackLensCapable = {
        getCapabilities: () => ({}) as MediaTrackCapabilities,
        applyConstraints: vi.fn(),
      };
      expect(await applyTrackLensMode(noZoomTrack, '2x')).toEqual({
        appliedMode: 'digital-crop',
        zoomFactor: 2,
      });

      const rejectingTrack: TrackLensCapable = {
        getCapabilities: () => ({ zoom: { min: 1, max: 4 } }) as MediaTrackCapabilities,
        applyConstraints: vi.fn().mockRejectedValue(new DOMException('Rejected', 'NotSupportedError')),
      };
      expect(await applyTrackLensMode(rejectingTrack, '2x')).toEqual({
        appliedMode: 'digital-crop',
        zoomFactor: 2,
      });
    });
  });

  describe('computeInferenceDimensions', () => {
    it('downscales proportionally within 480x640 without upscaling smaller streams', () => {
      expect(computeInferenceDimensions(1080, 1920)).toEqual({ width: 360, height: 640 });
      expect(computeInferenceDimensions(3024, 4032)).toEqual({ width: 480, height: 640 });
      expect(computeInferenceDimensions(4032, 3024)).toEqual({ width: 480, height: 360 });
      expect(computeInferenceDimensions(320, 240)).toEqual({ width: 320, height: 240 });
      expect(computeInferenceDimensions(0, 1080)).toEqual({ width: 0, height: 0 });
    });
  });

  describe('captureHighResPhoto', () => {
    it('fast-paths matching 3:4 JPEG from ImageCapture.takePhoto(), closes bitmap, and meets >= 4.0 MP', async () => {
      const rawJpeg = new Blob(['raw-12mp-jpeg'], { type: 'image/jpeg' });
      const takePhoto = vi.fn().mockResolvedValue(rawJpeg);
      const MockImageCapture: ImageCaptureConstructor = class {
        getPhotoCapabilities = vi.fn().mockResolvedValue({
          imageWidth: { min: 640, max: 3024 },
          imageHeight: { min: 480, max: 4032 },
        });
        takePhoto = takePhoto;
      } as unknown as ImageCaptureConstructor;

      const bitmapClose = vi.fn();
      const createBitmap = vi.fn().mockResolvedValue({
        width: 3024,
        height: 4032,
        close: bitmapClose,
      } satisfies ImageBitmapLike);

      const draws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const track = { readyState: 'live' } as MediaStreamTrack;

      const result = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          lensMode: '1x',
          videoTrack: track,
          videoElement: { videoWidth: 1280, videoHeight: 1920 },
        },
        {
          ImageCaptureCtor: MockImageCapture,
          createImageBitmapFn: createBitmap,
          createCanvasFn: createMockCanvasFactory(draws),
        }
      );

      expect(takePhoto).toHaveBeenCalledWith({ imageWidth: 3024, imageHeight: 4032 });
      expect(createBitmap).toHaveBeenCalledWith(rawJpeg, { imageOrientation: 'from-image' });
      expect(bitmapClose).toHaveBeenCalledTimes(1);
      // Fast-path reuses the original JPEG Blob directly without 12 MP canvas re-encode
      expect(result.blob).toBe(rawJpeg);
      expect(result.thumbnailBlob).toBeInstanceOf(Blob);
      expect(result.width).toBe(3024);
      expect(result.height).toBe(4032);
      expect(result.megapixels).toBeCloseTo(12.193, 2);
      expect(result.meets4MpTarget).toBe(true);
      expect(result.captureSource).toBe('image-capture');
      // Only thumbnail canvas draw (360x480), zero full-res crop re-encode
      expect(draws).toHaveLength(1);
      expect(draws[0].canvasW).toBe(360);
      expect(draws[0].canvasH).toBe(480);
    });

    it('retries argumentless takePhoto() if takePhoto(settings) rejects before falling back', async () => {
      const fallbackJpeg = new Blob(['argless-jpeg'], { type: 'image/jpeg' });
      const takePhoto = vi
        .fn()
        .mockRejectedValueOnce(new DOMException('Bad photoSettings', 'InvalidStateError'))
        .mockResolvedValueOnce(fallbackJpeg);

      const MockImageCapture: ImageCaptureConstructor = class {
        getPhotoCapabilities = vi.fn().mockResolvedValue({
          imageWidth: { max: 4032 },
          imageHeight: { max: 3024 },
        });
        takePhoto = takePhoto;
      } as unknown as ImageCaptureConstructor;

      const createBitmap = vi.fn().mockResolvedValue({
        width: 4032,
        height: 3024,
        close: vi.fn(),
      } satisfies ImageBitmapLike);

      const draws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const result = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          lensMode: '1x',
          videoTrack: { readyState: 'live' } as MediaStreamTrack,
        },
        {
          ImageCaptureCtor: MockImageCapture,
          createImageBitmapFn: createBitmap,
          createCanvasFn: createMockCanvasFactory(draws),
        }
      );

      expect(takePhoto).toHaveBeenCalledTimes(2);
      expect(takePhoto.mock.calls[0][0]).toEqual({ imageWidth: 4032, imageHeight: 3024 });
      expect(takePhoto.mock.calls[1]).toEqual([]);
      expect(result.captureSource).toBe('image-capture');
      expect(result.blob).toBe(fallbackJpeg);
      expect(result.width).toBe(4032);
      expect(result.height).toBe(3024);
      expect(result.meets4MpTarget).toBe(true);
    });

    it('preserves full-sensor uncropped output and ignores digital-crop by default for BC2 uploads', async () => {
      const videoDraws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const res = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          lensMode: '2x',
          zoomMode: 'digital-crop',
          videoElement: { videoWidth: 2160, videoHeight: 3840 },
        },
        {
          ImageCaptureCtor: null,
          createCanvasFn: createMockCanvasFactory(videoDraws),
        }
      );

      expect(res.captureSource).toBe('video-canvas');
      expect(res.zoomMode).toBe('native-1x');
      expect(res.width).toBe(2160);
      expect(res.height).toBe(3840);
      expect(videoDraws[0].sw).toBe(2160);
      expect(videoDraws[0].sh).toBe(3840);

      // Source MP detail floor requires >= 2.31 MP on uncropped frames (not 1.50 MP post-crop)
      const belowDetailRes = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          videoElement: { videoWidth: 1080, videoHeight: 1920 }, // 2.0736 MP
          deferThumbnail: true,
        },
        {
          ImageCaptureCtor: null,
          createCanvasFn: createMockCanvasFactory(),
        }
      );
      expect(belowDetailRes.megapixels).toBeCloseTo(2.0736, 3);
      expect(belowDetailRes.meetsDetailFloor).toBe(false);
      expect(belowDetailRes.meetsFacelessSourceFloor).toBe(false);
      expect(belowDetailRes.meetsNativeHeroSourceFloor).toBe(false);
    });

    it('applies centered 2x digital crop preserving sensor orientation when allowDigitalZoomCrop=true and cropToAspect=false', async () => {
      // Video-canvas path on 960x1280 portrait stream with 4:3 shot directive (must stay 480x640 portrait, not flip 4:3)
      const videoDraws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const videoRes = await captureHighResPhoto(
        {
          aspectRatio: '4:3',
          lensMode: '2x',
          zoomMode: 'digital-crop',
          cropToAspect: false,
          allowDigitalZoomCrop: true,
          deferThumbnail: true,
          videoElement: { videoWidth: 960, videoHeight: 1280 },
        },
        {
          ImageCaptureCtor: null,
          createCanvasFn: createMockCanvasFactory(videoDraws),
        }
      );
      expect(videoRes.captureSource).toBe('video-canvas');
      expect(videoRes.zoomMode).toBe('digital-crop');
      expect(videoRes.width).toBe(480);
      expect(videoRes.height).toBe(640);
      expect(videoDraws[0]).toMatchObject({ sx: 240, sy: 320, sw: 480, sh: 640 });

      // ImageCapture path on 12 MP (3024x4032) sensor clears BC2 2.174 MP Hero Reframe floor
      const rawJpeg = new Blob(['raw-12mp-jpeg'], { type: 'image/jpeg' });
      const MockImageCapture: ImageCaptureConstructor = class {
        takePhoto = vi.fn().mockResolvedValue(rawJpeg);
      } as unknown as ImageCaptureConstructor;
      const icDraws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const icRes = await captureHighResPhoto(
        {
          aspectRatio: '4:3',
          lensMode: '2x',
          zoomMode: 'digital-crop',
          cropToAspect: false,
          allowDigitalZoomCrop: true,
          deferThumbnail: true,
          videoTrack: { readyState: 'live' } as MediaStreamTrack,
        },
        {
          ImageCaptureCtor: MockImageCapture,
          createImageBitmapFn: async () => ({ width: 3024, height: 4032, close: vi.fn() }),
          createCanvasFn: createMockCanvasFactory(icDraws),
        }
      );
      expect(icRes.captureSource).toBe('image-capture');
      expect(icRes.zoomMode).toBe('digital-crop');
      expect(icRes.width).toBe(1512);
      expect(icRes.height).toBe(2016);
      expect(icRes.meets2MpFloor).toBe(true);
      expect(icRes.meetsDetailFloor).toBe(true);
      expect(icDraws[0]).toMatchObject({ sx: 756, sy: 1008, sw: 1512, sh: 2016 });
    });

    it('falls back to plain createImageBitmap(blob) when imageOrientation option throws', async () => {
      const rawJpeg = new Blob(['exif-jpeg'], { type: 'image/jpeg' });
      const MockImageCapture: ImageCaptureConstructor = class implements ImageCaptureLike {
        async takePhoto() {
          return rawJpeg;
        }
      } as unknown as ImageCaptureConstructor;

      const close = vi.fn();
      const createBitmap = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Unsupported imageOrientation'))
        .mockResolvedValueOnce({ width: 3024, height: 4032, close });

      const result = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          deferThumbnail: true,
          videoTrack: { readyState: 'live' } as MediaStreamTrack,
        },
        {
          ImageCaptureCtor: MockImageCapture,
          createImageBitmapFn: createBitmap,
          createCanvasFn: createMockCanvasFactory(),
        }
      );

      expect(createBitmap).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(1);
      expect(result.blob).toBe(rawJpeg);
      expect(result.thumbnailBlob).toBeUndefined();
    });

    it('falls back to full-resolution <video> canvas capture when ImageCapture is absent or fails completely', async () => {
      const failingTakePhoto = vi.fn().mockRejectedValue(new DOMException('Unsupported', 'NotSupportedError'));
      const FailingImageCapture: ImageCaptureConstructor = class {
        getPhotoCapabilities = vi.fn().mockResolvedValue({ imageWidth: { max: 4032 }, imageHeight: { max: 3024 } });
        takePhoto = failingTakePhoto;
      } as unknown as ImageCaptureConstructor;

      const draws: Parameters<typeof createMockCanvasFactory>[0] = [];
      const result = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          lensMode: '2x',
          zoomMode: 'digital-crop',
          cropToAspect: true,
          allowDigitalZoomCrop: true,
          videoTrack: { readyState: 'live' } as MediaStreamTrack,
          videoElement: { videoWidth: 2160, videoHeight: 3840 },
        },
        {
          ImageCaptureCtor: FailingImageCapture,
          createCanvasFn: createMockCanvasFactory(draws),
        }
      );

      // Both settings and argumentless takePhoto() were tried before fallback
      expect(failingTakePhoto).toHaveBeenCalledTimes(2);
      expect(result.captureSource).toBe('video-canvas');
      expect(result.zoomMode).toBe('digital-crop');
      // 2160 x 3840 @ 3:4 -> 2160 x 2880; 2x digital crop -> 1080 x 1440 (never 900px cap)
      expect(result.width).toBe(1080);
      expect(result.height).toBe(1440);
      expect(draws[0].sw).toBe(1080);
      expect(draws[0].sh).toBe(1440);
    });

    it('serializes concurrent captures via the capture mutex', async () => {
      const events: string[] = [];
      const mutex = createCaptureMutex();

      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      let callCount = 0;
      const MockImageCapture: ImageCaptureConstructor = class {
        async takePhoto() {
          const id = ++callCount;
          events.push(`start-${id}`);
          if (id === 1) {
            await firstGate;
          }
          events.push(`end-${id}`);
          return new Blob([`frame-${id}`], { type: 'image/jpeg' });
        }
      } as unknown as ImageCaptureConstructor;

      const deps: CapturePipelineDeps = {
        ImageCaptureCtor: MockImageCapture,
        createImageBitmapFn: async () => ({ width: 3024, height: 4032, close: vi.fn() }),
        createCanvasFn: createMockCanvasFactory(),
        runExclusive: mutex,
      };

      const track = { readyState: 'live' } as MediaStreamTrack;
      const p1 = captureHighResPhoto({ aspectRatio: '3:4', videoTrack: track }, deps);
      const p2 = captureHighResPhoto({ aspectRatio: '3:4', videoTrack: track }, deps);

      // Give microtasks a chance to enter first capture
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual(['start-1']);

      releaseFirst();
      await Promise.all([p1, p2]);
      expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    });

    it('supports simulator fallback with and without referenceImage', async () => {
      const resWithRef = await captureHighResPhoto(
        {
          aspectRatio: '4:5',
          simulator: true,
          referenceImage: '/samples/pose.jpg',
        },
        {
          loadReferenceImageFn: async () => ({
            drawable: {} as ImageBitmapLike,
            width: 1600,
            height: 2000,
            close: vi.fn(),
          }),
          createCanvasFn: createMockCanvasFactory(),
        }
      );
      expect(resWithRef.captureSource).toBe('simulator');
      expect(resWithRef.width).toBe(1600);
      expect(resWithRef.height).toBe(2000);

      const resStudioMatte = await captureHighResPhoto(
        {
          aspectRatio: '9:16',
          simulator: true,
        },
        {
          createCanvasFn: createMockCanvasFactory(),
        }
      );
      expect(resStudioMatte.captureSource).toBe('simulator');
      expect(resStudioMatte.width).toBe(1200);
      expect(resStudioMatte.height).toBe(Math.round(1200 / (9 / 16)));
    });
  });

  describe('generateThumbnailBlob & runSequentialBurst', () => {
    it('executes 3-frame sequential burst with 420ms spacing and defers thumbnail generation until after burst completion', async () => {
      const timeline: string[] = [];
      let fakeNow = 1000;
      const delays: number[] = [];

      const deps: CapturePipelineDeps = {
        createImageBitmapFn: async () => ({ width: 3024, height: 4032, close: vi.fn() }),
        createCanvasFn: createMockCanvasFactory(),
      };

      interface TestBurstFrame {
        index: number;
        blob: Blob;
        thumbnailBlob?: Blob;
      }

      const burst = await runSequentialBurst<TestBurstFrame>({
        count: 3,
        burstIntervalMs: 420,
        nowFn: () => fakeNow,
        delayFn: async (ms) => {
          delays.push(ms);
          timeline.push(`delay-${ms}`);
          fakeNow += ms;
        },
        captureFrame: async (index): Promise<TestBurstFrame> => {
          timeline.push(`capture-${index}`);
          fakeNow += 120;
          return {
            index,
            blob: new Blob([`full-${index}`], { type: 'image/jpeg' }),
          };
        },
        onFrameCaptured: (frame, idx) => {
          // Thumbnail must still be deferred during the burst loop
          expect(frame.thumbnailBlob).toBeUndefined();
          timeline.push(`captured-${idx}`);
        },
        pipelineDeps: deps,
      });

      expect(burst.cancelled).toBe(false);
      expect(burst.frames).toHaveLength(3);
      expect(delays).toEqual([420, 420]);
      // 3 * 120ms capture + 2 * 420ms interval = 1200ms <= 3500ms T2 target
      expect(burst.totalBurstDurationMs).toBe(1200);
      expect(timeline).toEqual([
        'capture-0',
        'captured-0',
        'delay-420',
        'capture-1',
        'captured-1',
        'delay-420',
        'capture-2',
        'captured-2',
      ]);

      // Deferred thumbnails are populated after burst completes
      for (const frame of burst.frames) {
        expect(frame.thumbnailBlob).toBeInstanceOf(Blob);
      }
    });

    it('falls back to HTMLImageElement decoding when createImageBitmap is unavailable and stops burst on cancellation', async () => {
      const decodeClose = vi.fn();
      const rawJpeg = new Blob(['fallback-img-decode'], { type: 'image/jpeg' });
      const MockImageCapture: ImageCaptureConstructor = class implements ImageCaptureLike {
        async takePhoto() {
          return rawJpeg;
        }
      } as unknown as ImageCaptureConstructor;

      const photo = await captureHighResPhoto(
        {
          aspectRatio: '3:4',
          deferThumbnail: true,
          videoTrack: { readyState: 'live' } as MediaStreamTrack,
        },
        {
          ImageCaptureCtor: MockImageCapture,
          createImageBitmapFn: null,
          decodeBlobViaImageFn: async () => ({
            drawable: {} as ImageBitmapLike,
            width: 3024,
            height: 4032,
            close: decodeClose,
          }),
          createCanvasFn: createMockCanvasFactory(),
        }
      );

      expect(decodeClose).toHaveBeenCalledTimes(1);
      expect(photo.blob).toBe(rawJpeg);
      expect(photo.width).toBe(3024);
      expect(photo.height).toBe(4032);

      let cancelled = false;
      const res = await runSequentialBurst({
        count: 3,
        burstIntervalMs: 10,
        delayFn: async () => {
          cancelled = true;
        },
        shouldCancel: () => cancelled,
        captureFrame: async (idx) => ({
          blob: new Blob([`f-${idx}`], { type: 'image/jpeg' }),
          thumbnailBlob: new Blob([`t-${idx}`], { type: 'image/jpeg' }),
        }),
      });

      expect(res.cancelled).toBe(true);
      expect(res.frames).toHaveLength(1);
    });

    it('generates <= 360px wide thumbnail preserving aspect ratio and closes decoded bitmap', async () => {
      const close = vi.fn();
      const draws: Parameters<typeof createMockCanvasFactory>[0] = [];

      const thumb = await generateThumbnailBlob(
        new Blob(['src-img'], { type: 'image/jpeg' }),
        360,
        0.78,
        {
          createImageBitmapFn: async () => ({ width: 2268, height: 3024, close }),
          createCanvasFn: createMockCanvasFactory(draws),
        }
      );

      expect(thumb).toBeInstanceOf(Blob);
      expect(close).toHaveBeenCalledTimes(1);
      expect(draws[0].canvasW).toBe(360);
      expect(draws[0].canvasH).toBe(480);
      expect(draws[0].quality).toBe(0.78);
    });

    it('retains defaultDecodeBlobViaImage object URL until after drawImage completes and revokes on error', async () => {
      const events: string[] = [];
      const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
        events.push('createObjectURL');
        return 'blob:decode-test-1';
      });
      const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => {
        events.push(`revokeObjectURL:${u}`);
      });

      let shouldFailLoad = false;
      class MockImage {
        naturalWidth = 4032;
        naturalHeight = 3024;
        width = 4032;
        height = 3024;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_val: string) {
          events.push('img.src');
          queueMicrotask(() => {
            if (shouldFailLoad) {
              this.onerror?.();
            } else {
              this.onload?.();
            }
          });
        }
      }
      vi.stubGlobal('Image', MockImage);

      try {
        const MockImageCapture: ImageCaptureConstructor = class implements ImageCaptureLike {
          async takePhoto() {
            return new Blob(['landscape-jpeg'], { type: 'image/jpeg' });
          }
        } as unknown as ImageCaptureConstructor;

        const createCanvasFn: CapturePipelineDeps['createCanvasFn'] = (w, h) => ({
          width: w,
          height: h,
          getContext: () => ({
            fillStyle: '#000',
            fillRect: () => {},
            drawImage: () => {
              events.push(`drawImage:${w}x${h}`);
            },
          }),
          toBlob: (cb, type = 'image/jpeg') => cb(new Blob(['out'], { type })),
        });

        const res = await captureHighResPhoto(
          {
            aspectRatio: '3:4',
            cropToAspect: true,
            deferThumbnail: true,
            videoTrack: { readyState: 'live' } as MediaStreamTrack,
          },
          {
            ImageCaptureCtor: MockImageCapture,
            createImageBitmapFn: null,
            createCanvasFn,
          }
        );

        expect(res.width).toBe(2268);
        expect(res.height).toBe(3024);
        // Object URL must NOT be revoked before drawImage finishes
        const drawIdx = events.indexOf('drawImage:2268x3024');
        const revokeIdx = events.indexOf('revokeObjectURL:blob:decode-test-1');
        expect(drawIdx).toBeGreaterThan(-1);
        expect(revokeIdx).toBeGreaterThan(drawIdx);
        expect(revokeUrlSpy).toHaveBeenCalledTimes(1);

        // Now verify onerror revokes before rejecting and falls through cleanly to video-canvas
        events.length = 0;
        shouldFailLoad = true;
        const fallbackRes = await captureHighResPhoto(
          {
            aspectRatio: '3:4',
            deferThumbnail: true,
            videoTrack: { readyState: 'live' } as MediaStreamTrack,
            videoElement: { videoWidth: 1080, videoHeight: 1920 },
          },
          {
            ImageCaptureCtor: MockImageCapture,
            createImageBitmapFn: null,
            createCanvasFn,
          }
        );

        expect(fallbackRes.captureSource).toBe('video-canvas');
        expect(revokeUrlSpy).toHaveBeenCalledTimes(2);
      } finally {
        createUrlSpy.mockRestore();
        revokeUrlSpy.mockRestore();
        vi.unstubAllGlobals();
      }
    });
  });
});
