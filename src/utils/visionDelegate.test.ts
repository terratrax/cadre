import { describe, expect, it } from 'vitest';
import {
  isSoftwareWebGLRendererString,
  selectPreferredVisionDelegate,
} from '@/src/utils/visionDelegate';

describe('visionDelegate', () => {
  it('detects SwiftShader, llvmpipe, and software renderers', () => {
    expect(
      isSoftwareWebGLRendererString({
        renderer: 'WebKit WebGL',
        unmaskedRenderer:
          'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
        unmaskedVendor: 'Google Inc. (Google)',
      })
    ).toBe(true);

    expect(
      isSoftwareWebGLRendererString({
        renderer: 'WebKit WebGL',
        unmaskedRenderer: 'llvmpipe (LLVM 17.0.6, 256 bits)',
      })
    ).toBe(true);

    expect(
      isSoftwareWebGLRendererString({
        renderer: 'Microsoft Basic Render Driver',
      })
    ).toBe(true);
  });

  it('keeps hardware GPU renderers eligible for GPU delegate', () => {
    expect(
      isSoftwareWebGLRendererString({
        renderer: 'WebKit WebGL',
        unmaskedRenderer: 'Apple GPU',
        unmaskedVendor: 'Apple Inc.',
      })
    ).toBe(false);

    expect(
      isSoftwareWebGLRendererString({
        renderer: 'WebKit WebGL',
        unmaskedRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4080, OpenGL 4.6)',
      })
    ).toBe(false);
  });

  it('selects CPU when software WebGL is detected and respects forced delegates', () => {
    expect(selectPreferredVisionDelegate(undefined, () => true)).toBe('CPU');
    expect(selectPreferredVisionDelegate(undefined, () => false)).toBe('GPU');
    expect(selectPreferredVisionDelegate('CPU', () => false)).toBe('CPU');
    expect(selectPreferredVisionDelegate('GPU', () => true)).toBe('GPU');
  });
});
