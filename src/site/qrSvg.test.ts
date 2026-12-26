import { describe, expect, it } from 'vitest';
import { buildStudioConnectLinks, renderStudioQrSvg } from './qrSvg';

describe('qrSvg & buildStudioConnectLinks', () => {
  it('builds HTTPS and native Protocol v2 links with params inside #fragment', () => {
    const links = buildStudioConnectLinks({
      endpoint: 'https://studio.example.com/',
      token: 'tok_abc_123',
      studioName: 'Northlight Atelier',
      capabilities: ['guided_shoot', 'retouching'],
      accentColor: '#d4af7a',
      surfaceTint: 'warm-noir',
    });

    expect(links.httpsUrl.startsWith('https://cadre.clarovi.io/connect#')).toBe(true);
    expect(links.nativeUri.startsWith('cadre://connect#')).toBe(true);

    const parsed = new URL(links.httpsUrl);
    expect(parsed.search).toBe('');
    const frag = new URLSearchParams(parsed.hash.slice(1));
    expect(frag.get('endpoint')).toBe('https://studio.example.com');
    expect(frag.get('token')).toBe('tok_abc_123');
    expect(frag.get('studio')).toBe('Northlight Atelier');
    expect(frag.get('capabilities')).toBe('guided_shoot,retouching');
    expect(frag.get('accent')).toBe('#D4AF7A');
    expect(frag.get('tint')).toBe('warm-noir');
    expect(frag.get('v')).toBe('2');
  });

  it('renders a valid self-contained inline SVG QR code', () => {
    const { httpsUrl } = buildStudioConnectLinks({
      endpoint: 'https://studio.example.com',
      token: 'studio_demo_token_2026',
      studioName: 'Northlight Atelier',
      capabilities: ['guided_shoot'],
    });
    const svg = renderStudioQrSvg(httpsUrl, 200);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<path d=');
  });
});
