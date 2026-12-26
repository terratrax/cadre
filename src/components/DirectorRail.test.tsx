import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type { CameraPrefs, VisionTelemetry } from '@/src/types/shoot';
import { DirectorRail, shouldDiagnosticsStartOpen, ToggleRow } from './DirectorRail';

const DEFAULT_PREFS: CameraPrefs = {
  facingMode: 'environment',
  mirrorPreview: false,
  voiceCoach: true,
  audioSonar: true,
  autoShutter: true,
  burstOnLock: false,
  skeletonOpacity: 0.7,
  showReferencePip: true,
  lensMode: '1x',
  requireReadyGesture: true,
};

const DEFAULT_TELEMETRY: VisionTelemetry = {
  postureScore: 84,
  expressionScore: 78,
  overallScore: 82,
  isBodyVisible: true,
  isFaceVisible: true,
  isLocked: false,
  lockProgress: 0,
  exposureStatus: 'balanced',
  ambientLuminance: 132,
  activeCue: 'Soften your shoulders',
  expressionCue: 'Warm smile',
  joints: [],
  detectedLandmarks: null,
  inferenceFps: 18,
  inferenceResolution: { width: 540, height: 720 },
};

function renderRail(overrides?: { simulatorEnabled?: boolean; debugHud?: boolean }) {
  const manifest = SAMPLE_SHOOT_PACKS[0];
  return renderToStaticMarkup(
    <DirectorRail
      manifest={manifest}
      activeShotIndex={0}
      activeShot={manifest.shots[0]}
      telemetry={DEFAULT_TELEMETRY}
      prefs={DEFAULT_PREFS}
      simulator={{
        enabled: overrides?.simulatorEnabled ?? false,
        postureMatch: 80,
        expressionMatch: 80,
        exposureStatus: 'balanced',
      }}
      capturedCountsByShot={{}}
      debugHud={overrides?.debugHud ?? false}
      mobileOpen={false}
      onCloseMobile={vi.fn()}
      onSelectShot={vi.fn()}
      onSelectManifest={vi.fn()}
      onOpenQRScanner={vi.fn()}
      onOpenSetupSheet={vi.fn()}
      onOpenDiagnostics={vi.fn()}
      onToggleDebugHud={vi.fn()}
      onUpdatePrefs={vi.fn()}
      onOverrideExpression={vi.fn()}
      onToggleShotGating={vi.fn()}
      onUpdateSimulator={vi.fn()}
    />
  );
}

describe('DirectorRail', () => {
  it('diagnostics disclosure is collapsed by default', () => {
    const html = renderRail();
    expect(html).toContain('Diagnostics &amp; Simulator');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Try Simulator');
    expect(html).not.toContain('Device Check (T1–T7)');
    expect(html).not.toContain('Live Debug HUD');
    expect(html).not.toContain('Tracker:');
    expect(html).not.toContain('native-1x');
  });

  it('disclosure starts open and shows Simulator Active and Active badge when simulator.enabled', () => {
    const html = renderRail({ simulatorEnabled: true });
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Active');
    expect(html).toContain('Simulator Active');
    expect(html).toContain('Device Check (T1–T7)');
    expect(html).toContain('Live Debug HUD');
  });

  it('header Scan QR is hidden on mobile but kept for desktop', () => {
    const html = renderRail();
    expect(html).toContain('hidden lg:inline-flex');
    expect(html).toContain('Scan QR');
    expect(html).toContain('Voice Director');
    expect(html).toContain('Rear-Cam Audio Sonar');
    expect(html).toContain('Hands-Free Auto-Shutter');
    expect(html).toContain('Ready Gesture Gate');
  });

  it('shouldDiagnosticsStartOpen returns true iff simulatorEnabled || debugHud', () => {
    expect(shouldDiagnosticsStartOpen({ simulatorEnabled: false, debugHud: false })).toBe(false);
    expect(shouldDiagnosticsStartOpen({ simulatorEnabled: true, debugHud: false })).toBe(true);
    expect(shouldDiagnosticsStartOpen({ simulatorEnabled: false, debugHud: true })).toBe(true);
    expect(shouldDiagnosticsStartOpen({ simulatorEnabled: true, debugHud: true })).toBe(true);
  });

  it('renders ToggleRow as role=switch with aria-label and aria-hidden ON/OFF token, flipping prefs.audioSonar cleanly', () => {
    let prefs: CameraPrefs = { ...DEFAULT_PREFS, audioSonar: true };
    const onUpdatePrefs = vi.fn((patch: Partial<CameraPrefs>) => {
      prefs = { ...prefs, ...patch };
    });

    const onHtml = renderToStaticMarkup(
      <ToggleRow
        icon={null}
        label="Rear-Cam Audio Sonar"
        detail="Rising chime for blind rear shooting"
        active={prefs.audioSonar}
        onToggle={() => onUpdatePrefs({ audioSonar: !prefs.audioSonar })}
      />
    );
    expect(onHtml).toContain('role="switch"');
    expect(onHtml).toContain('aria-checked="true"');
    expect(onHtml).toContain('aria-label="Rear-Cam Audio Sonar"');
    expect(onHtml).toContain('aria-hidden="true"');
    expect(onHtml).toContain('>ON<');

    // Simulate clicking Rear-Cam Audio Sonar toggle
    const onToggle = () => onUpdatePrefs({ audioSonar: !prefs.audioSonar });
    onToggle();
    expect(onUpdatePrefs).toHaveBeenCalledWith({ audioSonar: false });
    expect(prefs.audioSonar).toBe(false);

    const offHtml = renderToStaticMarkup(
      <ToggleRow
        icon={null}
        label="Rear-Cam Audio Sonar"
        detail="Rising chime for blind rear shooting"
        active={prefs.audioSonar}
        onToggle={() => onUpdatePrefs({ audioSonar: !prefs.audioSonar })}
      />
    );
    expect(offHtml).toContain('aria-checked="false"');
    expect(offHtml).toContain('>OFF<');
  });

  it('wraps ToggleRow label and detail without truncate and renders ON/OFF pills', () => {
    const onHtml = renderToStaticMarkup(
      <ToggleRow
        icon={null}
        label="Rear-Cam Audio Sonar"
        detail="Rising chime for blind rear shooting"
        active={true}
        onToggle={vi.fn()}
      />
    );
    expect(onHtml).not.toContain('truncate');
    expect(onHtml).toContain('leading-snug');
    expect(onHtml).toContain('rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold shrink-0 border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981]');
    expect(onHtml).toContain('>ON<');

    const offHtml = renderToStaticMarkup(
      <ToggleRow
        icon={null}
        label="Rear-Cam Audio Sonar"
        detail="Rising chime for blind rear shooting"
        active={false}
        onToggle={vi.fn()}
      />
    );
    expect(offHtml).not.toContain('truncate');
    expect(offHtml).toContain('rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold shrink-0 border-[#3A3A37] bg-[#1C1C1A] text-[#9E9A93]');
    expect(offHtml).toContain('>OFF<');
  });

  it('renders Rear-Cam Audio Sonar switch inside full DirectorRail with aria-checked and aria-label', () => {
    const html = renderRail();
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-label="Rear-Cam Audio Sonar"');
    expect(html).not.toContain('aria-pressed="true" aria-label="Rear-Cam Audio Sonar"');
  });
});
