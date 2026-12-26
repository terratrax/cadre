import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { LEGACY_BACK_VIEW_PACK } from '@/src/test-fixtures/legacyBackViewPack';
import type { CapturedFrame } from '@/src/types/shoot';
import {
  ContactSheetModal,
  DELETE_CONFIRM_TIMEOUT_MS,
  resolveContactSheetDeleteAction,
  resolveContactSheetFrameFaceless,
} from './ContactSheetModal';

function makeFrame(overrides: Partial<CapturedFrame> = {}): CapturedFrame {
  return {
    id: 'frame-1',
    shotId: 'bes-2',
    shotTitle: 'Reclining Bed',
    shotIndex: 1,
    poseGroupKey: 'bes-2-reclining-bed',
    takeIndex: 1,
    uploadStatus: 'pending',
    dataUrl: 'data:image/jpeg;base64,abc',
    aspectRatio: '4:5',
    width: 540,
    height: 720,
    megapixels: 0.39,
    captureSource: 'video-canvas',
    postureScore: 100,
    expressionScore: 100,
    expressionName: 'Editorial Gaze',
    capturedAt: 1000,
    referenceImage: '/samples/pose_reclining_linen.jpg',
    ...overrides,
  };
}

describe('ContactSheetModal', () => {
  it('renders plain-English local-only privacy copy with singular/plural photo label and no IndexedDB jargon', () => {
    const oneHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame()]}
        shootScopeLabel="Editorial Back-View Session"
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(oneHtml).toContain('Your Photos');
    expect(oneHtml).not.toContain('Darkroom Contact Sheet');
    expect(oneHtml).toContain('1 photo · saved only on this device · Editorial Back-View Session');
    expect(oneHtml).not.toContain('IndexedDB');

    const twoHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'f1' }), makeFrame({ id: 'f2', takeIndex: 2 })]}
        shootScopeLabel="Editorial Back-View Session"
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(twoHtml).toContain('2 photos · saved only on this device · Editorial Back-View Session');
    expect(twoHtml).not.toContain('IndexedDB');
  });

  it('hides expression score for faceless frames and keeps it for non-faceless frames', () => {
    const backViewPack = LEGACY_BACK_VIEW_PACK;
    const windowPack = SAMPLE_SHOOT_PACKS[0];

    const facelessFrame = makeFrame({ shotId: 'bes-2', expressionName: 'Editorial Gaze' });
    expect(resolveContactSheetFrameFaceless(facelessFrame, backViewPack.shots)).toBe(true);

    const facelessHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[facelessFrame]}
        shots={backViewPack.shots}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(facelessHtml).toContain('Pose 100%');
    expect(facelessHtml).not.toContain('Editorial Gaze');

    const exprFrame = makeFrame({
      shotId: 'wle-1',
      postureScore: 92,
      expressionScore: 88,
      expressionName: 'Editorial Gaze',
    });
    expect(resolveContactSheetFrameFaceless(exprFrame, windowPack.shots)).toBe(false);

    const exprHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[exprFrame]}
        shots={windowPack.shots}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(exprHtml).toContain('Pose 92% · Editorial Gaze 88%');
  });

  it('shows human Take label and hides raw captureSource/poseGroupKey inside title attribute only', () => {
    const html = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame()]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).toContain('<details');
    expect(html).not.toContain('<details open');
    expect(html).toContain('>Details</summary>');
    expect(html).toContain('0.39 MP (540×720) · Take 1');
    expect(html).toContain('title="Source: video-canvas · Key: bes-2-reclining-bed#1"');
    // Visible text (stripping tags/attributes) must not expose developer internals
    const visibleText = html.replace(/<[^>]+>/g, ' ');
    expect(visibleText).not.toContain('video-canvas');
    expect(visibleText).not.toContain('bes-2-reclining-bed#1');
  });

  it('places Delete in primary action row ordered [Retake] [Delete] [Save Photo] and supports two-tap confirm', () => {
    const idleHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame()]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const compareIdx = idleHtml.indexOf('Compare Target');
    const retakeIdx = idleHtml.indexOf('>Retake<');
    const deleteIdx = idleHtml.indexOf('aria-label="Delete frame"');
    const saveIdx = idleHtml.indexOf('>Save Photo<');
    expect(compareIdx).toBeGreaterThan(-1);
    expect(compareIdx).toBeLessThan(retakeIdx);
    expect(retakeIdx).toBeLessThan(deleteIdx);
    expect(deleteIdx).toBeLessThan(saveIdx);

    const confirmHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame()]}
        initialConfirmDeleteId="frame-1"
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(idleHtml).toContain('aria-label="Delete frame"');
    expect(idleHtml).toContain('>Delete<');
    expect(confirmHtml).toContain('aria-label="Confirm delete frame"');
    expect(confirmHtml).toContain('>Delete?<');
    expect(confirmHtml).toContain('lucide-trash2');
    expect(DELETE_CONFIRM_TIMEOUT_MS).toBe(8_000);

    expect(resolveContactSheetDeleteAction(null, 'frame-1')).toEqual({
      action: 'arm',
      nextConfirmDeleteId: 'frame-1',
    });
    expect(resolveContactSheetDeleteAction('frame-2', 'frame-1')).toEqual({
      action: 'arm',
      nextConfirmDeleteId: 'frame-1',
    });
    expect(resolveContactSheetDeleteAction('frame-1', 'frame-1')).toEqual({
      action: 'confirm',
      nextConfirmDeleteId: null,
    });
  });

  it('uses faceless empty-state copy when all shots are non-expression-gated', () => {
    const backViewPack = LEGACY_BACK_VIEW_PACK;
    const facelessEmptyHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[]}
        shots={backViewPack.shots}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(facelessEmptyHtml).toContain(
      'Step into the viewfinder until your pose locks, or tap the shutter button to record your first frame.'
    );
    expect(facelessEmptyHtml).not.toContain('and expression');

    const exprEmptyHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[]}
        shots={SAMPLE_SHOOT_PACKS[0].shots}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(exprEmptyHtml).toContain(
      'Step into the viewfinder until your pose and expression lock, or tap the shutter button to record your first frame.'
    );
  });

  it('uses All photos strip label, moves Clear all photos into More photo actions menu, and drops Wipe Roll jargon', () => {
    const closedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'f1' }), makeFrame({ id: 'f2', takeIndex: 2 })]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(closedHtml).toContain('Your Photos');
    expect(closedHtml).not.toContain('Darkroom Contact Sheet');
    expect(closedHtml).toContain('All photos (2)');
    expect(closedHtml).not.toContain('ROLL STRIP');
    expect(closedHtml).not.toContain('Wipe Roll');
    expect(closedHtml).toContain('aria-label="More photo actions"');
    expect(closedHtml).not.toContain('Clear all photos…');
    expect(closedHtml).not.toContain('0.4MP');

    const menuOpenHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        initialMoreMenuOpen
        frames={[makeFrame({ id: 'f1' }), makeFrame({ id: 'f2', takeIndex: 2 })]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onSubmitRetouch={vi.fn(async () => ({ submissionId: 's1', uploadedCount: 1 }))}
        retouchStudios={[]}
        onClose={vi.fn()}
      />
    );
    expect(menuOpenHtml).toContain('Clear all photos…');
    expect(menuOpenHtml).toContain('Send to Retoucher');

    const connectedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'f1' })]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onSubmitRetouch={vi.fn(async () => ({ submissionId: 's1', uploadedCount: 1 }))}
        retouchStudios={[
          {
            id: 'r1',
            studioName: 'Northlight Retouch',
            endpoint: 'https://northlight.example.com',
            token: 'tok_test_1',
            protocolVersion: '2',
            syncMode: 'studio',
            capabilities: ['retouching'],
            shoots: [],
            connectedAt: 1000,
          },
        ]}
        onClose={vi.fn()}
      />
    );
    const primaryAfterDetails = connectedHtml.slice(connectedHtml.indexOf('</details>'));
    expect(primaryAfterDetails).toContain('Send to Retoucher');

    expect(closedHtml).toContain('max-h-[34vh] w-full object-contain sm:max-h-[50vh]');
    expect(closedHtml).toContain('p-3 sm:p-3.5');
    expect(closedHtml).toContain('mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#262624] pt-2 sm:mt-3 sm:pt-3');
    expect(closedHtml).toContain('p-3 md:border-l md:border-t-0 md:p-4');
    expect(closedHtml).toContain('mb-2 font-mono text-xs text-[#9E9A93] md:mb-3');
    expect(closedHtml).toContain('flex gap-2 overflow-x-auto md:grid md:grid-cols-2 md:gap-2.5');
    expect(closedHtml).toContain('group w-16 shrink-0 overflow-hidden rounded-xl border text-left transition-colors md:w-auto');
    expect(closedHtml).toContain('hidden bg-[#0E0E0D] px-2 py-1.5 md:block');
  });

  it('hides Compare Target, Pose %, and Ready badge on Free-Shoot frames', () => {
    const html = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'fs-1', freeShoot: true, uploadStatus: 'pending' })]}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).not.toContain('Compare Target');
    expect(html).not.toContain('Pose 100%');
    expect(html).not.toContain('>Ready<');
  });

  it('pins the Close contact sheet button top-right without wrapping header controls', () => {
    const html = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'f1' })]}
        shootScopeLabel="A Very Long Mobile Shoot Name That Must Wrap Cleanly"
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain(
      'flex items-start justify-between gap-3 border-b border-[#262624] px-5 py-4'
    );
    expect(html).toContain('<div class="min-w-0 flex-1">');
    expect(html).toContain('<div class="flex shrink-0 items-center gap-2">');
    expect(html).toMatch(
      /aria-label="Close contact sheet"[^>]*class="[^"]*\bshrink-0\b[^"]*"/
    );
  });

  it('renders Studio-Only disclosure, duplicates reassurance, Send All / per-shot Send, and Sent receipt after purge', () => {
    const session = {
      endpoint: 'https://studio.example.com',
      shootId: 'shoot-abc12345',
      token: 'bc2_up_test123456',
      protocolVersion: '1',
      pairedAt: 1000,
      studioName: 'Lumiere Studio',
    };

    const html = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'ram-1' }), makeFrame({ id: 'ram-2', takeIndex: 2 })]}
        pairingSession={session}
        studioName="Lumiere Studio"
        studioOnlyMode
        unsentRamCount={2}
        onSendFrame={vi.fn()}
        onUploadPending={vi.fn()}
        onSubmitShoot={vi.fn()}
        onUnpair={vi.fn()}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('Studio-Only (temporary memory, not saved on phone)');
    expect(html).toContain("Don&#x27;t stress duplicates — Lumiere Studio will sort through your takes and pick the best frames.");
    expect(html).toContain('Send All to Lumiere Studio (2)');
    expect(html).toContain('Send to Lumiere Studio');
    expect(html).toContain('Finish &amp; Submit Shoot');

    const purgedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[
          makeFrame({
            id: 'sent-1',
            dataUrl: '',
            imagePurged: true,
            uploadStatus: 'uploaded',
            remoteTakeId: 'take-9',
            sentAt: 1700000000000,
          }),
        ]}
        pairingSession={session}
        studioName="Lumiere Studio"
        studioOnlyMode
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(purgedHtml).toContain('Sent to Lumiere Studio ✓');
    expect(purgedHtml).toContain('Removed from phone memory — safely delivered to Lumiere Studio.');
    expect(purgedHtml).toContain('Sent ✓');
    expect(purgedHtml).not.toContain('Save Photo');
    expect(purgedHtml).not.toContain('aria-label="More photo actions"');

    // Also hides Save Photo when Studio-Only frame is uploaded even before imagePurged is flipped
    const uploadedNotYetPurgedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[
          makeFrame({
            id: 'sent-2',
            uploadStatus: 'uploaded',
            imagePurged: false,
          }),
        ]}
        pairingSession={session}
        studioName="Lumiere Studio"
        studioOnlyMode
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(uploadedNotYetPurgedHtml).not.toContain('Save Photo');
  });

  it('hides Save Photo and Send All for single pending Studio-Only frame, shows human shoot title, purge-aware count, and accessible shot labels', () => {
    const session = {
      endpoint: 'https://studio.example.com',
      shootId: 'shoot_sp_123456',
      token: 'bc2_up_test123456',
      protocolVersion: '2',
      pairedAt: 1000,
      studioName: 'Northlight Atelier',
    };

    const singlePendingHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'ram-1', shotIndex: 0, shotTitle: 'Collarbone Three-Quarter', takeIndex: 1 })]}
        pairingSession={session}
        studioName="Northlight Atelier"
        studioShootTitle="Spring Editorial Session"
        studioOnlyMode
        unsentRamCount={1}
        onSendFrame={vi.fn()}
        onUploadPending={vi.fn()}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(singlePendingHtml).toContain('role="dialog"');
    expect(singlePendingHtml).toContain('aria-modal="true"');
    expect(singlePendingHtml).toContain('aria-labelledby="contact-sheet-title"');
    expect(singlePendingHtml).toContain('1 photo in phone memory · 0 sent');
    expect(singlePendingHtml).toContain('Studio-Only (temporary memory, not saved on phone)');
    expect(singlePendingHtml).toContain('Northlight Atelier · Spring Editorial Session · 0/1 sent');
    expect(singlePendingHtml).not.toContain('Shoot shoot_sp');
    expect(singlePendingHtml).not.toContain('Send All to');
    expect(singlePendingHtml).not.toContain('Save Photo');
    expect(singlePendingHtml).toContain('Send to Northlight Atelier');
    expect(singlePendingHtml).toContain('Shot 1 · Collarbone Three-Quarter');
    expect(singlePendingHtml).toContain('alt="Shot 1: Collarbone Three-Quarter, Take 1"');
    expect(singlePendingHtml).toContain('aria-label="Shot 1: Collarbone Three-Quarter, Take 1"');
    expect(singlePendingHtml).toContain('aria-current="true"');
    expect(singlePendingHtml).toContain('aria-live="polite"');

    const purgedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[
          makeFrame({
            id: 'ram-1',
            shotIndex: 0,
            shotTitle: 'Collarbone Three-Quarter',
            dataUrl: '',
            imagePurged: true,
            uploadStatus: 'uploaded',
          }),
        ]}
        pairingSession={session}
        studioName="Northlight Atelier"
        studioShootTitle="Spring Editorial Session"
        studioOnlyMode
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(purgedHtml).toContain('0 photos in phone memory · 1 sent');
    expect(purgedHtml).not.toContain('Shoot shoot_sp');

    const failedHtml = renderToStaticMarkup(
      <ContactSheetModal
        isOpen
        frames={[makeFrame({ id: 'ram-err', uploadStatus: 'failed' })]}
        pairingSession={session}
        studioName="Northlight Atelier"
        studioOnlyMode
        onSendFrame={vi.fn()}
        onUploadPending={vi.fn()}
        onRetakeShot={vi.fn()}
        onDeleteFrame={vi.fn()}
        onClearAllFrames={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(failedHtml).toContain('Retry Failed (1)');
    expect(failedHtml).not.toContain(' · Shoot ');
    expect(failedHtml).not.toContain('shoot_sp');
  });
});
