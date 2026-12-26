import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LandingPage } from './LandingPage';
import { PrivacyPage } from './PrivacyPage';
import { StudiosPage } from './StudiosPage';
import { SupportPage } from './SupportPage';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');
const LEGACY_NON_NEUTRAL_TERM = Buffer.from('Ym91ZG9pcg==', 'base64').toString('utf8');

describe('Cadre public site pages', () => {
  it('renders LandingPage with Launch Web App CTA, Coming Soon badges, and zero legacy non-neutral copy', () => {
    const onNavigate = vi.fn();
    const html = renderToStaticMarkup(<LandingPage onNavigate={onNavigate} />);

    expect(html).toContain('Your private portrait director.');
    expect(html).toContain('href="/app"');
    expect(html).toContain('Launch Web App');
    expect((html.match(/Coming Soon/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(html.toLowerCase()).not.toContain(LEGACY_NON_NEUTRAL_TERM);
  });

  it('renders 5 distinct /marketing/*.webp screenshots that all exist under public/marketing/', () => {
    const onNavigate = vi.fn();
    const html = renderToStaticMarkup(<LandingPage onNavigate={onNavigate} />);
    const matches = [...html.matchAll(/src="(\/marketing\/[^"]+\.webp)"/g)].map((m) => m[1]);

    expect(matches).toHaveLength(5);
    expect(new Set(matches).size).toBe(5);
    for (const rel of matches) {
      const diskPath = path.join(publicDir, rel.replace(/^\/+/, ''));
      expect(fs.existsSync(diskPath), `Missing marketing asset: ${diskPath}`).toBe(true);
    }
  });

  it('renders StudiosPage with interactive link & QR builder and zero legacy non-neutral copy', () => {
    const onNavigate = vi.fn();
    const html = renderToStaticMarkup(<StudiosPage onNavigate={onNavigate} />);

    expect(html).toContain('Interactive Link');
    expect(html).toContain('studio-builder-https-url');
    expect(html).toContain('https://cadre.clarovi.io/connect#');
    expect(html).toContain('cadre://connect#');
    expect(html).toContain('role="img"');
    expect(html.toLowerCase()).not.toContain(LEGACY_NON_NEUTRAL_TERM);
  });

  it('renders PrivacyPage and SupportPage with Clarovi Technologies, LLC and support@clarovi.io', () => {
    const onNavigate = vi.fn();
    const privHtml = renderToStaticMarkup(<PrivacyPage onNavigate={onNavigate} />);
    expect(privHtml).toContain('Clarovi Technologies, LLC');
    expect(privHtml).toContain('support@clarovi.io');
    expect(privHtml).toContain('Data Not Collected');
    expect(privHtml.toLowerCase()).not.toContain(LEGACY_NON_NEUTRAL_TERM);

    const suppHtml = renderToStaticMarkup(<SupportPage onNavigate={onNavigate} />);
    expect(suppHtml).toContain('Clarovi Technologies, LLC');
    expect(suppHtml).toContain('support@clarovi.io');
    expect(suppHtml.toLowerCase()).not.toContain(LEGACY_NON_NEUTRAL_TERM);
  });
});
