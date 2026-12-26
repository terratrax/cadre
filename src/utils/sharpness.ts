export interface SharpnessPixelSource {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface LaplacianSharpnessResult {
  sharpness: number;
  evaluatedWidth: number;
  evaluatedHeight: number;
}

export const DEFAULT_SHARPNESS_MAX_DIM = 1536;
export const SHARPNESS_THRESHOLD = 18;
export const CAPTURE_BLUR_ADVISORY_THRESHOLD = 10;
export const CAPTURE_SHARPNESS_MAX_DIM = 240;

/**
 * Separable area-averaging (`cv2.INTER_AREA`-equivalent) downscaler over grayscale
 * luminance (`0.299R + 0.587G + 0.114B`) covering `[sx0, sx1) x [sy0, sy1)`.
 * Prevents bilinear/nearest aliasing inflation of Laplacian variance on >1536px images.
 */
function downscaleRgbaToLuminance(
  data: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  const lum = new Float32Array(dstW * dstH);
  const rowLum = new Float32Array(srcW);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = Math.min(srcH, (dy + 1) * scaleY);
    const iyStart = Math.max(0, Math.floor(sy0));
    const iyEnd = Math.max(iyStart, Math.min(srcH - 1, Math.ceil(sy1) - 1));

    let wyTotal = 0;
    for (let iy = iyStart; iy <= iyEnd; iy++) {
      const wy = Math.max(0, Math.min(iy + 1, sy1) - Math.max(iy, sy0));
      if (wy <= 0) continue;
      const srcRowOffset = iy * srcW * 4;
      if (wyTotal === 0) {
        for (let ix = 0; ix < srcW; ix++) {
          const p = srcRowOffset + ix * 4;
          rowLum[ix] = wy * (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
        }
      } else {
        for (let ix = 0; ix < srcW; ix++) {
          const p = srcRowOffset + ix * 4;
          rowLum[ix] += wy * (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
        }
      }
      wyTotal += wy;
    }

    if (wyTotal === 0) {
      rowLum.fill(0);
    } else if (wyTotal !== 1) {
      const invWyTotal = 1 / wyTotal;
      for (let ix = 0; ix < srcW; ix++) {
        rowLum[ix] *= invWyTotal;
      }
    }

    const dstRowOffset = dy * dstW;
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = Math.min(srcW, (dx + 1) * scaleX);
      const ixStart = Math.max(0, Math.floor(sx0));
      const ixEnd = Math.max(ixStart, Math.min(srcW - 1, Math.ceil(sx1) - 1));

      let sum = 0;
      let wxTotal = 0;
      for (let ix = ixStart; ix <= ixEnd; ix++) {
        const wx = Math.max(0, Math.min(ix + 1, sx1) - Math.max(ix, sx0));
        if (wx <= 0) continue;
        sum += wx * rowLum[ix];
        wxTotal += wx;
      }
      lum[dstRowOffset + dx] = wxTotal > 0 ? sum / wxTotal : 0;
    }
  }

  return lum;
}

/**
 * Pure TypeScript 3x3 discrete Laplacian sharpness variance (`[0,1,0; 1,-4,1; 0,1,0]`)
 * over grayscale luminance interior pixels, proportionally downscaling if `max(w, h) > maxDim`.
 * Runs identically in browser and Node Vitest without DOM `<canvas>` dependencies.
 */
export function computeLaplacianSharpness(
  pixels: ImageData | SharpnessPixelSource,
  maxDim = DEFAULT_SHARPNESS_MAX_DIM
): LaplacianSharpnessResult {
  const { data, width, height } = pixels;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length < width * height * 4
  ) {
    return { sharpness: 0, evaluatedWidth: 0, evaluatedHeight: 0 };
  }

  const safeMaxDim = Number.isFinite(maxDim) ? Math.max(3, Math.floor(maxDim)) : DEFAULT_SHARPNESS_MAX_DIM;
  const longestSide = Math.max(width, height);
  const needsDownscale = longestSide > safeMaxDim;
  const scale = needsDownscale ? safeMaxDim / longestSide : 1;

  const evalW = needsDownscale
    ? Math.max(1, Math.min(safeMaxDim, Math.round(width * scale)))
    : width;
  const evalH = needsDownscale
    ? Math.max(1, Math.min(safeMaxDim, Math.round(height * scale)))
    : height;

  if (evalW < 3 || evalH < 3) {
    return { sharpness: 0, evaluatedWidth: evalW, evaluatedHeight: evalH };
  }

  let lum: Float32Array;
  if (!needsDownscale) {
    lum = new Float32Array(evalW * evalH);
    for (let i = 0, p = 0; i < evalW * evalH; i++, p += 4) {
      lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
  } else {
    lum = downscaleRgbaToLuminance(data, width, height, evalW, evalH);
  }

  let sum = 0;
  let sumSq = 0;
  const interiorCount = (evalW - 2) * (evalH - 2);

  for (let y = 1; y < evalH - 1; y++) {
    const row = y * evalW;
    const prevRow = row - evalW;
    const nextRow = row + evalW;

    for (let x = 1; x < evalW - 1; x++) {
      const lap =
        lum[prevRow + x] +
        lum[nextRow + x] +
        lum[row + x - 1] +
        lum[row + x + 1] -
        4 * lum[row + x];
      sum += lap;
      sumSq += lap * lap;
    }
  }

  const mean = sum / interiorCount;
  const variance = Math.max(0, sumSq / interiorCount - mean * mean);

  return {
    sharpness: Number.isFinite(variance) ? variance : 0,
    evaluatedWidth: evalW,
    evaluatedHeight: evalH,
  };
}

export interface CaptureSharpnessAdvisory {
  sharpness: number;
  isSoft: boolean;
}

/**
 * Lightweight non-blocking capture sharpness check over a bounded <= 240px canvas
 * so burst captures never allocate full-resolution pixel buffers.
 */
export async function evaluateThumbnailSharpness(
  thumbnailBlob: Blob | undefined,
  scratchCanvas: HTMLCanvasElement | null,
  threshold = CAPTURE_BLUR_ADVISORY_THRESHOLD
): Promise<CaptureSharpnessAdvisory | null> {
  if (!thumbnailBlob || !scratchCanvas || typeof createImageBitmap !== 'function') {
    return null;
  }
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(thumbnailBlob);
    if (bmp.width < 3 || bmp.height < 3) return null;
    const scale = Math.min(1, CAPTURE_SHARPNESS_MAX_DIM / Math.max(bmp.width, bmp.height));
    const evalW = Math.max(3, Math.round(bmp.width * scale));
    const evalH = Math.max(3, Math.round(bmp.height * scale));
    if (scratchCanvas.width !== evalW) scratchCanvas.width = evalW;
    if (scratchCanvas.height !== evalH) scratchCanvas.height = evalH;
    const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, evalW, evalH);
    const imgData = ctx.getImageData(0, 0, evalW, evalH);
    const { sharpness } = computeLaplacianSharpness(imgData, CAPTURE_SHARPNESS_MAX_DIM);
    return {
      sharpness: Number(sharpness.toFixed(1)),
      isSoft: sharpness < threshold,
    };
  } catch {
    return null;
  } finally {
    bmp?.close?.();
  }
}
