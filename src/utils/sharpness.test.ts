import { describe, expect, it, vi } from 'vitest';
import {
  computeLaplacianSharpness,
  DEFAULT_SHARPNESS_MAX_DIM,
  evaluateThumbnailSharpness,
  SHARPNESS_THRESHOLD,
} from './sharpness';

function makeRgbaBuffer(
  width: number,
  height: number,
  pixelFn: (x: number, y: number) => [number, number, number]
): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { data, width, height };
}

describe('sharpness (computeLaplacianSharpness)', () => {
  it('scores high-contrast checkerboard and crisp step edges well above the 18 threshold', () => {
    const checker = makeRgbaBuffer(120, 160, (x, y) => {
      const bright = ((Math.floor(x / 4) + Math.floor(y / 4)) & 1) === 0;
      const v = bright ? 245 : 15;
      return [v, v, v];
    });

    const checkerResult = computeLaplacianSharpness(checker);
    expect(checkerResult.evaluatedWidth).toBe(120);
    expect(checkerResult.evaluatedHeight).toBe(160);
    expect(checkerResult.sharpness).toBeGreaterThanOrEqual(SHARPNESS_THRESHOLD);
    expect(checkerResult.sharpness).toBeGreaterThan(500);

    // Single sharp vertical edge across a portrait frame
    const edge = makeRgbaBuffer(200, 250, (x) => (x < 100 ? [10, 10, 10] : [240, 240, 240]));
    const edgeResult = computeLaplacianSharpness(edge);
    expect(edgeResult.sharpness).toBeGreaterThanOrEqual(SHARPNESS_THRESHOLD);
  });

  it('scores uniform flat and heavily blurred low-pass images below 18', () => {
    const flat = makeRgbaBuffer(120, 160, () => [128, 128, 128]);
    const flatResult = computeLaplacianSharpness(flat);
    expect(flatResult.sharpness).toBe(0);
    expect(flatResult.sharpness).toBeLessThan(SHARPNESS_THRESHOLD);

    // Smooth low-frequency sine gradient (simulating out-of-focus blur)
    const blurred = makeRgbaBuffer(240, 320, (x, y) => {
      const val = Math.round(128 + 60 * Math.sin(x * 0.04) * Math.cos(y * 0.04));
      return [val, val, val];
    });
    const blurResult = computeLaplacianSharpness(blurred);
    expect(blurResult.sharpness).toBeLessThan(SHARPNESS_THRESHOLD);
  });

  it('proportionally downscales images larger than 1536px in pure TS while preserving sharpness discrimination', () => {
    // 2048 x 3072 (2:3 portrait) -> downscaled to 1024 x 1536
    const largeSharp = makeRgbaBuffer(2048, 3072, (x, y) => {
      const block = ((Math.floor(x / 16) + Math.floor(y / 16)) & 1) === 0;
      const v = block ? 250 : 10;
      return [v, v, v];
    });

    const sharpRes = computeLaplacianSharpness(largeSharp);
    expect(Math.max(sharpRes.evaluatedWidth, sharpRes.evaluatedHeight)).toBe(
      DEFAULT_SHARPNESS_MAX_DIM
    );
    expect(sharpRes.evaluatedWidth).toBe(1024);
    expect(sharpRes.evaluatedHeight).toBe(1536);
    expect(sharpRes.sharpness).toBeGreaterThanOrEqual(SHARPNESS_THRESHOLD);

    const largeBlur = makeRgbaBuffer(2048, 3072, (x, y) => {
      const v = Math.round(128 + 50 * Math.sin(x * 0.006) * Math.sin(y * 0.006));
      return [v, v, v];
    });
    const blurRes = computeLaplacianSharpness(largeBlur);
    expect(blurRes.evaluatedWidth).toBe(1024);
    expect(blurRes.evaluatedHeight).toBe(1536);
    expect(blurRes.sharpness).toBeLessThan(SHARPNESS_THRESHOLD);
  });

  it('attenuates high-frequency 1px checkerboard grain via INTER_AREA downscaling and handles NaN maxDim', () => {
    // 3025 x 4033 1px alternating 0/255 checkerboard (native Laplacian variance = 1,040,400)
    // Bilinear sampling aliases this into > 10,000 variance; INTER_AREA averages each box cleanly.
    const w = 3025;
    const h = 4033;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x++) {
        const v = ((x + y) & 1) === 0 ? 255 : 0;
        const idx = rowOff + x * 4;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
        data[idx + 3] = 255;
      }
    }

    const areaRes = computeLaplacianSharpness({ data, width: w, height: h });
    expect(areaRes.evaluatedWidth).toBe(1152);
    expect(areaRes.evaluatedHeight).toBe(1536);
    expect(areaRes.sharpness).toBeLessThan(5000);

    // NaN maxDim must sanitize to DEFAULT_SHARPNESS_MAX_DIM (1536) rather than skipping downscaling
    const nanMaxDimRes = computeLaplacianSharpness({ data, width: w, height: h }, Number.NaN);
    expect(nanMaxDimRes.evaluatedWidth).toBe(1152);
    expect(nanMaxDimRes.evaluatedHeight).toBe(1536);
    expect(nanMaxDimRes.sharpness).toBe(areaRes.sharpness);
  });

  it('handles tiny or invalid pixel buffers safely without throwing', () => {
    expect(computeLaplacianSharpness({ data: new Uint8ClampedArray(0), width: 0, height: 0 })).toEqual(
      { sharpness: 0, evaluatedWidth: 0, evaluatedHeight: 0 }
    );
    expect(
      computeLaplacianSharpness({ data: new Uint8ClampedArray(2 * 2 * 4), width: 2, height: 2 })
    ).toEqual({ sharpness: 0, evaluatedWidth: 2, evaluatedHeight: 2 });
    expect(
      computeLaplacianSharpness({ data: new Uint8ClampedArray(10), width: 100, height: 100 })
    ).toEqual({ sharpness: 0, evaluatedWidth: 0, evaluatedHeight: 0 });
  });

  it('evaluates sequential burst thumbnails independently using a shared scratch canvas', async () => {
    const sharpBuf = makeRgbaBuffer(120, 160, (x, y) => {
      const bright = ((Math.floor(x / 4) + Math.floor(y / 4)) & 1) === 0;
      const v = bright ? 245 : 15;
      return [v, v, v];
    });
    const softBuf = makeRgbaBuffer(120, 160, () => [128, 128, 128]);

    const sharpBlob = new Blob(['sharp'], { type: 'image/jpeg' });
    const softBlob = new Blob(['soft'], { type: 'image/jpeg' });
    let activeData = sharpBuf.data;

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => {
        activeData = blob === sharpBlob ? sharpBuf.data : softBuf.data;
        return { width: 120, height: 160, close: vi.fn() };
      })
    );

    const scratchCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: activeData,
          width: w,
          height: h,
        }),
      }),
    } as unknown as HTMLCanvasElement;

    try {
      const first = await evaluateThumbnailSharpness(sharpBlob, scratchCanvas);
      const second = await evaluateThumbnailSharpness(softBlob, scratchCanvas);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(first!.isSoft).toBe(false);
      expect(first!.sharpness).toBeGreaterThan(100);
      expect(second!.isSoft).toBe(true);
      expect(second!.sharpness).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
