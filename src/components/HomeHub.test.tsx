import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { sanitizeStudioTheme } from '@/src/utils/studioTheme';
import { HomeHub } from './HomeHub';

describe('HomeHub', () => {
  const baseProps = {
    pairingSession: null,
    studioName: 'Connected Studio',
    studioShootTitle: 'Spring Editorial',
    studioOnlyMode: true,
    photoCount: 0,
    connectedStudiosCount: 0,
    onResumeStudio: vi.fn(),
    onBrowsePacks: vi.fn(),
    onStartFreeShoot: vi.fn(),
    onOpenPoseLikeThis: vi.fn(),
    onConnectStudio: vi.fn(),
    onOpenPhotos: vi.fn(),
    onOpenStudios: vi.fn(),
  };

  it('renders opaque #0A0A0A hub with camera-off privacy pill and all 4 primary actions', () => {
    const html = renderToStaticMarkup(<HomeHub {...baseProps} />);

    expect(html).toContain('data-testid="cadre-home-hub"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('bg-[#0A0A0A]');
    expect(html).toContain('Camera off · On-device');
    expect(html).toContain('Browse Pose Packs');
    expect(html).toContain('Free-Shoot Self-Timer');
    expect(html).toContain('Pose Like This');
    expect(html).toContain('Connect a Studio');
    expect(html).not.toContain('data-testid="home-resume-studio"');
    expect(html).not.toContain('data-testid="home-open-photos"');
    expect(html).not.toContain('data-testid="home-open-studios"');
  });

  it('renders Resume Active Studio Shoot card when paired and secondary shortcuts when populated', () => {
    const html = renderToStaticMarkup(
      <HomeHub
        {...baseProps}
        pairingSession={{
          endpoint: 'http://127.0.0.1:4199',
          shootId: 'shoot_ready_01',
          token: 'cadre_uat_token_2026',
          protocolVersion: '2',
          pairedAt: 1000,
          studioName: 'Northlight Atelier',
          syncMode: 'studio',
        }}
        studioName="Northlight Atelier"
        studioShootTitle="Spring Portrait Session"
        studioTheme={sanitizeStudioTheme({ accentColor: '#D4AF7A', surfaceTint: 'warm-noir' })}
        photoCount={3}
        connectedStudiosCount={1}
      />
    );

    expect(html).toContain('data-testid="home-resume-studio"');
    expect(html).toContain('Resume Studio Shoot');
    expect(html).toContain('Spring Portrait Session');
    expect(html).toContain('Northlight Atelier');
    expect(html).toContain('Studio-Only (RAM)');
    expect(html).toContain('Your Photos (3)');
    expect(html).toContain('Studios (1)');
  });

  it('renders toast notification (role=status) and sync error alert (role=alert) beneath header', () => {
    const html = renderToStaticMarkup(
      <HomeHub
        {...baseProps}
        toastMessage="Connected to Northlight Atelier"
        syncError="Couldn't sync shoot — check connection"
        onDismissToast={vi.fn()}
        onDismissSyncError={vi.fn()}
      />
    );

    const headerEndIdx = html.indexOf('</header>');
    const toastIdx = html.indexOf('data-testid="home-toast-banner"');
    const errorIdx = html.indexOf('data-testid="home-sync-error"');
    const navIdx = html.indexOf('<nav');

    expect(headerEndIdx).toBeGreaterThan(-1);
    expect(toastIdx).toBeGreaterThan(headerEndIdx);
    expect(errorIdx).toBeGreaterThan(toastIdx);
    expect(navIdx).toBeGreaterThan(errorIdx);
    expect(html).toContain('role="status"');
    expect(html).toContain('Connected to Northlight Atelier');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Couldn&#x27;t sync shoot — check connection");
    expect(html).toContain('aria-label="Dismiss notification"');
    expect(html).toContain('aria-label="Dismiss error"');
  });

  it('renders calm post-submit receipt banner with Connected Studio fallback and dismiss button', () => {
    const namedHtml = renderToStaticMarkup(
      <HomeHub
        {...baseProps}
        submittedReceipt={{ studioName: 'Northlight Atelier' }}
        onDismissReceipt={vi.fn()}
      />
    );
    expect(namedHtml).toContain('data-testid="home-submitted-receipt"');
    expect(namedHtml).toContain('role="status"');
    expect(namedHtml).toContain('aria-live="polite"');
    expect(namedHtml).toContain('Shoot submitted to Northlight Atelier');
    expect(namedHtml).toContain('✓');
    expect(namedHtml).toContain('Takes sent · cleared from temporary memory');
    expect(namedHtml).toContain('aria-label="Dismiss"');
    expect(namedHtml).not.toContain('data-testid="home-resume-studio"');

    const fallbackHtml = renderToStaticMarkup(
      <HomeHub {...baseProps} submittedReceipt={{ studioName: '   ' }} />
    );
    expect(fallbackHtml).toContain('Shoot submitted to Connected Studio');
  });
});
