import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CADRE_ACCENT,
  DEFAULT_CADRE_THEME,
  computeContrastRatio,
  sanitizeStudioTheme,
} from '@/src/utils/studioTheme';

describe('studioTheme bounded token sanitization & WCAG guard', () => {
  it('returns default Cadre theme for missing or invalid inputs', () => {
    expect(sanitizeStudioTheme(null)).toEqual(DEFAULT_CADRE_THEME);
    expect(sanitizeStudioTheme(undefined)).toEqual(DEFAULT_CADRE_THEME);
    expect(sanitizeStudioTheme({ accentColor: 'javascript:alert(1)' }).accentColor).toBe(
      DEFAULT_CADRE_ACCENT
    );
  });

  it('rejects illegible dark accent colors against obsidian #0A0A0A', () => {
    const lowContrast = sanitizeStudioTheme({ accentColor: '#121212' });
    expect(computeContrastRatio('#121212', '#0A0A0A')).toBeLessThan(3);
    expect(lowContrast.accentColor).toBe(DEFAULT_CADRE_ACCENT);
    expect(lowContrast.isCustom).toBe(false);
  });

  it('accepts high-contrast studio accent and chooses legible foreground', () => {
    const warmGold = sanitizeStudioTheme({
      accentColor: '#d4af7a',
      surfaceTint: 'warm-noir',
      logoUrl: 'https://studio.example.com/logo.png',
      tagline: 'Editorial portraits & retouching',
    });
    expect(warmGold.accentColor).toBe('#D4AF7A');
    expect(warmGold.accentForeground).toBe('#0A0A0A');
    expect(warmGold.surfaceTint).toBe('warm-noir');
    expect(warmGold.surfaceColor).toBe('#181412');
    expect(warmGold.logoUrl).toBe('https://studio.example.com/logo.png');
    expect(warmGold.isCustom).toBe(true);
  });

  it('blocks unsafe logoUrl schemes and strips control chars from tagline', () => {
    const theme = sanitizeStudioTheme({
      logoUrl: 'data:image/svg+xml;base64,abc',
      tagline: 'Clean\nStudio\tTagline',
    });
    expect(theme.logoUrl).toBeUndefined();
    expect(theme.tagline).toBe('Clean Studio Tagline');
  });
});
