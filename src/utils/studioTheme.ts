import type { StudioSurfaceTint, StudioThemeTokens } from '@/src/types/shoot';

export interface ResolvedStudioTheme {
  accentColor: string;
  accentForeground: '#0A0A0A' | '#F5F3EF';
  surfaceColor: string;
  surfaceTint: StudioSurfaceTint;
  logoUrl?: string;
  tagline?: string;
  isCustom: boolean;
}

export const DEFAULT_CADRE_ACCENT = '#E03E2D';
export const DEFAULT_CADRE_SURFACE = '#141414';
export const OBSIDIAN_BG = '#0A0A0A';

export const DEFAULT_CADRE_THEME: ResolvedStudioTheme = {
  accentColor: DEFAULT_CADRE_ACCENT,
  accentForeground: '#F5F3EF',
  surfaceColor: DEFAULT_CADRE_SURFACE,
  surfaceTint: 'obsidian',
  isCustom: false,
};

const SURFACE_BY_TINT: Record<StudioSurfaceTint, string> = {
  obsidian: '#141414',
  'warm-noir': '#181412',
  slate: '#12151A',
};

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function computeRelativeLuminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function computeContrastRatio(hexA: string, hexB: string): number {
  const lumA = computeRelativeLuminance(hexA);
  const lumB = computeRelativeLuminance(hexB);
  const bright = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (bright + 0.05) / (dark + 0.05);
}

export function sanitizeHexAccent(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR_REGEX.test(trimmed)) return null;
  // Reject colors that are unreadable against #0A0A0A obsidian surfaces
  const contrastOnDark = computeContrastRatio(trimmed, OBSIDIAN_BG);
  if (contrastOnDark < 3.0) {
    return null;
  }
  return trimmed.toUpperCase();
}

export function sanitizeLogoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeTagline(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    cleaned += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim().slice(0, 80);
  return normalized.length > 0 ? normalized : undefined;
}

export function sanitizeSurfaceTint(raw: unknown): StudioSurfaceTint {
  if (raw === 'warm-noir' || raw === 'slate' || raw === 'obsidian') {
    return raw;
  }
  return 'obsidian';
}

export function sanitizeStudioTheme(raw: unknown): ResolvedStudioTheme {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_CADRE_THEME;
  }
  const input = raw as Partial<StudioThemeTokens>;
  const validAccent = sanitizeHexAccent(input.accentColor);
  const accentColor = validAccent ?? DEFAULT_CADRE_ACCENT;
  const contrastDark = computeContrastRatio(accentColor, '#0A0A0A');
  const contrastLight = computeContrastRatio(accentColor, '#F5F3EF');
  const accentForeground: '#0A0A0A' | '#F5F3EF' =
    contrastDark >= contrastLight ? '#0A0A0A' : '#F5F3EF';

  const surfaceTint = sanitizeSurfaceTint(input.surfaceTint);
  const surfaceColor = SURFACE_BY_TINT[surfaceTint];
  const logoUrl = sanitizeLogoUrl(input.logoUrl);
  const tagline = sanitizeTagline(input.tagline);

  const isCustom = Boolean(
    validAccent || surfaceTint !== 'obsidian' || logoUrl || tagline
  );

  return {
    accentColor,
    accentForeground,
    surfaceColor,
    surfaceTint,
    ...(logoUrl ? { logoUrl } : {}),
    ...(tagline ? { tagline } : {}),
    isCustom,
  };
}
