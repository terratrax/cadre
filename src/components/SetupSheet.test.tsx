import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { QRShootManifest } from '@/src/types/shoot';
import { resolveSetupCtaHandler, SetupSheet } from './SetupSheet';

describe('SetupSheet', () => {
  it('defaults to Pose Packs tab with compact on-device Pose Like This row and hides pinned footer', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const html = renderToStaticMarkup(
      <SetupSheet
        isOpen
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        onOpenPoseLikeThis={vi.fn()}
        onReadInstructionsAloud={vi.fn()}
        onStartGuidedCapture={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('Shoots &amp; Studios');
    expect(html).toContain('aria-label="Close setup sheet"');
    // Pose Packs tab is selected by default
    const packsBtnMatch = html.match(/<button[^>]*>Pose Packs<\/button>/);
    expect(packsBtnMatch?.[0]).toContain('aria-selected="true"');
    // Compact Pose Like This row with non-truncating on-device privacy proof
    expect(html).toContain('Pose Like This');
    expect(html).toContain('Any photo · on-device, never uploaded');
    expect(html).not.toContain('On-Device Pose Clone');
    // 3-col compact pack grid so Free-Shoot sits above fold
    expect(html).toContain('grid-cols-3 gap-2');
    expect(html).toContain('aspect-[4/5]');
    // Pinned footer is hidden on Pose Packs tab
    expect(html).not.toContain('data-testid="setup-start-cta"');
    expect(html).not.toContain('Read Instructions Aloud');
    // Free-Shoot card is present in the lookbook grid
    expect(html).toContain('Free-Shoot');
    // Balanced All | Women | Men filter pill & men's packs included
    expect(html).toContain('data-testid="packs-subject-filter"');
    expect(html).toContain('>All</button>');
    expect(html).toContain('>Women</button>');
    expect(html).toContain('>Men</button>');
    expect(html).toContain("Men&#x27;s Executive &amp; LinkedIn");
  });

  it('renders Start Guided Capture with data-testid setup-start-cta and preserves X close aria-label on Shot Setup tab', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const html = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="setup"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        onStartGuidedCapture={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('data-testid="setup-start-cta"');
    expect(html).toContain('Start Guided Capture');
    expect(html).toContain('aria-label="Close setup sheet"');
  });

  it('replaces Shoot Pack radiogroup with Change pack link on Shot Setup tab and demotes Read Instructions Aloud beneath Start Guided Capture', () => {
    const customManifest: QRShootManifest = {
      ...SAMPLE_SHOOT_PACKS[0],
      id: 'custom-qr-pack',
      shootTitle: 'Custom QR Shoot',
    };
    const html = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="setup"
        manifest={customManifest}
        shot={customManifest.shots[0]}
        shotIndex={0}
        totalShots={customManifest.shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        onSelectManifest={vi.fn()}
        onReadInstructionsAloud={vi.fn()}
        onStartGuidedCapture={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain('aria-label="Shoot pack"');
    expect(html).toContain('Change pack ›');
    expect(html).toContain('Shot 01 of');

    // Read Instructions Aloud sits below Start Guided Capture without a bordered button box
    const ctaIdx = html.indexOf('Start Guided Capture');
    const readIdx = html.indexOf('Read Instructions Aloud');
    expect(ctaIdx).toBeGreaterThan(-1);
    expect(readIdx).toBeGreaterThan(ctaIdx);
    expect(html).not.toContain('border border-[#262624] bg-[#1C1C1B] px-4 text-sm font-medium');
  });

  it('resolveSetupCtaHandler prefers onStartGuidedCapture over onClose when provided', () => {
    const onStart = vi.fn();
    const onClose = vi.fn();

    const preferred = resolveSetupCtaHandler(onStart, onClose);
    preferred();
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    const fallback = resolveSetupCtaHandler(undefined, onClose);
    fallback();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows Device-Only storage note when unpaired and Studio-Only disclosure with toggles when paired', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const unpairedHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="setup"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        onClose={vi.fn()}
      />
    );
    expect(unpairedHtml).toContain('Device-Only');
    expect(unpairedHtml).toContain('Saved only in Cadre on this phone (never uploaded).');

    const pairedHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="setup"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        pairingSession={{
          endpoint: 'https://studio.example.com',
          shootId: 'shoot-1234',
          token: 'bc2_up_test123456',
          protocolVersion: '1',
          pairedAt: 1000,
          studioName: 'Lumiere Studio',
        }}
        studioName="Lumiere Studio"
        keepLocalCopyWhenPaired={false}
        reviewEachShotImmediately={false}
        onUpdatePrefs={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(pairedHtml).toContain('Studio-Only Mode · Lumiere Studio');
    expect(pairedHtml).toContain(
      'Photos stay in temporary memory only, are never saved on this phone, and are only sent to Lumiere Studio when you tap Send.'
    );
    expect(pairedHtml).toContain('Keep a copy on this device');
    expect(pairedHtml).toContain('More options');
    expect(pairedHtml).toContain('<details');
    expect(pairedHtml).not.toContain('<details open');
    expect(pairedHtml).toContain('Review each shot right away');
    expect(pairedHtml).toContain('role="switch"');
  });

  it('renders ghost icon Sync studios button on Studios tab', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const html = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[
          {
            id: 'studio-1',
            studioName: 'Northlight Atelier',
            endpoint: 'https://northlight.example.com',
            token: 'tok_test_1',
            protocolVersion: '2',
            syncMode: 'studio',
            capabilities: ['guided_shoot'],
            shoots: [],
            connectedAt: 1000,
          },
        ]}
        onRefreshStudios={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).toContain('aria-label="Sync studios"');
    expect(html).toContain('class="sr-only">Sync</span>');
    expect(html).not.toContain('border-[#262624] bg-[#0E0E0D] px-3 text-xs text-[#F5F3EF]');
  });

  it('shows upfront Studio-Only disclosure, hides zero-photo retouch CTA, collapses empty Partner Directory, and marks active shoot Loaded', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const studio = {
      id: 'studio-1',
      studioName: 'Northlight Atelier',
      endpoint: 'https://northlight.example.com',
      token: 'tok_test_1',
      protocolVersion: '2' as const,
      syncMode: 'studio' as const,
      capabilities: ['guided_shoot', 'retouching'] as ('guided_shoot' | 'retouching')[],
      shoots: [
        { shootId: 'shoot_sp', title: 'Spring Editorial Session', status: 'ready' as const },
        { shootId: 'shoot_wi', title: 'Winter Studio Headshots', status: 'complete' as const },
      ],
      connectedAt: 1000,
    };

    const unconnectedZeroPhotosHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[studio]}
        retouchableFrameCount={0}
        onOpenRetouchForStudio={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(unconnectedZeroPhotosHtml).toContain('data-testid="studios-storage-disclosure"');
    expect(unconnectedZeroPhotosHtml).toContain('Studio-Only Mode · Northlight Atelier');
    expect(unconnectedZeroPhotosHtml).toContain('Sent photos are removed from phone memory right away.');
    expect(unconnectedZeroPhotosHtml).not.toContain('Send Photos for Retouching');
    expect(unconnectedZeroPhotosHtml).toContain('<details class="border-t border-[#262624] pt-4">');
    expect(unconnectedZeroPhotosHtml).not.toContain('<details open');

    const withFramesHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[studio]}
        retouchableFrameCount={2}
        onOpenRetouchForStudio={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(withFramesHtml).toContain('Send Photos for Retouching');

    const pairedLoadedHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[studio]}
        pairingSession={{
          endpoint: 'https://northlight.example.com/',
          shootId: 'shoot_sp',
          token: 'bc2_up_test123456',
          protocolVersion: '2',
          pairedAt: 1000,
          studioName: 'Northlight Atelier',
        }}
        retouchableFrameCount={2}
        onOpenRetouchForStudio={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(pairedLoadedHtml).toContain('aria-current="true"');
    expect(pairedLoadedHtml).toContain('Loaded');
    expect(pairedLoadedHtml).not.toContain('Send Photos for Retouching');
  });

  it('shows inline loading spinner (aria-busy) and disables sibling shoot rows while syncing, and renders inline role=alert error with Retry on failure', () => {
    const shot = SAMPLE_SHOOT_PACKS[0].shots[0];
    const studio = {
      id: 'studio-1',
      studioName: 'Northlight Atelier',
      endpoint: 'https://northlight.example.com',
      token: 'tok_test_1',
      protocolVersion: '2' as const,
      syncMode: 'studio' as const,
      capabilities: ['guided_shoot'] as ('guided_shoot' | 'retouching')[],
      shoots: [
        { shootId: 'shoot_sp', title: 'Spring Editorial Session', status: 'ready' as const },
        { shootId: 'shoot_wi', title: 'Winter Studio Headshots', status: 'ready' as const },
      ],
      connectedAt: 1000,
    };

    const loadingHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[studio]}
        syncingShootKey="studio-1:shoot_sp"
        onSelectStudioShoot={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('Loading shoot…');
    expect(loadingHtml).toContain('animate-spin');
    expect(loadingHtml).toContain('aria-disabled="true"');
    expect(loadingHtml).toContain('disabled=""');

    const errorHtml = renderToStaticMarkup(
      <SetupSheet
        isOpen
        initialTab="studios"
        shot={shot}
        shotIndex={0}
        totalShots={SAMPLE_SHOOT_PACKS[0].shots.length}
        deviceTiltDeg={0}
        exposureStatus="balanced"
        connectedStudios={[studio]}
        shootLoadError={{
          shootKey: 'studio-1:shoot_sp',
          message:
            "Couldn't load this shoot from Northlight Atelier. Check the connection and try again.",
        }}
        onSelectStudioShoot={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(errorHtml).toContain('data-testid="studio-shoot-error"');
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Retry');
    expect(errorHtml).toContain(
      'Couldn&#x27;t load this shoot from Northlight Atelier. Check the connection and try again.'
    );
  });
});
