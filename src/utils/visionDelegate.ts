export type VisionDelegateChoice = 'GPU' | 'CPU';

const SOFTWARE_RENDERER_PATTERN =
  /swiftshader|llvmpipe|softpipe|software|mesa offscreen|microsoft basic render/i;

export function isSoftwareWebGLRendererString(rendererInfo: {
  renderer?: string | null;
  unmaskedRenderer?: string | null;
  unmaskedVendor?: string | null;
}): boolean {
  const candidates = [
    rendererInfo.unmaskedRenderer,
    rendererInfo.renderer,
    rendererInfo.unmaskedVendor,
  ];
  return candidates.some(
    (value) => typeof value === 'string' && SOFTWARE_RENDERER_PATTERN.test(value)
  );
}

/**
 * Probes WebGL2/WebGL capabilities to determine whether MediaPipe's WebGL GPU delegate
 * is backed by a software rasterizer (e.g. SwiftShader, llvmpipe) or unavailable.
 * Software WebGL triggers multi-second shader stalls and synchronous ReadPixels bottlenecks,
 * whereas XNNPACK CPU WASM runs ~10x faster without freezing the main UI thread.
 */
export function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }

  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  try {
    const canvas = document.createElement('canvas');
    gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ??
      (canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) {
      return true;
    }

    const renderer = gl.getParameter(gl.RENDERER) as string | null;
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    const unmaskedRenderer = debugExt
      ? (gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) as string | null)
      : null;
    const unmaskedVendor = debugExt
      ? (gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL) as string | null)
      : null;

    return isSoftwareWebGLRendererString({
      renderer,
      unmaskedRenderer,
      unmaskedVendor,
    });
  } catch {
    return false;
  } finally {
    try {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function selectPreferredVisionDelegate(
  forceDelegate?: VisionDelegateChoice,
  isSoftwareRenderer: () => boolean = detectSoftwareWebGL
): VisionDelegateChoice {
  if (forceDelegate === 'CPU') return 'CPU';
  if (forceDelegate === 'GPU') return 'GPU';
  return isSoftwareRenderer() ? 'CPU' : 'GPU';
}
