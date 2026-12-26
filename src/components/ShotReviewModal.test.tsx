import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CapturedFrame } from '@/src/types/shoot';
import { CloudSyncWarningDialog } from './CloudSyncWarningDialog';
import { ShotReviewModal } from './ShotReviewModal';

const FRAME: CapturedFrame = {
  id: 'ram-10',
  shotId: 'wle-1',
  shotTitle: 'Window Light Profile',
  shotIndex: 0,
  takeIndex: 2,
  dataUrl: 'blob:ram-10',
  aspectRatio: '4:5',
  width: 1200,
  height: 1500,
  megapixels: 1.8,
  postureScore: 93,
  expressionScore: 89,
  expressionName: 'Editorial Gaze',
  capturedAt: 5000,
  uploadStatus: 'pending',
};

describe('ShotReviewModal & CloudSyncWarningDialog', () => {
  it('renders Studio-Only review controls with explicit Send, Retake, Keep in Review Tray, and Save Photo', () => {
    const html = renderToStaticMarkup(
      <ShotReviewModal
        isOpen
        frame={FRAME}
        studioName="Lumiere Studio"
        studioOnlyMode
        onSendFrame={vi.fn()}
        onRetakeFrame={vi.fn()}
        onKeepInTray={vi.fn()}
        onSaveToPhone={vi.fn()}
      />
    );

    expect(html).toContain('Studio-Only · Lumiere Studio');
    expect(html).toContain('Send to Lumiere Studio');
    expect(html).toContain('Retake');
    expect(html).toContain('Keep in Review Tray');
    expect(html).toContain('Save Photo');
    expect(html).toContain(
      'Held in temporary memory — only sent to Lumiere Studio when you tap Send, then removed from this phone.'
    );
  });

  it('shows inline retry alert when upload fails and retains photo in memory', () => {
    const html = renderToStaticMarkup(
      <ShotReviewModal
        isOpen
        frame={{ ...FRAME, uploadStatus: 'failed', uploadError: 'Network offline' }}
        studioName="Lumiere Studio"
        studioOnlyMode
        onSendFrame={vi.fn()}
        onRetakeFrame={vi.fn()}
        onKeepInTray={vi.fn()}
        onSaveToPhone={vi.fn()}
      />
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('Network offline');
    expect(html).toContain('Retry Send');
  });

  it('renders the accessible one-time iCloud / Google Photos warning dialog', () => {
    const html = renderToStaticMarkup(
      <CloudSyncWarningDialog isOpen onConfirm={vi.fn()} onCancel={vi.fn()} />
    );

    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('iCloud or Google Photos');
    expect(html).toContain('Got it, Save Photo');
    expect(html).toContain('Cancel');
  });
});
