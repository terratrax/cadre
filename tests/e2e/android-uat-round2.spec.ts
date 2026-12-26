import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { buildAllUatVideos } from '../../scripts/android-kvm/build-uat-videos.mjs';
import {
  appendUniqueFrames,
  appendUniqueSpokenCues,
  auditDomLayoutAndTouchTargets,
  backgroundAndResumeChrome,
  clearSpokenCues,
  connectBootedEmulator,
  type DetailedStoredFrame,
  elapsedSinceBootSec,
  type EmulatorSession,
  getSpokenCues,
  launchAndroidChromePage,
  readDebugHudText,
  readDetailedIndexedDbFrames,
  removeAdbReverse,
  resetAndroidOriginState,
  saveUatReport,
  saveUatScreenshot,
  seedIndexedDbFrames,
  setEmulatorRotation,
  setupAdbReverse,
  type SpokenCueEntry,
  startEmulatorTiltStream,
  startEphemeralBc2Server,
  stopAndroidEmulator,
  UAT_ROUND2_RESULTS_ROOT,
  type UatSessionReport,
  waitForAndroidCameraAndTracker,
} from './helpers/androidUat';

const UAT_MEDIA_DIR = process.env.CADRE_UAT_MEDIA_DIR || '/tmp/cadre-uat-media';
const mediaPath = (name: string) => path.join(UAT_MEDIA_DIR, name);
const videoFixturePath = (name: string) =>
  path.resolve(import.meta.dirname, 'fixtures/videos', name);

async function sampleUntil(
  page: Page,
  bootStartEpochMs: number,
  hudTimeline: UatSessionReport['hudTimeline'],
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 800
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hud = await readDebugHudText(page);
    const header = (await page.locator('header').textContent().catch(() => '')) ?? '';
    if (hud) {
      hudTimeline.push({
        atSec: elapsedSinceBootSec(bootStartEpochMs),
        header: header.replace(/\s+/g, ' ').trim(),
        hud,
      });
    }
    if (await predicate()) {
      return true;
    }
    await page.waitForTimeout(intervalMs);
  }
  return false;
}

async function dismissSetupSheetIfOpen(page: Page): Promise<void> {
  const startBtn = page.getByRole('button', { name: 'Start Guided Capture' });
  if (await startBtn.isVisible().catch(() => false)) {
    await startBtn.click();
  }
}

async function setAutoShutter(page: Page, enabled: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Open director controls' }).click();
  const toggle = page.getByRole('button', { name: /Hands-Free Auto-Shutter/ }).last();
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  const text = (await toggle.textContent()) ?? '';
  const currentlyOn = text.includes('ON');
  if (currentlyOn !== enabled) {
    await toggle.click();
    await expect(toggle).toContainText(enabled ? 'ON' : 'OFF');
  }
  await page.getByRole('button', { name: 'Close director panel' }).click();
}

async function setBurstOnLock(page: Page, enabled: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Open director controls' }).click();
  const toggle = page.getByRole('button', { name: /Burst-on-Lock \(3 Frames\)/ }).last();
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  const text = (await toggle.textContent()) ?? '';
  const currentlyOn = text.includes('ON');
  if (currentlyOn !== enabled) {
    await toggle.click();
    await expect(toggle).toContainText(enabled ? 'ON' : 'OFF');
  }
  await page.getByRole('button', { name: 'Close director panel' }).click();
}

function parseHudLuminance(hud: string): { status: string; lum: number } | null {
  const m = hud.match(/Light:\s*([a-z-]+)\s*\(lum\s*(\d+)\)/i);
  if (!m) return null;
  return { status: m[1]!, lum: Number(m[2]) };
}

async function waitForCountdownVisible(page: Page, timeoutMs = 20_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await page.evaluate(() => {
      const holdLabel = Array.from(document.querySelectorAll('span')).find(
        (el) => el.textContent?.trim() === 'HOLD POSE & EXPRESSION'
      );
      if (!holdLabel || !holdLabel.parentElement) return null;
      const numSpan = holdLabel.parentElement.querySelector('span.text-8xl');
      return numSpan?.textContent?.trim() ?? 'countdown';
    });
    if (val) return val;
    await page.waitForTimeout(120);
  }
  return null;
}

test.describe.serial('Android KVM Round 2 UAT Suite (cadre_pixel_api35)', () => {
  let activeSession: EmulatorSession | null = null;

  test.beforeAll(() => {
    buildAllUatVideos();
  });

  test.afterAll(() => {
    if (activeSession) {
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  // ===========================================================================
  // BOOT 1 — Round 1 Gate Stress-Tests (Glare Boundary & Wrong-Direction Edge)
  // ===========================================================================
  test('Boot 1 · Glare Boundary (216..224 vs >=225) & Wrong-Direction Edge Turns', async () => {
    test.setTimeout(360_000);

    activeSession = await connectBootedEmulator(
      mediaPath('uat-r2-glare-boundary.mp4'),
      mediaPath('uat-r2-wrong-dir-edge.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];

    try {
      // 1A: Glare boundary on wle-3 (uat-r2-glare-boundary.mp4)
      await resetAndroidOriginState(page, { clearServiceWorkers: true });
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      // First sample both Segment A (lum < 225) and Segment B (lum >= 225) with auto-shutter OFF
      await setAutoShutter(page, false);
      await clearSpokenCues(page);

      let sawNonBlockingBright = false;
      let nonBlockingLum = 0;
      let sawBlockingGlare = false;
      let blockingLum = 0;
      let blockingShotTaken = false;
      let nonBlockingShotTaken = false;

      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          const parsed = parseHudLuminance(hud);
          if (parsed && parsed.status === 'bright') {
            if (parsed.lum < 225 && !sawNonBlockingBright) {
              sawNonBlockingBright = true;
              nonBlockingLum = parsed.lum;
              if (!nonBlockingShotTaken) {
                screenshots.push(
                  await saveUatScreenshot(
                    page,
                    'boot1-gate-glare-wrongdir',
                    '01-glare-nonblocking-216-224',
                    UAT_ROUND2_RESULTS_ROOT
                  )
                );
                nonBlockingShotTaken = true;
              }
            }
            if (parsed.lum >= 225 && !sawBlockingGlare) {
              sawBlockingGlare = true;
              blockingLum = parsed.lum;
              if (!blockingShotTaken) {
                screenshots.push(
                  await saveUatScreenshot(
                    page,
                    'boot1-gate-glare-wrongdir',
                    '02-glare-blocking-225plus',
                    UAT_ROUND2_RESULTS_ROOT
                  )
                );
                blockingShotTaken = true;
              }
            }
          }
          return sawNonBlockingBright && sawBlockingGlare;
        },
        36_000,
        400
      );

      // Now synchronize to Segment B (lum >= 225), arm Auto-Shutter, verify 0 captures while lum >= 225,
      // then verify auto-capture succeeds when Segment A (lum < 225) enters!
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const parsed = parseHudLuminance(await readDebugHudText(page));
          return Boolean(parsed && parsed.status === 'bright' && parsed.lum >= 225);
        },
        32_000,
        350
      );
      await clearSpokenCues(page);
      await setAutoShutter(page, true);

      let capturedDuringHighGlare = false;
      let capturedDuringLowBright = false;
      let sawSpokenGlareWarning = false;

      const glareDeadline = Date.now() + 34_000;
      while (Date.now() < glareDeadline) {
        const hud = await readDebugHudText(page);
        const parsed = parseHudLuminance(hud);
        const frames = await readDetailedIndexedDbFrames(page);
        const cues = await getSpokenCues(page);
        if (cues.some((c) => /Bright glare/i.test(c.text))) {
          sawSpokenGlareWarning = true;
        }
        if (parsed && parsed.lum >= 225 && frames.length > 0 && !capturedDuringLowBright) {
          capturedDuringHighGlare = true;
        }
        if (frames.length > 0 && !capturedDuringHighGlare) {
          capturedDuringLowBright = true;
          break;
        }
        await page.waitForTimeout(350);
      }

      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot1-gate-glare-wrongdir',
          '03-glare-after-recovery',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      const glareOk =
        sawNonBlockingBright &&
        sawBlockingGlare &&
        !capturedDuringHighGlare &&
        capturedDuringLowBright;

      findings.push({
        id: 'R2-GATE-GLARE-BOUNDARY',
        status: glareOk ? 'pass' : 'bug',
        summary: `Glare boundary on wle-3: nonBlocking(lum=${nonBlockingLum})=${sawNonBlockingBright}, blocking(lum=${blockingLum})=${sawBlockingGlare}, capturedDuring>=225=${capturedDuringHighGlare}, capturedDuring<225=${capturedDuringLowBright}, spokenGlare=${sawSpokenGlareWarning}`,
      });
      expect(glareOk).toBe(true);

      // 1B: Wrong-Direction Edge Angles (uat-r2-wrong-dir-edge.mp4 on front camera)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=legacy-back-view-session&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      await setAutoShutter(page, false);
      await clearSpokenCues(page);

      const bes1Observations: Array<{ atSec: number; hud: string }> = [];
      let sawBes1RejectedFrontal = false;
      let sawBes1BackLock = false;
      const bes1Deadline = Date.now() + 38_000;
      while (Date.now() < bes1Deadline) {
        const hud = await readDebugHudText(page);
        if (hud) {
          bes1Observations.push({
            atSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
            hud,
          });
          hudTimeline.push({
            atSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
            header: 'bes-1-edge',
            hud,
          });
          if (hud.includes('Turn your back toward the camera') && hud.includes('Lock NO')) {
            if (!sawBes1RejectedFrontal) {
              screenshots.push(
                await saveUatScreenshot(
                  page,
                  'boot1-gate-glare-wrongdir',
                  '04-bes1-wrong-dir-edge',
                  UAT_ROUND2_RESULTS_ROOT
                )
              );
            }
            sawBes1RejectedFrontal = true;
          }
          if (hud.includes('Lock YES') && !hud.includes('Turn your back')) {
            if (!sawBes1BackLock) {
              screenshots.push(
                await saveUatScreenshot(
                  page,
                  'boot1-gate-glare-wrongdir',
                  '05-bes1-back-lock',
                  UAT_ROUND2_RESULTS_ROOT
                )
              );
            }
            sawBes1BackLock = true;
          }
        }
        await page.waitForTimeout(900);
      }

      // Now enable auto-shutter on bes-1 to verify capture succeeds
      await setAutoShutter(page, true);
      let bes1AutoCaptured = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.some((f) => f.shotId === 'bes-1')) {
            bes1AutoCaptured = true;
            return true;
          }
          return false;
        },
        38_000,
        700
      );

      findings.push({
        id: 'R2-GATE-WRONG-DIR-BES1',
        status: sawBes1RejectedFrontal && sawBes1BackLock && bes1AutoCaptured ? 'pass' : 'bug',
        summary: `bes-1 wrong-dir edge (3/4 -> back -> frontal): rejectedFace=${sawBes1RejectedFrontal}, backLock=${sawBes1BackLock}, autoCaptured=${bes1AutoCaptured}`,
        evidence: `samples=${bes1Observations.length}`,
      });
      expect(sawBes1RejectedFrontal && sawBes1BackLock && bes1AutoCaptured).toBe(true);

      // Now switch to wle-3 (frontal expression-gated) on the same front uat-r2-wrong-dir-edge.mp4 stream
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      await setAutoShutter(page, false);

      let sawWle3TurnToFace = false;
      let sawWle3FrontalLock = false;
      const wle3EdgeDeadline = Date.now() + 38_000;
      while (Date.now() < wle3EdgeDeadline) {
        const hud = await readDebugHudText(page);
        if (hud) {
          hudTimeline.push({
            atSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
            header: 'wle-3-edge',
            hud,
          });
          if (hud.includes('Turn to face the camera')) {
            if (!sawWle3TurnToFace) {
              screenshots.push(
                await saveUatScreenshot(
                  page,
                  'boot1-gate-glare-wrongdir',
                  '06-wle3-turn-to-face',
                  UAT_ROUND2_RESULTS_ROOT
                )
              );
            }
            sawWle3TurnToFace = true;
          }
          if (hud.includes('Lock YES')) {
            sawWle3FrontalLock = true;
          }
        }
        await page.waitForTimeout(900);
      }

      findings.push({
        id: 'R2-GATE-WRONG-DIR-WLE3',
        status: sawWle3TurnToFace && sawWle3FrontalLock ? 'pass' : 'bug',
        summary: `wle-3 wrong-dir edge (3/4 -> back -> frontal): turnToFaceCue=${sawWle3TurnToFace}, frontalLock=${sawWle3FrontalLock}`,
      });
      expect(sawWle3TurnToFace && sawWle3FrontalLock).toBe(true);

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport(
        'boot1-gate-glare-wrongdir',
        'boot1-glare-wrongdir',
        {
          persona: 'Round 2 Boot 1 — Glare Boundary & Wrong-Direction Edge',
          packId: 'window-light-editorial / legacy-back-view-session',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        },
        UAT_ROUND2_RESULTS_ROOT
      );
    } finally {
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  // ===========================================================================
  // BOOT 2 — Round 1 Gate Stress-Tests (Tilt ±10° & Modal/Drawer Suppression)
  // ===========================================================================
  test('Boot 2 · Tilt ±10° Boundary/Oscillation & All-Modal/Mid-Countdown Suppression', async () => {
    test.setTimeout(360_000);

    activeSession = await connectBootedEmulator(
      videoFixturePath('05-serene-chin-tilt.mp4'),
      videoFixturePath('02-warm-smile.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];
    let tiltStream: ReturnType<typeof startEmulatorTiltStream> | null = null;

    try {
      // 2A: Exact ±10° Tilt Gate Boundary on wle-3 (shot.camera.tiltDeg = 4)
      await resetAndroidOriginState(page, { clearServiceWorkers: true });
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');
      await clearSpokenCues(page);

      // +11° delta: pitch = 105 -> deviceTiltDeg = +15 -> diff = +11 -> MUST BLOCK
      tiltStream = startEmulatorTiltStream(activeSession.serial, 105, { exact: true });
      let sawPlus11DownCue = false;
      let plus11Spoken = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          const cues = await getSpokenCues(page);
          if (hud.includes('Tilt phone slightly down to level') && hud.includes('Lock NO')) {
            sawPlus11DownCue = true;
          }
          if (cues.some((c) => c.text.includes('Tilt phone slightly down to level'))) {
            plus11Spoken = true;
          }
          return sawPlus11DownCue && plus11Spoken;
        },
        12_000,
        350
      );
      await page.waitForTimeout(3500);
      const framesAtPlus11 = (await readDetailedIndexedDbFrames(page)).length;
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot2-tilt-modals',
          '01-tilt-plus11-blocked',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // -11° delta: pitch = 83 -> deviceTiltDeg = -7 -> diff = -11 -> MUST BLOCK
      await clearSpokenCues(page);
      tiltStream.setExactPitchDeg(83);
      let sawMinus11UpCue = false;
      let minus11Spoken = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          const cues = await getSpokenCues(page);
          if (hud.includes('Tilt phone slightly up to level') && hud.includes('Lock NO')) {
            sawMinus11UpCue = true;
          }
          if (cues.some((c) => c.text.includes('Tilt phone slightly up to level'))) {
            minus11Spoken = true;
          }
          return sawMinus11UpCue && minus11Spoken;
        },
        12_000,
        350
      );
      await page.waitForTimeout(3500);
      const framesAtMinus11 = (await readDetailedIndexedDbFrames(page)).length;
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot2-tilt-modals',
          '02-tilt-minus11-blocked',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // +9° delta: pitch = 103 -> deviceTiltDeg = +13 -> diff = +9 -> MUST ALLOW & CAPTURE
      await clearSpokenCues(page);
      tiltStream.setExactPitchDeg(103);
      let plus9Captured = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.length > 0) {
            plus9Captured = true;
            return true;
          }
          return false;
        },
        24_000,
        500
      );
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot2-tilt-modals',
          '03-tilt-plus9-captured',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // Rapid tilt oscillation (+9° <-> +12° every 350ms) during countdown
      await page.waitForTimeout(2000);
      if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
        await page.getByRole('button', { name: 'Retake Current Shot' }).click();
      } else {
        await page.getByRole('button', { name: 'Retake' }).click().catch(() => {});
      }
      await clearSpokenCues(page);
      const framesBeforeOsc = (await readDetailedIndexedDbFrames(page)).length;
      tiltStream.setExactPitchDeg(103); // +9° delta (allowed)
      const oscCountdown = await waitForCountdownVisible(page, 18_000);
      let oscAborted = false;
      if (oscCountdown) {
        for (let step = 0; step < 12; step += 1) {
          tiltStream.setExactPitchDeg(step % 2 === 0 ? 106 : 103); // +12° <-> +9°
          await page.waitForTimeout(350);
          const cues = await getSpokenCues(page);
          if (cues.some((c) => c.text.includes('Moved — hold still and try again'))) {
            oscAborted = true;
            break;
          }
        }
      }
      await page.waitForTimeout(600);
      const framesAfterOsc = (await readDetailedIndexedDbFrames(page)).length - framesBeforeOsc;

      const tiltOk =
        sawPlus11DownCue &&
        framesAtPlus11 === 0 &&
        sawMinus11UpCue &&
        framesAtMinus11 === 0 &&
        plus9Captured;

      findings.push({
        id: 'R2-GATE-TILT-BOUNDARY',
        status: tiltOk ? 'pass' : 'bug',
        summary: `wle-3 (tiltDeg=4) tilt stress: +11°(cue=${sawPlus11DownCue}, spoken=${plus11Spoken}, frames=${framesAtPlus11}), -11°(cue=${sawMinus11UpCue}, spoken=${minus11Spoken}, frames=${framesAtMinus11}), +9°(captured=${plus9Captured}), osc(sawCountdown=${Boolean(oscCountdown)}, aborted=${oscAborted}, framesAfterOsc=${framesAfterOsc})`,
      });
      expect(tiltOk).toBe(true);

      // Also reset emulator sensor back to 90° and give 300ms for socket flush
      tiltStream.stop();
      tiltStream = null;
      await page.waitForTimeout(300);

      // 2B: Modal & Drawer Suppression Across All 5 Modals + Mid-Countdown Open
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      const modalSuppressResults: Array<{ modal: string; capturedWhileOpen: number }> = [];

      // 1. SetupSheet
      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible();
      await page.waitForTimeout(5500);
      modalSuppressResults.push({
        modal: 'SetupSheet',
        capturedWhileOpen: (await readDetailedIndexedDbFrames(page)).length,
      });
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      // 2. Mobile DirectorRail
      await page.getByRole('button', { name: 'Open director controls' }).click();
      await expect(page.getByRole('button', { name: 'Close director panel' })).toBeVisible();
      await page.waitForTimeout(5500);
      modalSuppressResults.push({
        modal: 'DirectorRail',
        capturedWhileOpen: (await readDetailedIndexedDbFrames(page)).length,
      });
      await page.getByRole('button', { name: 'Close director panel' }).click();

      // 3. ContactSheetModal
      await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
      await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
      await page.waitForTimeout(5500);
      modalSuppressResults.push({
        modal: 'ContactSheetModal',
        capturedWhileOpen: (await readDetailedIndexedDbFrames(page)).length,
      });
      await page.getByRole('button', { name: 'Close contact sheet' }).click();

      // 4. QRScannerModal (also verify releaseCamera restarts camera cleanly)
      await page.getByRole('button', { name: 'Scan photoshoot QR code' }).click();
      await expect(page.getByText('Load Shoot via QR')).toBeVisible();
      await page.waitForTimeout(5500);
      modalSuppressResults.push({
        modal: 'QRScannerModal',
        capturedWhileOpen: (await readDetailedIndexedDbFrames(page)).length,
      });
      await page.getByRole('button', { name: 'Close QR loader' }).click();
      const postQrDims = await waitForAndroidCameraAndTracker(page);

      // 5. DiagnosticsModal
      await page.getByRole('button', { name: 'Open director controls' }).click();
      await page.getByRole('button', { name: /Device Check \(T1–T7\)/ }).click();
      await expect(page.getByText('On-Device Verification (T1–T7)')).toBeVisible();
      await page.waitForTimeout(5500);
      modalSuppressResults.push({
        modal: 'DiagnosticsModal',
        capturedWhileOpen: (await readDetailedIndexedDbFrames(page)).length,
      });
      await page.getByRole('button', { name: 'Close diagnostics harness' }).click();

      // Mid-countdown open suppression (SetupSheet, DirectorRail, ContactSheetModal)
      const midCountdownResults: Array<{
        modal: string;
        countdownSeen: string | null;
        framesAfterWait: number;
        phantomAfterClose: number;
      }> = [];

      const runMidCountdownModalCheck = async (
        modalName: string,
        openFn: () => Promise<void>,
        closeFn: () => Promise<void>
      ) => {
        // Ensure clean uncaptured wle-3
        if ((await readDetailedIndexedDbFrames(page)).length > 0) {
          await resetAndroidOriginState(page);
          await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
          await page.getByRole('button', { name: 'Start Guided Capture' }).click();
          await waitForAndroidCameraAndTracker(page);
          await page.getByRole('button', { name: 'Next shot' }).click();
          await page.getByRole('button', { name: 'Next shot' }).click();
        }
        const seen = await waitForCountdownVisible(page, 20_000);
        const beforeCount = (await readDetailedIndexedDbFrames(page)).length;
        await openFn();
        await page.waitForTimeout(3500);
        const duringCount = (await readDetailedIndexedDbFrames(page)).length;
        await closeFn();
        await page.waitForTimeout(500);
        const rightAfterCloseCount = (await readDetailedIndexedDbFrames(page)).length;
        midCountdownResults.push({
          modal: modalName,
          countdownSeen: seen,
          framesAfterWait: duringCount - beforeCount,
          phantomAfterClose: rightAfterCloseCount - duringCount,
        });
      };

      await runMidCountdownModalCheck(
        'SetupSheet',
        () => page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click(),
        () => page.getByRole('button', { name: 'Start Guided Capture' }).click()
      );
      await runMidCountdownModalCheck(
        'DirectorRail',
        () => page.getByRole('button', { name: 'Open director controls' }).click(),
        () => page.getByRole('button', { name: 'Close director panel' }).click()
      );
      await runMidCountdownModalCheck(
        'ContactSheetModal',
        () => page.getByRole('button', { name: /Open Contact Sheet/ }).click(),
        () => page.getByRole('button', { name: 'Close contact sheet' }).click()
      );
      await runMidCountdownModalCheck(
        'QRScannerModal',
        () => page.getByRole('button', { name: 'Scan photoshoot QR code' }).click(),
        () => page.getByRole('button', { name: 'Close QR loader' }).click()
      );

      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot2-tilt-modals',
          '04-modal-suppression-complete',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      const allModalsClean =
        modalSuppressResults.every((r) => r.capturedWhileOpen === 0) &&
        postQrDims.videoWidth > 0 &&
        midCountdownResults.every(
          (r) => Boolean(r.countdownSeen) && r.framesAfterWait === 0 && r.phantomAfterClose === 0
        );
      expect(allModalsClean).toBe(true);

      findings.push({
        id: 'R2-GATE-MODAL-SUPPRESSION',
        status: allModalsClean ? 'pass' : 'bug',
        summary: `5-modal suppression: ${JSON.stringify(modalSuppressResults)}, postQrCam=${postQrDims.videoWidth}x${postQrDims.videoHeight}, midCountdown=${JSON.stringify(midCountdownResults)}`,
      });

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport(
        'boot2-tilt-modals',
        'boot2-tilt-modals',
        {
          persona: 'Round 2 Boot 2 — Tilt ±10° & Modal Suppression',
          packId: 'window-light-editorial',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        },
        UAT_ROUND2_RESULTS_ROOT
      );
    } finally {
      if (tiltStream) tiltStream.stop();
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  // ===========================================================================
  // BOOT 3 — Untested Mobile Journeys Part A
  // ===========================================================================
  test('Boot 3 · Burst-on-Lock, 1x/2x Lens Toggle, Mid-Countdown Flip, & Landscape Rotation', async () => {
    test.setTimeout(420_000);

    activeSession = await connectBootedEmulator(
      videoFixturePath('05-serene-chin-tilt.mp4'),
      videoFixturePath('02-warm-smile.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];

    try {
      // 3A: Burst-on-Lock (3-Frame Burst) + Contact Sheet Picking, Compare Target, Deletion & 12-Take Quota
      await resetAndroidOriginState(page, { clearServiceWorkers: true });
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      await setBurstOnLock(page, true);
      await clearSpokenCues(page);

      let sawBurstBanner = false;
      let burstSaved = false;
      const burstDeadline = Date.now() + 30_000;
      while (Date.now() < burstDeadline) {
        const banner = await page
          .locator('div')
          .filter({ hasText: /^Burst \d+\/3/ })
          .first()
          .isVisible()
          .catch(() => false);
        if (banner && !sawBurstBanner) {
          sawBurstBanner = true;
          screenshots.push(
            await saveUatScreenshot(
              page,
              'boot3-journeys-a',
              '01-burst-banner-in-progress',
              UAT_ROUND2_RESULTS_ROOT
            )
          );
        }
        const frames = await readDetailedIndexedDbFrames(page);
        if (frames.length >= 3) {
          burstSaved = true;
          break;
        }
        await page.waitForTimeout(250);
      }

      const rearBurstFrames = await readDetailedIndexedDbFrames(page);
      await expect
        .poll(
          async () => (await getSpokenCues(page)).some((c) => c.text.includes('Burst saved')),
          { timeout: 4000 }
        )
        .toBe(true);
      const rearBurstCues = await getSpokenCues(page);
      const spokeChinCue = rearBurstCues.some((c) =>
        c.text.includes('Softly turn your chin slightly')
      );
      const spokeBurstSaved = rearBurstCues.some((c) => c.text.includes('Burst saved'));
      const uniqueBurstGroups = new Set(rearBurstFrames.map((f) => f.burstGroupId).filter(Boolean));
      const burstSharpnessValues = rearBurstFrames.map((f) => ({
        idx: f.burstIndex,
        sharpnessScore: f.sharpnessScore,
        softFocusWarning: f.softFocusWarning,
      }));
      expect(burstSaved && rearBurstFrames.length === 3 && uniqueBurstGroups.size === 1).toBe(true);
      expect(spokeBurstSaved).toBe(true);
      for (const v of burstSharpnessValues) {
        expect(typeof v.sharpnessScore === 'number' && v.sharpnessScore > 0).toBe(true);
      }

      findings.push({
        id: 'R2-BURST-REAR-3FRAME',
        status:
          burstSaved && rearBurstFrames.length === 3 && uniqueBurstGroups.size === 1 && spokeBurstSaved
            ? 'pass'
            : 'bug',
        summary: `Rear Burst-on-Lock on wle-3: count=${rearBurstFrames.length}, bannerSeen=${sawBurstBanner}, sharedGroup=${uniqueBurstGroups.size === 1}, indices=${rearBurstFrames.map((f) => `${f.burstIndex}/${f.burstTotal}#${f.takeIndex}`).join(',')}, spokeChin=${spokeChinCue}, spokeBurstSaved=${spokeBurstSaved}, sharpness=${JSON.stringify(burstSharpnessValues)}`,
      });

      // Open ContactSheetModal: pick 1/3 -> 2/3 -> 3/3, toggle Compare Target, delete 2 frames keeping 1
      if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
        await page.getByRole('button', { name: /Review Contact Sheet/ }).click();
      } else {
        await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
      }
      await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
      await expect(page.getByText('ROLL STRIP (3)')).toBeVisible();
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '02-contact-sheet-burst-3',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // Click Compare Target
      await page.getByRole('button', { name: 'Compare Target' }).click();
      await expect(page.getByRole('button', { name: 'Hide Target' })).toBeVisible();
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '03-contact-sheet-compare-target',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // Select filmstrip thumbnails and delete 2 frames
      const filmstripBtns = page
        .getByText(/ROLL STRIP/)
        .locator('..')
        .locator('button');
      const filmstripCount = await filmstripBtns.count();
      if (filmstripCount >= 3) {
        await filmstripBtns.nth(0).click();
        await filmstripBtns.nth(1).click();
        await filmstripBtns.nth(2).click();
      }
      await page.getByRole('button', { name: 'Delete frame' }).click();
      await page.getByRole('button', { name: 'Delete frame' }).click();
      await expect(page.getByText('1 capture stored in IndexedDB roll')).toBeVisible();
      const contactAudit = await auditDomLayoutAndTouchTargets(page);
      await page.getByRole('button', { name: 'Close contact sheet' }).click();
      expect(contactAudit.undersizedButtons).toEqual([]);

      findings.push({
        id: 'R2-BURST-CONTACT-SHEET',
        status: filmstripCount === 3 && contactAudit.undersizedButtons.length === 0 ? 'pass' : 'bug',
        summary: `ContactSheet burst review: filmstripCount=${filmstripCount}, CompareTarget toggled, deleted 2 leaving 1, undersizedButtonsInContactSheet=${JSON.stringify(contactAudit.undersizedButtons)}`,
      });

      // Test 12-take quota cap with Burst-on-Lock: seed 10 takes on wle-3 -> trigger burst -> caps at 2 frames (12/12)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await seedIndexedDbFrames(page, {
        shootId: 'window-light-editorial',
        shotId: 'wle-3',
        poseGroupKey: 'pose-03-wle-3',
        shotTitle: 'Serene Window Lean',
        shotIndex: 2,
        count: 10,
      });
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Takes 10/12');
      await setBurstOnLock(page, true);
      // Trigger manual shutter or wait for Retake -> manual shutter is clean because 10/12 already hydrated Auto: CAPTURED
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 15_000 })
        .toBe(12);
      const cappedFrames = await readDetailedIndexedDbFrames(page);
      const newlyAddedBurst = cappedFrames.filter((f) => !f.id.startsWith('uat-seed-'));
      if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
        await page.getByRole('button', { name: 'Retake Current Shot' }).click();
      }
      const shutterDisabledAt12 = await page
        .getByRole('button', { name: 'Capture photo now' })
        .isDisabled();
      const timerDisabledAt12 = await page
        .getByRole('button', { name: 'Start 3 second timer capture' })
        .isDisabled();
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '04-burst-12take-cap',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      findings.push({
        id: 'R2-BURST-QUOTA-CAP',
        status:
          newlyAddedBurst.length === 2 && shutterDisabledAt12 && timerDisabledAt12 ? 'pass' : 'bug',
        summary: `Burst-on-Lock with 10/12 existing takes capped at ${newlyAddedBurst.length} new frames (total=${cappedFrames.length}/12, shutterDisabled=${shutterDisabledAt12}, timerDisabled=${timerDisabledAt12})`,
      });
      expect(newlyAddedBurst.length === 2 && shutterDisabledAt12 && timerDisabledAt12).toBe(true);

      // Also test front-camera 3-frame burst on fsp-1 (02-warm-smile.mp4)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, cappedFrames);
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=founder-studio-portraits&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await setBurstOnLock(page, true);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      await clearSpokenCues(page);

      let frontBurstCount = 0;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const frames = await readDetailedIndexedDbFrames(page);
          frontBurstCount = frames.length;
          return frames.length >= 3;
        },
        30_000,
        400
      );
      const frontBurstCues = await getSpokenCues(page);
      const frontBurstSavedCue = frontBurstCues.some((c) => c.text.includes('Burst saved'));
      findings.push({
        id: 'R2-BURST-FRONT-FSP1',
        status: frontBurstCount === 3 ? 'pass' : 'bug',
        summary: `Front Burst-on-Lock on fsp-1 (shot 1/2): captured=${frontBurstCount}, spokeBurstSaved=${frontBurstSavedCue}`,
      });
      expect(frontBurstCount).toBe(3);

      // 3B: 1x <-> 2x Lens Toggle During Live Guided Capture
      appendUniqueSpokenCues(allSpokenCues, frontBurstCues);
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      // Capture 1x frame on wle-1
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 10_000 })
        .toBe(1);

      const videoStyle1x = await page.evaluate(() => {
        const v = document.querySelector('video');
        return v ? { transform: getComputedStyle(v).transform, w: v.videoWidth, h: v.videoHeight } : null;
      });

      // Toggle 2x via Header button
      await page.getByRole('button', { name: 'Toggle 1x or 2x lens' }).click();
      await expect(page.getByRole('button', { name: 'Toggle 1x or 2x lens' })).toContainText('2x');

      // Inspect DirectorRail 2x status
      await page.getByRole('button', { name: 'Open director controls' }).click();
      const railLensModeText = await page
        .locator('section', { hasText: 'Lens & Shot Gating' })
        .last()
        .textContent();
      await page.getByRole('button', { name: '1x (24mm)' }).last().click();
      await expect(page.getByRole('button', { name: '1x (24mm)' }).last()).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await page.getByRole('button', { name: '2x (50mm)' }).last().click();
      await expect(page.getByRole('button', { name: '2x (50mm)' }).last()).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await page.getByRole('button', { name: 'Close director panel' }).click();

      // Inspect SetupSheet Capture Lens
      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      const setupLensText = await page
        .getByText('Capture Lens')
        .locator('..')
        .locator('..')
        .textContent()
        .catch(() => '');
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '05-lens-2x-setup-sheet',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      await expect
        .poll(() =>
          page.evaluate(() => {
            const v = document.querySelector('video');
            return v ? getComputedStyle(v).transform : null;
          })
        )
        .toBe('matrix(2, 0, 0, 2, 0, 0)');

      const videoStyle2x = await page.evaluate(() => {
        const v = document.querySelector('video');
        return v ? { transform: getComputedStyle(v).transform, w: v.videoWidth, h: v.videoHeight } : null;
      });

      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 10_000 })
        .toBe(2);

      const lensFrames = await readDetailedIndexedDbFrames(page);
      const frame1x = lensFrames.find((f) => f.takeIndex === 1);
      const frame2x = lensFrames.find((f) => f.takeIndex === 2);
      const previewZoomed =
        videoStyle2x?.transform !== videoStyle1x?.transform &&
        videoStyle2x?.transform !== 'none';
      const captured2xZoomedOrTagged =
        frame2x?.lensMode === '2x' && Boolean(frame2x && frame1x && frame2x.width < frame1x.width);

      // Also verify mirrored front-camera 2x keeps -scale-x-100 alongside matrix(2, 0, 0, 2, 0, 0)
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const v = document.querySelector('video');
            return v
              ? {
                  hasMirrorClass: v.className.includes('-scale-x-100'),
                  transform: getComputedStyle(v).transform,
                }
              : null;
          })
        )
        .toEqual({ hasMirrorClass: true, transform: 'matrix(2, 0, 0, 2, 0, 0)' });
      const front2xVideo = await page.evaluate(() => {
        const v = document.querySelector('video');
        return v
          ? {
              hasMirrorClass: v.className.includes('-scale-x-100'),
              transform: getComputedStyle(v).transform,
            }
          : null;
      });
      expect(previewZoomed).toBe(true);
      expect(captured2xZoomedOrTagged).toBe(true);
      expect(front2xVideo?.hasMirrorClass).toBe(true);
      expect(front2xVideo?.transform).toBe('matrix(2, 0, 0, 2, 0, 0)');

      findings.push({
        id: 'R2-LENS-1X-2X-TOGGLE',
        status:
          previewZoomed &&
          captured2xZoomedOrTagged &&
          front2xVideo?.hasMirrorClass &&
          front2xVideo?.transform === 'matrix(2, 0, 0, 2, 0, 0)'
            ? 'pass'
            : 'bug',
        summary: `1x<->2x toggle: railText="${railLensModeText?.replace(/\s+/g, ' ').trim().slice(0, 90)}", setupLens="${setupLensText?.replace(/\s+/g, ' ').trim().slice(0, 80)}", videoTransform1x=${videoStyle1x?.transform}, videoTransform2x=${videoStyle2x?.transform}, front2x=${JSON.stringify(front2xVideo)}, frame1x=${frame1x?.width}x${frame1x?.height}(${frame1x?.lensMode}), frame2x=${frame2x?.width}x${frame2x?.height}(${frame2x?.lensMode})`,
      });

      // 3C: Mid-Countdown Rear <-> Front Flip (both directions)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, lensFrames);
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();

      const rearFlipCd = await waitForCountdownVisible(page, 20_000);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      const framesAfterRearToFront = await readDetailedIndexedDbFrames(page);
      const rearCancelledCleanly = framesAfterRearToFront.length === 0;

      // Switch pack to fsp-1 (locking front pose) and trigger mid-countdown Front -> Rear flip
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=founder-studio-portraits&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      const frontFlipCd = await waitForCountdownVisible(page, 20_000);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam environment (m=false)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      const framesAfterFrontToRear = await readDetailedIndexedDbFrames(page);
      const frontCancelledCleanly = framesAfterFrontToRear.length === 0;

      // Verify post-flip rear capture still works on wle-3
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 10_000 })
        .toBe(1);

      findings.push({
        id: 'R2-MID-COUNTDOWN-CAMERA-FLIP',
        status: rearFlipCd && frontFlipCd && rearCancelledCleanly && frontCancelledCleanly ? 'pass' : 'bug',
        summary: `Mid-countdown flip: rear->front(cd=${rearFlipCd}, cancelled=${rearCancelledCleanly}), front->rear(cd=${frontFlipCd}, cancelled=${frontCancelledCleanly}), postFlipCapture=1`,
      });
      expect(
        Boolean(rearFlipCd) && Boolean(frontFlipCd) && rearCancelledCleanly && frontCancelledCleanly
      ).toBe(true);

      // 3D: Orientation / Landscape Rotation (412x915 <-> 915x412) + Mid-Countdown Rotation
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      // Pause auto-shutter while inspecting landscape layout & modals
      await setAutoShutter(page, false);

      setEmulatorRotation(activeSession.serial, 1);
      await expect
        .poll(
          () => page.evaluate(() => window.innerWidth > window.innerHeight),
          { timeout: 15_000 }
        )
        .toBe(true);
      await page.waitForTimeout(800);
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '06-landscape-viewfinder',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      const landscapeAudit = await auditDomLayoutAndTouchTargets(page);

      // Also check clean production landscape view (without ?debug=1)
      await page.goto('http://localhost:5173/?pack=window-light-editorial&readyGate=0');
      await dismissSetupSheetIfOpen(page);
      await waitForAndroidCameraAndTracker(page);
      await page.waitForTimeout(300);
      const landscapeProdAudit = await auditDomLayoutAndTouchTargets(page);
      // Restore ?debug=1 on wle-3 for remaining landscape modal checks
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await dismissSetupSheetIfOpen(page);
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await setAutoShutter(page, false);

      // Open SetupSheet in landscape
      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible();
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '07-landscape-setup-sheet',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      // Capture 1 frame & open ContactSheetModal in landscape
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 10_000 })
        .toBe(1);
      if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
        await page.getByRole('button', { name: /Review Contact Sheet/ }).click();
      } else {
        await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
      }
      await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '08-landscape-contact-sheet',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      await page.getByRole('button', { name: 'Close contact sheet' }).click();

      // Mid-countdown rotation: return to portrait, wait for countdown, rotate to landscape mid-countdown
      setEmulatorRotation(activeSession.serial, 0);
      await expect
        .poll(
          () => page.evaluate(() => window.innerHeight > window.innerWidth),
          { timeout: 15_000 }
        )
        .toBe(true);
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      const rotCd = await waitForCountdownVisible(page, 20_000);
      setEmulatorRotation(activeSession.serial, 1);
      await page.waitForTimeout(3500);
      const framesAfterMidCdRot = await readDetailedIndexedDbFrames(page);
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot3-journeys-a',
          '09-mid-countdown-landscape-rot',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      setEmulatorRotation(activeSession.serial, 0);

      expect(landscapeProdAudit.overlaps).toEqual([]);
      expect(landscapeAudit.overlaps).toEqual([]);
      expect(landscapeProdAudit.undersizedButtons).toEqual([]);
      expect(landscapeAudit.undersizedButtons).toEqual([]);
      expect(framesAfterMidCdRot).toHaveLength(0);

      findings.push({
        id: 'R2-LANDSCAPE-ROTATION',
        status:
          landscapeProdAudit.overlaps.length === 0 &&
          landscapeAudit.overlaps.length === 0 &&
          landscapeProdAudit.undersizedButtons.length === 0 &&
          framesAfterMidCdRot.length === 0
            ? 'pass'
            : 'bug',
        summary: `Landscape ${landscapeProdAudit.viewport.width}x${landscapeProdAudit.viewport.height}: prodOverlaps=${JSON.stringify(landscapeProdAudit.overlaps)}, debugOverlaps=${JSON.stringify(landscapeAudit.overlaps)}, prodUndersized=${JSON.stringify(landscapeProdAudit.undersizedButtons)}, midCountdownRot(cd=${rotCd}, frames=${framesAfterMidCdRot.length})`,
      });

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport(
        'boot3-journeys-a',
        'boot3-journeys-a',
        {
          persona: 'Round 2 Boot 3 — Burst-on-Lock, 1x/2x Lens, Flip, & Landscape',
          packId: 'window-light-editorial / founder-studio-portraits',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        },
        UAT_ROUND2_RESULTS_ROOT
      );
    } finally {
      if (activeSession) {
        try {
          setEmulatorRotation(activeSession.serial, 0);
        } catch {
          // Ignore rotation restore errors
        }
      }
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  // ===========================================================================
  // BOOT 4 — Untested Mobile Journeys Part B
  // ===========================================================================
  test('Boot 4 · Background/Resume Recovery, BC2 /pair# Round-Trip, & Exploratory UX Audit', async () => {
    test.setTimeout(420_000);

    activeSession = await connectBootedEmulator(
      videoFixturePath('05-serene-chin-tilt.mp4'),
      videoFixturePath('02-warm-smile.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];

    const bc2Server = await startEphemeralBc2Server({
      allowedOrigin: 'http://localhost:5173',
    });
    setupAdbReverse(activeSession.serial, bc2Server.port);

    try {
      // 4A: App Background / Resume on Android Chrome
      await resetAndroidOriginState(page, { clearServiceWorkers: true });
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      // Check initial WakeLock before & after Start Guided Capture
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      const wakeBeforeText = await page
        .getByText('Screen Wake Lock')
        .locator('..')
        .locator('..')
        .textContent()
        .catch(() => '');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      // Advance to wle-3 and pause auto-shutter briefly so we test post-resume state cleanly
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await setAutoShutter(page, false);

      await backgroundAndResumeChrome(activeSession.serial, 4500);
      await page.waitForTimeout(2500);

      const postResumeState = await page.evaluate(() => {
        const video = document.querySelector('video');
        const stream = video?.srcObject as MediaStream | null;
        const track = stream?.getVideoTracks?.()[0];
        return {
          visibilityState: document.visibilityState,
          readyState: video?.readyState ?? 0,
          videoWidth: video?.videoWidth ?? 0,
          videoHeight: video?.videoHeight ?? 0,
          paused: video?.paused ?? true,
          trackReadyState: track?.readyState ?? 'missing',
          trackEnabled: track?.enabled ?? false,
        };
      });
      const postResumeHud = await readDebugHudText(page);
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot4-journeys-b',
          '01-after-background-resume',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      // Check WakeLock reacquire status in SetupSheet
      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      const wakeAfterText = await page
        .getByText('Screen Wake Lock')
        .locator('..')
        .locator('..')
        .textContent()
        .catch(() => '');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      // Attempt post-resume capture
      await setAutoShutter(page, true);
      let postResumeAutoCaptured = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.length > 0) {
            postResumeAutoCaptured = true;
            return true;
          }
          return false;
        },
        16_000,
        500
      );

      let postResumeManualCaptured = false;
      if (!postResumeAutoCaptured) {
        await page.getByRole('button', { name: 'Capture photo now' }).click();
        await page.waitForTimeout(2500);
        const f = await readDetailedIndexedDbFrames(page);
        postResumeManualCaptured = f.length > 0 && f[0]!.blobSize > 0;
      }

      const resumeHealthy =
        postResumeState.trackReadyState === 'live' &&
        postResumeState.videoWidth > 0 &&
        (postResumeAutoCaptured || postResumeManualCaptured);

      findings.push({
        id: 'R2-BACKGROUND-RESUME',
        status: resumeHealthy ? 'pass' : 'bug',
        summary: `Background/Resume (4.5s HOME -> Chrome): wakeBefore="${wakeBeforeText?.replace(/\s+/g, ' ').trim().slice(0, 80)}", wakeAfter="${wakeAfterText?.replace(/\s+/g, ' ').trim().slice(0, 80)}", stream=${JSON.stringify(postResumeState)}, hud="${postResumeHud}", autoCaptured=${postResumeAutoCaptured}, manualCaptured=${postResumeManualCaptured}`,
      });
      expect(resumeHealthy).toBe(true);

      // 4B: End-to-End BC2 /pair# Deep-Link -> Shoot -> Contact Sheet -> Upload -> Submit
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);

      const pairUrl = `http://localhost:5173/pair?readyGate=0#endpoint=${encodeURIComponent(bc2Server.url)}&shootId=${encodeURIComponent(bc2Server.shootId)}&token=${encodeURIComponent(bc2Server.token)}&v=1`;
      await page.goto(pairUrl);

      await expect(page.getByRole('heading', { name: 'BC2 Window Hero' })).toBeVisible({
        timeout: 25_000,
      });
      const scrubbedUrl = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hash: window.location.hash,
        search: window.location.search,
      }));
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot4-journeys-b',
          '02-bc2-paired-setup-sheet',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      // Check BC2 Paired badge in DirectorRail
      await page.getByRole('button', { name: 'Open director controls' }).click();
      const pairedBadgeVisible = await page
        .getByText(new RegExp(`BC2 Paired · ${bc2Server.shootId.slice(0, 8)}`))
        .last()
        .isVisible()
        .catch(() => false);
      await page.getByRole('button', { name: 'Close director panel' }).click();

      // Capture on BC2 Window Hero (manual or auto)
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 12_000 })
        .toBeGreaterThanOrEqual(1);

      // Open ContactSheetModal -> Upload Roll -> Submit to BC2
      await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
      await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
      await expect(page.getByRole('button', { name: /Upload Roll/ })).toBeVisible();
      await page.getByRole('button', { name: /Upload Roll/ }).click();
      await expect(page.getByText('Shoot submitted')).toBeHidden();
      await expect(page.getByRole('button', { name: /Upload Roll|Retry Failed/ })).toBeHidden({
        timeout: 15_000,
      });
      await expect(page.getByText(/[1-9]\d*\/[1-9]\d* uploaded/)).toBeVisible({ timeout: 10_000 });
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot4-journeys-b',
          '03-bc2-uploaded-contact-sheet',
          UAT_ROUND2_RESULTS_ROOT
        )
      );

      await page.getByRole('button', { name: 'Submit to BC2' }).click();
      await expect(page.getByText('Shoot submitted to Connected Studio')).toBeVisible({
        timeout: 15_000,
      });
      await page.getByRole('button', { name: 'Close contact sheet' }).click();

      // Verify BC2 Paired hidden & IndexedDB uploadStatus='uploaded' & post-submit 401
      await page.getByRole('button', { name: 'Open director controls' }).click();
      const pairedBadgeAfterSubmit = await page
        .getByText(/BC2 Paired/)
        .last()
        .isVisible()
        .catch(() => false);
      await page.getByRole('button', { name: 'Close director panel' }).click();

      const bc2Frames = await readDetailedIndexedDbFrames(page);
      const bc2State = bc2Server.getState();
      const postSubmitStatus = await page.evaluate(
        async ({ url, shootId, token }) => {
          const res = await fetch(`${url}/api/v1/shoots/${encodeURIComponent(shootId)}/manifest`, {
            headers: {
              Authorization: `Bearer ${token}`,
              'X-BC2-Upload-Protocol': '1',
            },
          });
          return res.status;
        },
        { url: bc2Server.url, shootId: bc2Server.shootId, token: bc2Server.token }
      );

      const bc2AllGood =
        scrubbedUrl.hash === '' &&
        scrubbedUrl.pathname === '/' &&
        pairedBadgeVisible &&
        !pairedBadgeAfterSubmit &&
        bc2Frames.every((f) => f.uploadStatus === 'uploaded' && Boolean(f.remoteTakeId)) &&
        bc2State.uploadedTakes.length >= 1 &&
        bc2State.uploadedTakes.every((t) => t.isJpeg && t.byteLength > 1000) &&
        bc2State.revoked &&
        postSubmitStatus === 401;

      findings.push({
        id: 'R2-BC2-PAIR-ROUNDTRIP',
        status: bc2AllGood ? 'pass' : 'bug',
        summary: `BC2 /pair# roundtrip: scrubbed=${JSON.stringify(scrubbedUrl)}, pairedBefore=${pairedBadgeVisible}, pairedAfter=${pairedBadgeAfterSubmit}, takes=${bc2State.uploadedTakes.length}, jpegsValid=${bc2State.uploadedTakes.every((t) => t.isJpeg)}, idbUploaded=${bc2Frames.map((f) => `${f.uploadStatus}:${f.remoteTakeId}`).join(',')}, postSubmit401=${postSubmitStatus}`,
      });
      expect(bc2AllGood).toBe(true);

      // 4C: Unscripted Exploratory UX Audit
      // 1) Reference Thumbnails across all 4 SAMPLE_SHOOT_PACKS
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, bc2Frames);
      await resetAndroidOriginState(page);

      const packIds = [
        'window-light-editorial',
        'founder-studio-portraits',
        'natural-living-session',
        'legacy-back-view-session',
      ];
      const refThumbAudit: Array<{
        packId: string;
        shots: Array<{ title: string; src: string; broken: boolean; naturalW: number }>;
        duplicateRefsWithinPack: number;
      }> = [];

      for (const packId of packIds) {
        await page.goto(`http://localhost:5173/?pack=${packId}&debug=1&readyGate=0`);
        await dismissSetupSheetIfOpen(page);
        await waitForAndroidCameraAndTracker(page);
        await page.getByRole('button', { name: 'Open director controls' }).click();
        const railInfo = await page.evaluate(() => {
          const shotDeckHeading = Array.from(document.querySelectorAll('h2')).find((h) =>
            h.textContent?.includes('Shoot Packs & Shot Deck')
          );
          const section = shotDeckHeading?.closest('section');
          const imgs = Array.from(section?.querySelectorAll('img') ?? []).map((img) => ({
            alt: img.alt,
            src: img.getAttribute('src') ?? '',
            complete: img.complete,
            naturalW: img.naturalWidth,
          }));
          return imgs;
        });
        await page.getByRole('button', { name: 'Close director panel' }).click();

        const srcs = railInfo.map((i) => i.src).filter(Boolean);
        const dupes = srcs.length - new Set(srcs).size;
        refThumbAudit.push({
          packId,
          shots: railInfo.map((i) => ({
            title: i.alt,
            src: i.src,
            broken: !i.complete || i.naturalW === 0,
            naturalW: i.naturalW,
          })),
          duplicateRefsWithinPack: dupes,
        });
      }

      // 2) Portrait DOM Touch-Target & Layout Overlap Audit (with Debug HUD + Corner PiP + Status Pill)
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await dismissSetupSheetIfOpen(page);
      await waitForAndroidCameraAndTracker(page);
      // Capture on wle-1 to make "Captured · Auto-shutter paused" pill appear alongside PiP + Debug HUD
      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect
        .poll(async () => (await readDetailedIndexedDbFrames(page)).length, { timeout: 10_000 })
        .toBe(1);
      await page.waitForTimeout(300);
      screenshots.push(
        await saveUatScreenshot(
          page,
          'boot4-journeys-b',
          '04-portrait-ergonomics-audit',
          UAT_ROUND2_RESULTS_ROOT
        )
      );
      const portraitAuditDebug = await auditDomLayoutAndTouchTargets(page);

      // Also audit clean production portrait view (without ?debug=1)
      await page.goto('http://localhost:5173/?pack=window-light-editorial&readyGate=0');
      await dismissSetupSheetIfOpen(page);
      await waitForAndroidCameraAndTracker(page);
      await page.waitForTimeout(300);
      const portraitAuditProd = await auditDomLayoutAndTouchTargets(page);

      // Also check voice cues recorded in Boot 4 for length > 120 and interrupted briefs
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      const longCues = allSpokenCues.filter((c) => c.text.length > 120);
      const cancelledBriefs = allSpokenCues.filter(
        (c) => c.cancelledBeforeEnd && /Shot \d+ of \d+|Expression:/i.test(c.text)
      );

      const refThumbsOk =
        !refThumbAudit.some((p) => p.shots.some((s) => s.broken)) &&
        refThumbAudit.every((p) => p.duplicateRefsWithinPack === 0);
      expect(refThumbsOk).toBe(true);
      expect(portraitAuditProd.undersizedButtons).toEqual([]);
      expect(portraitAuditDebug.undersizedButtons).toEqual([]);
      expect(portraitAuditProd.overlaps).toEqual([]);
      expect(portraitAuditDebug.overlaps).toEqual([]);
      expect(longCues).toEqual([]);
      expect(cancelledBriefs).toEqual([]);

      findings.push({
        id: 'R2-EXPLORATORY-REF-THUMBS',
        status: refThumbsOk ? 'pass' : 'bug',
        summary: `Reference thumbnail audit across 4 packs: ${JSON.stringify(refThumbAudit)}`,
      });
      findings.push({
        id: 'R2-EXPLORATORY-PORTRAIT-ERGONOMICS',
        status:
          portraitAuditProd.undersizedButtons.length > 0 ||
          portraitAuditProd.overlaps.length > 0 ||
          portraitAuditDebug.overlaps.length > 0
            ? 'bug'
            : 'pass',
        summary: `Portrait ${portraitAuditProd.viewport.width}x${portraitAuditProd.viewport.height} DOM audit: prodUndersized=${JSON.stringify(portraitAuditProd.undersizedButtons)}, prodOverlaps=${JSON.stringify(portraitAuditProd.overlaps)}, debugOverlaps=${JSON.stringify(portraitAuditDebug.overlaps)}`,
      });
      findings.push({
        id: 'R2-EXPLORATORY-VOICE-2M',
        status: longCues.length > 0 || cancelledBriefs.length > 0 ? 'bug' : 'pass',
        summary: `Voice audit (Boot 4 cues=${allSpokenCues.length}): over120Chars=${longCues.length}, cancelledBriefs=${cancelledBriefs.length}`,
      });

      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport(
        'boot4-journeys-b',
        'boot4-journeys-b',
        {
          persona: 'Round 2 Boot 4 — Background/Resume, BC2 /pair#, & Exploratory Audit',
          packId: 'window-light-editorial / bc2',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        },
        UAT_ROUND2_RESULTS_ROOT
      );
    } finally {
      removeAdbReverse(activeSession.serial, bc2Server.port);
      await bc2Server.close();
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });
});
