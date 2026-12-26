import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { buildAllUatVideos } from '../../scripts/android-kvm/build-uat-videos.mjs';
import {
  appendUniqueFrames,
  appendUniqueSpokenCues,
  clearSpokenCues,
  connectBootedEmulator,
  type DetailedStoredFrame,
  elapsedSinceBootSec,
  type EmulatorSession,
  getSpokenCues,
  launchAndroidChromePage,
  readDebugHudText,
  readDetailedIndexedDbFrames,
  resetAndroidOriginState,
  saveUatReport,
  saveUatScreenshot,
  seedIndexedDbFrames,
  type SpokenCueEntry,
  startEmulatorTiltStream,
  stopAndroidEmulator,
  type UatSessionReport,
  waitForAndroidCameraAndTracker,
} from './helpers/androidUat';

const UAT_MEDIA_DIR = process.env.CADRE_UAT_MEDIA_DIR || '/tmp/cadre-uat-media';
const mediaPath = (name: string) => path.join(UAT_MEDIA_DIR, name);

async function sampleUntil(
  page: Page,
  bootStartEpochMs: number,
  hudTimeline: UatSessionReport['hudTimeline'],
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 1200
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

test.describe.serial('Android KVM UAT Suite · Unmodified Production Packs (Personas A–E)', () => {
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

  test('Boot 1 · Personas A (Maya), E (Sam), & B1 (Jordan Studio Front) on WLE + Studio feeds', async () => {
    test.setTimeout(360_000);

    activeSession = await connectBootedEmulator(
      mediaPath('uat-wle-pack.mp4'),
      mediaPath('uat-studio-pack.mp4')
    );

    // =========================================================================
    // PERSONA A — MAYA (First-Time Solo Customer, Window Light Editorial)
    // =========================================================================
    {
      const { context, page } = await launchAndroidChromePage(activeSession.device);
      const screenshots: string[] = [];
      const hudTimeline: UatSessionReport['hudTimeline'] = [];
      const findings: UatSessionReport['findings'] = [];
      const allSpokenCues: SpokenCueEntry[] = [];
      const allCapturedFrames: DetailedStoredFrame[] = [];

      try {
        await resetAndroidOriginState(page);
        await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');

        // 1. Inspect Onboarding Set Card
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
          timeout: 25_000,
        });
        screenshots.push(await saveUatScreenshot(page, 'persona-a-maya', '01-setup-sheet'));

        const pipPreviewText = await page.locator('body').innerText();
        findings.push({
          id: 'A-pack-loaded',
          status: 'pass',
          summary: 'Loaded unmodified Window Light Editorial pack into Set Card onboarding',
          evidence: pipPreviewText.includes('Collarbone Three-Quarter') ? 'wle-1 visible' : undefined,
        });

        await clearSpokenCues(page);
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();

        const camDims = await waitForAndroidCameraAndTracker(page);
        expect(camDims.videoWidth).toBeGreaterThan(0);
        screenshots.push(await saveUatScreenshot(page, 'persona-a-maya', '02-viewfinder-wle1'));

        // Check if Shot 1 brief was spoken automatically on closing SetupSheet
        await expect
          .poll(
            async () => {
              const cues = await getSpokenCues(page);
              return cues.some((c) => c.text.includes('Shot 1 of 3'));
            },
            { timeout: 6_000 }
          )
          .toBe(true);
        const cuesAfterStart = await getSpokenCues(page);
        const shot1Spoken = cuesAfterStart.some((c) => c.text.includes('Shot 1 of 3'));
        findings.push({
          id: 'A-shot1-brief-auto-spoken',
          status: shot1Spoken ? 'pass' : 'bug',
          summary: 'Shot 1 brief spoken automatically after Start Guided Capture',
          evidence: `cuesAfterStart=${cuesAfterStart.length}`,
        });

        // Measure "POSE · TAP TO ENLARGE" thumbnail dimensions on mobile
        const pipBtn = page.getByRole('button', { name: 'Inspect target pose and lighting setup' });
        const pipBox = await pipBtn.boundingBox();
        expect(pipBox).not.toBeNull();
        expect(pipBox!.width).toBeGreaterThanOrEqual(120);
        findings.push({
          id: 'A-pip-thumbnail-size',
          status: 'pass',
          summary: `Target pose thumbnail button measures ${Math.round(pipBox?.width ?? 0)}x${Math.round(pipBox?.height ?? 0)}px on mobile`,
          evidence: JSON.stringify(pipBox),
        });

        // 2. Live blind rear-camera coaching across wle-1 -> wle-2 -> wle-3
        let reachedWle2 = false;
        let reachedWle3 = false;
        let sawSessionComplete = false;
        let sawWle2ArmOutOfView = false;

        // Phase 2a: Observe wle-1 (up to 32s)
        await sampleUntil(
          page,
          activeSession.bootStartEpochMs,
          hudTimeline,
          async () => {
            const header = (await page.locator('header').textContent().catch(() => '')) ?? '';
            if (header.includes('02/03')) {
              reachedWle2 = true;
              return true;
            }
            return false;
          },
          32_000,
          1200
        );

        if (!reachedWle2) {
          const wle1Hud = await readDebugHudText(page);
          findings.push({
            id: 'A-wle1-handedness-mismatch',
            status: 'bug',
            summary: `wle-1 did not auto-advance within 32s on 01-soft-editorial.mp4 (left/right arm targets vs clip): "${wle1Hud}"`,
          });
          await page.getByRole('button', { name: 'Next shot' }).click();
          await expect(page.locator('header')).toContainText('02/03');
          await page.waitForTimeout(450);
          reachedWle2 = true;
        }

        // Phase 2b: Observe wle-2 (Over-Shoulder Glance, up to 32s)
        await sampleUntil(
          page,
          activeSession.bootStartEpochMs,
          hudTimeline,
          async () => {
            const header = (await page.locator('header').textContent().catch(() => '')) ?? '';
            const hud = await readDebugHudText(page);
            if (
              hud.includes('wle-2') &&
              !hud.includes('leftElbow') &&
              hud.includes('Step back slightly so your right arm is in view')
            ) {
              sawWle2ArmOutOfView = true;
            }
            if (header.includes('03/03')) {
              reachedWle3 = true;
              return true;
            }
            return false;
          },
          32_000,
          1200
        );

        expect(reachedWle3).toBe(true);
        expect(sawWle2ArmOutOfView).toBe(false);

        // Phase 2c: Observe wle-3 (Serene Window Lean, up to 36s)
        await sampleUntil(
          page,
          activeSession.bootStartEpochMs,
          hudTimeline,
          async () => {
            if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
              sawSessionComplete = true;
              return true;
            }
            return false;
          },
          36_000,
          1200
        );

        screenshots.push(await saveUatScreenshot(page, 'persona-a-maya', '03-after-live-progression'));
        expect(sawSessionComplete).toBe(true);

        findings.push({
          id: 'A-multi-pose-progression',
          status: 'pass',
          summary: `Progression state: reachedWle2=${reachedWle2}, reachedWle3=${reachedWle3}, sessionComplete=${sawSessionComplete}`,
          evidence: `sawWle2ArmOutOfView=${sawWle2ArmOutOfView}`,
        });

        // Check spoken cues for brief interruptions & confusing wording
        const mayaCues = await getSpokenCues(page);
        const interruptedBriefCues = mayaCues.filter(
          (c) => c.cancelledBeforeEnd && /Shot \d+ of \d+|Expression:/i.test(c.text)
        );
        const unclearCues = mayaCues.filter((c) =>
          /forehead and brow|lower eyelids|serene neutral expression/i.test(c.text)
        );
        expect(interruptedBriefCues).toHaveLength(0);
        expect(unclearCues).toHaveLength(0);
        findings.push({
          id: 'A-spoken-brief-interruptions',
          status: 'pass',
          summary: `${interruptedBriefCues.length} shot-brief chunk(s) cancelled mid-utterance`,
          evidence: `totalCues=${mayaCues.length}`,
        });
        findings.push({
          id: 'A-unclear-expression-cues',
          status: 'pass',
          summary: `Observed ${unclearCues.length} unclear/awkward coaching cue(s)`,
        });

        // 3. Open Contact Sheet -> inspect & test Retake / Delete
        if (await page.getByRole('button', { name: 'Start Guided Capture' }).isVisible().catch(() => false)) {
          findings.push({
            id: 'A-unexpected-setup-sheet-reopen',
            status: 'bug',
            summary: 'SetupSheet unexpectedly reopened mid-session (e.g. Service Worker controllerchange reload)',
          });
          await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        }
        if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
          await page.getByRole('button', { name: /Review Contact Sheet/ }).click();
        } else {
          await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
        }
        await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible({ timeout: 10_000 });
        screenshots.push(await saveUatScreenshot(page, 'persona-a-maya', '04-contact-sheet'));

        const deleteBtn = page.getByRole('button', { name: 'Delete frame' });
        if (await deleteBtn.isVisible().catch(() => false)) {
          await deleteBtn.click();
        }
        await page.getByRole('button', { name: 'Close contact sheet' }).click();

        // 4. Reproduce Maya's Pose 3 reload + 12-take limit while still snapping
        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
        await resetAndroidOriginState(page);
        await seedIndexedDbFrames(page, {
          shootId: 'window-light-editorial',
          shotId: 'wle-3',
          poseGroupKey: 'pose-03-wle-3',
          shotTitle: 'Serene Window Lean',
          shotIndex: 2,
          count: 11,
        });
        await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        await waitForAndroidCameraAndTracker(page);

        // Step to Pose 3 (wle-3: 03/03)
        await page.getByRole('button', { name: 'Next shot' }).click();
        await page.getByRole('button', { name: 'Next shot' }).click();
        await expect(page.locator('header')).toContainText('03/03');

        // Reload on Pose 3 with 11 takes already saved -> check Auto status & 12-take behavior
        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        await page.reload();
        if (await page.getByRole('button', { name: 'Start Guided Capture' }).isVisible().catch(() => false)) {
          await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        }
        await waitForAndroidCameraAndTracker(page);
        await page.getByRole('button', { name: 'Next shot' }).click();
        await page.getByRole('button', { name: 'Next shot' }).click();
        await expect(page.locator('header')).toContainText('03/03');

        const hudBeforeManual = await readDebugHudText(page);
        expect(hudBeforeManual).toContain('Auto: CAPTURED');
        expect(hudBeforeManual).toContain('Takes 11/12');

        // Tap manual shutter to take 12th shot, then dismiss Session Complete if it pops up, and verify 12/12 disabled state
        await page.getByRole('button', { name: 'Capture photo now' }).click();
        await page.waitForTimeout(1800);
        if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
          await page.getByRole('button', { name: 'Retake Current Shot' }).click();
        }
        await expect(page.getByText(/Pose limit reached \(12\/12\)/)).toBeVisible({
          timeout: 10_000,
        });
        await expect(page.getByRole('button', { name: 'Capture photo now' })).toBeDisabled();
        await expect(page.getByRole('button', { name: 'Start 3 second timer capture' })).toBeDisabled();
        screenshots.push(await saveUatScreenshot(page, 'persona-a-maya', '05-pose3-12-take-limit'));

        // Delete 1 frame from Contact Sheet -> verify per-shot quota clears (11/12, shutter & timer re-enabled)
        await page.getByRole('button', { name: /Open Contact Sheet \(12 photos\)/ }).click();
        await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
        await page.getByRole('button', { name: 'Delete frame' }).click();
        await expect(page.getByText('11 captures stored in IndexedDB roll')).toBeVisible();
        await page.getByRole('button', { name: 'Close contact sheet' }).click();

        await expect(page.getByRole('button', { name: 'Capture photo now' })).toBeEnabled();
        await expect(page.getByRole('button', { name: 'Start 3 second timer capture' })).toBeEnabled();
        await expect(page.getByTestId('live-debug-hud')).toContainText('Takes 11/12');
        await expect(page.getByTestId('live-debug-hud')).toContainText('Auto: CAPTURED');

        findings.push({
          id: 'A-pose3-12-take-repro',
          status: 'pass',
          summary: `Pose 3 hydrated Auto: CAPTURED on reload, disabled shutter & 3s Timer at 12/12, and cleared per-shot quota on delete (re-enabled at 11/12)`,
        });

        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
        saveUatReport('persona-a-maya', 'maya-wle', {
          persona: 'Persona A — Maya (First-Time Solo Customer)',
          packId: 'window-light-editorial',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        });
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PERSONA E — SAM (Impatient Mobile Tapper on Window Light Editorial)
    // =========================================================================
    {
      const { context, page } = await launchAndroidChromePage(activeSession.device);
      const screenshots: string[] = [];
      const hudTimeline: UatSessionReport['hudTimeline'] = [];
      const findings: UatSessionReport['findings'] = [];
      const allSpokenCues: SpokenCueEntry[] = [];
      const allCapturedFrames: DetailedStoredFrame[] = [];

      try {
        await resetAndroidOriginState(page);
        await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
          timeout: 25_000,
        });

        // Keep SetupSheet open on locking pose (fsp-1 front cam) and wait 9s — check if auto-shutter captures behind SetupSheet!
        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        await page.goto('http://localhost:5173/?pack=founder-studio-portraits&debug=1&readyGate=0');
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
          timeout: 25_000,
        });
        await page.waitForTimeout(9000);
        const framesBehindSetupSheet = await readDetailedIndexedDbFrames(page);
        screenshots.push(await saveUatScreenshot(page, 'persona-e-sam', '01-behind-setup-sheet'));
        expect(framesBehindSetupSheet).toHaveLength(0);
        findings.push({
          id: 'E-capture-behind-setup-sheet',
          status: 'pass',
          summary: `Frames captured while SetupSheet open on locking fsp-1: ${framesBehindSetupSheet.length}`,
        });

        await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        await waitForAndroidCameraAndTracker(page);
        await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
        await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
          timeout: 20_000,
        });
        await waitForAndroidCameraAndTracker(page);

        // Open mobile DirectorRail on locking front camera and check if auto-shutter fires behind drawer
        const framesBeforeRail = (await readDetailedIndexedDbFrames(page)).length;
        await page.getByRole('button', { name: 'Open director controls' }).click();
        await expect(page.getByRole('button', { name: 'Close director panel' })).toBeVisible();
        screenshots.push(await saveUatScreenshot(page, 'persona-e-sam', '02-mobile-director-rail'));
        await page.waitForTimeout(9000);
        const framesAfterRail = (await readDetailedIndexedDbFrames(page)).length;
        expect(framesAfterRail).toBe(framesBeforeRail);
        findings.push({
          id: 'E-capture-behind-mobile-rail',
          status: 'pass',
          summary: `Frames captured while mobile DirectorRail open on locking front cam: ${framesAfterRail - framesBeforeRail}`,
        });
        await page.getByRole('button', { name: 'Close director panel' }).click();

        // Tap "POSE · TAP TO ENLARGE" then close
        if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
          await page.getByRole('button', { name: 'Retake Current Shot' }).click();
        }
        await page.getByRole('button', { name: 'Inspect target pose and lighting setup' }).click();
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible();
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();

        // Tap < / > stepper to reach an uncaptured shot (02/03) and press manual shutter with autoShutter ON
        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
        await resetAndroidOriginState(page);
        await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        await waitForAndroidCameraAndTracker(page);
        await page.getByRole('button', { name: 'Next shot' }).click();
        await expect(page.locator('header')).toContainText('02/03');

        await page.getByRole('button', { name: 'Capture photo now' }).click();
        await page.waitForTimeout(2200);
        const headerAfterManual = (await page.locator('header').textContent().catch(() => '')) ?? '';
        screenshots.push(await saveUatScreenshot(page, 'persona-e-sam', '03-after-manual-shutter'));
        expect(headerAfterManual).toContain('02/03');
        findings.push({
          id: 'E-manual-shutter-unexpected-advance',
          status: 'pass',
          summary: `Header 2.2s after manual shutter on uncaptured 02/03 with autoShutter ON: "${headerAfterManual.replace(/\s+/g, ' ').trim()}"`,
        });

        // Open ContactSheetModal -> delete / wipe roll
        appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
        await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
        await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible();
        screenshots.push(await saveUatScreenshot(page, 'persona-e-sam', '04-contact-sheet'));
        await page.getByRole('button', { name: 'Wipe Roll' }).click();
        await page.getByRole('button', { name: /Confirm Wipe/ }).click();
        await expect(page.getByText('No frames captured yet')).toBeVisible();
        expect(await readDetailedIndexedDbFrames(page)).toHaveLength(0);

        appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
        saveUatReport('persona-e-sam', 'sam-ui-tapper', {
          persona: 'Persona E — Sam (Impatient Mobile Tapper)',
          packId: 'window-light-editorial',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: allSpokenCues,
          hudTimeline,
          frames: allCapturedFrames,
          findings,
        });
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PERSONA B (Part 1) — JORDAN (Front Camera Studio Portrait & Headshot)
    // =========================================================================
    {
      const { context, page } = await launchAndroidChromePage(activeSession.device);
      const screenshots: string[] = [];
      const hudTimeline: UatSessionReport['hudTimeline'] = [];
      const findings: UatSessionReport['findings'] = [];
      const allSpokenCues: SpokenCueEntry[] = [];
      const allCapturedFrames: DetailedStoredFrame[] = [];

      try {
        await resetAndroidOriginState(page);
        await page.goto('http://localhost:5173/?pack=founder-studio-portraits&debug=1&readyGate=0');
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
          timeout: 25_000,
        });
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        await waitForAndroidCameraAndTracker(page);

        // Flip to Front Camera (uat-studio-pack.mp4: 02-warm-smile -> 03-confident-smize)
        await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
        await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
          timeout: 20_000,
        });
        const frontDims = await waitForAndroidCameraAndTracker(page);
        screenshots.push(await saveUatScreenshot(page, 'persona-b-jordan-studio', '01-front-camera-fsp1'));

        // Audit video object-cover mismatch vs overlay canvas
        const layoutAudit = await page.evaluate(() => {
          const video = document.querySelector('video');
          const canvas = document.querySelector('canvas');
          const vRect = video?.getBoundingClientRect();
          const cRect = canvas?.getBoundingClientRect();
          return {
            videoWidth: video?.videoWidth ?? 0,
            videoHeight: video?.videoHeight ?? 0,
            domW: Math.round(vRect?.width ?? 0),
            domH: Math.round(vRect?.height ?? 0),
            canvasW: Math.round(cRect?.width ?? 0),
            canvasH: Math.round(cRect?.height ?? 0),
          };
        });
        expect(layoutAudit.videoWidth).toBeGreaterThan(0);
        expect(layoutAudit.canvasW).toBe(layoutAudit.domW);
        expect(layoutAudit.canvasH).toBe(layoutAudit.domH);
        findings.push({
          id: 'B-skeleton-object-cover-geometry',
          status: 'pass',
          summary: `Front video=${layoutAudit.videoWidth}x${layoutAudit.videoHeight} rendered into ${layoutAudit.domW}x${layoutAudit.domH} object-cover stage (canvas=${layoutAudit.canvasW}x${layoutAudit.canvasH})`,
          evidence: JSON.stringify(layoutAudit),
        });

        // Observe fsp-1 -> fsp-2 progression (up to 65s)
        let fspComplete = false;
        await sampleUntil(
          page,
          activeSession.bootStartEpochMs,
          hudTimeline,
          async () => {
            if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
              fspComplete = true;
              return true;
            }
            return false;
          },
          65_000,
          1200
        );
        screenshots.push(await saveUatScreenshot(page, 'persona-b-jordan-studio', '02-fsp-after-run'));

        expect(fspComplete).toBe(true);
        const fspFrames = await readDetailedIndexedDbFrames(page);
        findings.push({
          id: 'B-studio-front-progression',
          status: 'pass',
          summary: `Studio Portrait & Headshot captured ${fspFrames.length} frame(s), sessionComplete=${fspComplete}`,
          evidence: fspFrames.map((f) => `${f.shotId}(${f.postureScore}/${f.expressionScore})`).join(', '),
        });

        // Verify Session Complete (z-25) does NOT block top header (z-30) and DirectorRail closes on pack switch
        await expect(page.getByText('Session Complete')).toBeVisible();
        await page.getByRole('button', { name: 'Open director controls' }).click();
        await expect(page.getByRole('button', { name: 'Close director panel' })).toBeVisible();
        await expect(page.getByText('Cadre Pro Recipes · 2 shots').last()).toBeVisible();
        findings.push({
          id: 'B-session-complete-blocks-header',
          status: 'pass',
          summary: 'Top header (z-30) remains clickable above Session Complete (z-25)',
        });

        await page.getByRole('button', { name: 'Window Light Editorial' }).click();
        await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible();
        await page.getByRole('button', { name: 'Start Guided Capture' }).click();
        await expect(page.getByRole('button', { name: 'Close director panel' })).toBeHidden();
        findings.push({
          id: 'B-director-rail-stays-open-on-pack-switch',
          status: 'pass',
          summary: 'Mobile DirectorRail closes automatically when selecting a new Shoot Pack',
        });

        const contactBtnLabel =
          (await page
            .getByRole('button', { name: /Open Contact Sheet/ })
            .getAttribute('aria-label')) ?? '';
        expect(contactBtnLabel).toContain('(0 photos)');
        findings.push({
          id: 'B-pack-switch-contact-sheet-scoping',
          status: 'pass',
          summary: `After switching to Window Light Editorial, Contact Sheet button shows: "${contactBtnLabel}"`,
        });

        await page.getByRole('button', { name: /Open Contact Sheet \(0 photos\)/ }).click();
        await expect(page.getByText('0 captures stored in IndexedDB roll · Window Light Editorial')).toBeVisible();
        await expect(page.getByRole('button', { name: /All Shoots \(/ })).toBeVisible();
        await page.getByRole('button', { name: 'Close contact sheet' }).click();

        saveUatReport('persona-b-jordan-studio', 'jordan-studio', {
          persona: 'Persona B1 — Jordan (Front Camera Studio)',
          packId: 'founder-studio-portraits',
          bootStartEpochMs: activeSession.bootStartEpochMs,
          elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
          screenshots,
          spokenCues: await getSpokenCues(page),
          hudTimeline,
          frames: fspFrames,
          findings,
        });
      } finally {
        await context.close();
      }
    }

    stopAndroidEmulator();
    activeSession = null;
  });

  test('Boot 2 · Persona B2 (Jordan Living Room Session: nls-1 -> nls-2)', async () => {
    test.setTimeout(210_000);

    activeSession = await connectBootedEmulator(
      mediaPath('uat-living-room-pack.mp4'),
      mediaPath('uat-studio-pack.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];

    try {
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=natural-living-session&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      screenshots.push(await saveUatScreenshot(page, 'persona-b-jordan-living', '01-setup-nls1'));
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      let nlsComplete = false;
      let sawNls2 = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const header = (await page.locator('header').textContent().catch(() => '')) ?? '';
          if (header.includes('02/02')) sawNls2 = true;
          if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
            nlsComplete = true;
            return true;
          }
          return false;
        },
        70_000,
        1200
      );

      screenshots.push(await saveUatScreenshot(page, 'persona-b-jordan-living', '02-nls-end'));
      const frames = await readDetailedIndexedDbFrames(page);
      const cues = await getSpokenCues(page);
      const cancelledBriefs = cues.filter(
        (c) => c.cancelledBeforeEnd && /Shot \d+ of \d+|Expression:/i.test(c.text)
      );
      expect(frames.some((f) => f.shotId === 'nls-1')).toBe(true);
      expect(sawNls2).toBe(true);
      expect(cancelledBriefs).toHaveLength(0);

      findings.push({
        id: 'B2-living-room-progression',
        status: 'pass',
        summary: `Natural Living Room Session: sawNls2=${sawNls2}, sessionComplete=${nlsComplete}, frames=${frames.length}`,
        evidence: frames.map((f) => `${f.shotId}(${f.postureScore}/${f.expressionScore})`).join(', '),
      });
      findings.push({
        id: 'B2-spoken-brief-cancellations',
        status: 'pass',
        summary: `${cancelledBriefs.length} shot-brief chunk(s) interrupted mid-utterance during Natural Living Room Session`,
      });

      saveUatReport('persona-b-jordan-living', 'jordan-living-room', {
        persona: 'Persona B2 — Jordan (Natural Living Room Session)',
        packId: 'natural-living-session',
        bootStartEpochMs: activeSession.bootStartEpochMs,
        elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
        screenshots,
        spokenCues: cues,
        hudTimeline,
        frames,
        findings,
      });
    } finally {
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  test('Boot 3 · Persona C1 (Claire Back-View Session: bes-1 -> bes-2 -> bes-3 + hflip handedness)', async () => {
    test.setTimeout(260_000);

    activeSession = await connectBootedEmulator(
      mediaPath('uat-backview-pack.mp4'),
      mediaPath('uat-wle-hflip.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];

    try {
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=legacy-back-view-session&debug=1&readyGate=0');
      await expect(page.getByRole('button', { name: 'Start Guided Capture' })).toBeVisible({
        timeout: 25_000,
      });
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      let sawBes2 = false;
      let sawBes3 = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const header = (await page.locator('header').textContent().catch(() => '')) ?? '';
          if (header.includes('02/03')) sawBes2 = true;
          if (header.includes('03/03')) {
            sawBes3 = true;
            return true;
          }
          return false;
        },
        100_000,
        1200
      );

      screenshots.push(await saveUatScreenshot(page, 'persona-c-claire-backview', '01-backview-progression'));

      // On bes-3 (Detail Framing Study), test 3s Timer manual capture
      if (sawBes3) {
        await page.getByRole('button', { name: 'Start 3 second timer capture' }).click();
        await page.waitForTimeout(4500);
        screenshots.push(await saveUatScreenshot(page, 'persona-c-claire-backview', '02-bes3-after-timer'));
      }

      expect(sawBes2).toBe(true);
      expect(sawBes3).toBe(true);
      const backViewFrames = await readDetailedIndexedDbFrames(page);
      findings.push({
        id: 'C1-backview-3-scene',
        status: 'pass',
        summary: `Back-view progression: sawBes2=${sawBes2}, sawBes3=${sawBes3}, frames=${backViewFrames.length}`,
        evidence: backViewFrames.map((f) => `${f.shotId}(${f.postureScore}/${f.expressionScore})`).join(', '),
      });

      // Check hflip handedness on wle-1 using front camera (uat-wle-hflip.mp4)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, backViewFrames);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);
      await page.waitForTimeout(4000);
      const hflipHud = await readDebugHudText(page);
      screenshots.push(await saveUatScreenshot(page, 'persona-c-claire-backview', '03-wle1-hflip-front'));
      findings.push({
        id: 'C1-hflip-handedness',
        status: 'info',
        summary: `hflip 01-soft-editorial on mirrored front camera wle-1 HUD: "${hflipHud}"`,
      });

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport('persona-c-claire-backview', 'claire-backview', {
        persona: 'Persona C1 — Claire (Back-View Session & Handedness)',
        packId: 'legacy-back-view-session',
        bootStartEpochMs: activeSession.bootStartEpochMs,
        elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
        screenshots,
        spokenCues: allSpokenCues,
        hudTimeline,
        frames: allCapturedFrames,
        findings,
      });
    } finally {
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  test('Boot 4 · Personas C2 (Wrong-Direction Turns) & D1 (Late Entry)', async () => {
    test.setTimeout(220_000);

    activeSession = await connectBootedEmulator(
      mediaPath('uat-messy-wrong-dir.mp4'),
      mediaPath('uat-messy-late-entry.mp4')
    );

    const { context, page } = await launchAndroidChromePage(activeSession.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];

    try {
      // C2: Frontal pose (05-serene-chin-tilt) during bes-1 (face_hidden), then back-view recovery
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=legacy-back-view-session&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      let sawFrontalRejected = false;
      let sawFrontalLockBlocked = false;
      let capturedFrontalScreenshot = false;
      let bes1Captured = false;
      let wrongDirCaptureOnFrontal = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          const frames = await readDetailedIndexedDbFrames(page);
          if (hud.includes('Turn your back toward the camera')) {
            sawFrontalRejected = true;
            if (hud.includes('Lock NO')) {
              sawFrontalLockBlocked = true;
            }
            if (!capturedFrontalScreenshot) {
              screenshots.push(await saveUatScreenshot(page, 'persona-c-wrong-dir', '01-bes1-wrong-dir'));
              capturedFrontalScreenshot = true;
            }
            if (frames.some((f) => f.shotId === 'bes-1') && hud.includes('Turn your back toward the camera')) {
              wrongDirCaptureOnFrontal = true;
            }
          }
          if (frames.some((f) => f.shotId === 'bes-1')) {
            bes1Captured = true;
            if (sawFrontalRejected) {
              return true;
            }
          }
          return false;
        },
        36_000,
        600
      );
      if (!sawFrontalRejected && bes1Captured) {
        // Boot landed in back-view segment first; step back to bes-1 (01/03) to observe the next frontal phase
        if (await page.locator('header').textContent().then((t) => t?.includes('02/03'))) {
          await page.getByRole('button', { name: 'Previous shot' }).click();
        }
        await sampleUntil(
          page,
          activeSession.bootStartEpochMs,
          hudTimeline,
          async () => {
            const hud = await readDebugHudText(page);
            if (hud.includes('Turn your back toward the camera')) {
              sawFrontalRejected = true;
              if (hud.includes('Lock NO')) {
                sawFrontalLockBlocked = true;
              }
              if (!capturedFrontalScreenshot) {
                screenshots.push(await saveUatScreenshot(page, 'persona-c-wrong-dir', '01-bes1-wrong-dir'));
                capturedFrontalScreenshot = true;
              }
              return true;
            }
            return false;
          },
          28_000,
          600
        );
      }
      screenshots.push(await saveUatScreenshot(page, 'persona-c-wrong-dir', '01b-bes1-recovered'));
      const wrongDirSpoken = (await getSpokenCues(page)).some((c) =>
        c.text.includes('Turn your back toward the camera')
      );
      expect(sawFrontalRejected).toBe(true);
      expect(sawFrontalLockBlocked).toBe(true);
      expect(wrongDirCaptureOnFrontal).toBe(false);
      expect(bes1Captured).toBe(true);
      findings.push({
        id: 'C2-bes1-frontal-rejection',
        status: 'pass',
        summary: `bes-1 rejected frontal pose ("Turn your back toward the camera", spoken=${wrongDirSpoken}, lockBlocked=${sawFrontalLockBlocked}) and captured after back-view turn`,
      });

      // C2b: Backwards turn on frontal expression-gated shot (wle-3) coaches "Turn to face the camera"
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      let sawTurnToFaceCamera = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          if (hud.includes('Turn to face the camera')) {
            sawTurnToFaceCamera = true;
            return true;
          }
          return false;
        },
        32_000,
        600
      );
      screenshots.push(await saveUatScreenshot(page, 'persona-c-wrong-dir', '02-frontal-backwards-turn'));
      expect(sawTurnToFaceCamera).toBe(true);
      findings.push({
        id: 'C2-frontal-backwards-turn',
        status: 'pass',
        summary: 'Frontal expression-gated shot (wle-3) coached "Turn to face the camera" when turned backwards',
      });

      // D1: Late entry via front camera (uat-messy-late-entry.mp4: 8s empty wall -> 18s subject)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Switch front or rear camera' }).click();
      await expect(page.getByTestId('live-debug-hud')).toContainText('Cam user (m=true)', {
        timeout: 20_000,
      });
      await waitForAndroidCameraAndTracker(page);

      // Wait on wle-1 (non-locking) until the 8s empty wall phase appears, then advance to wle-3 for late-entry capture
      let sawOutOfFrame = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          if (hud.includes('Step into the frame')) {
            sawOutOfFrame = true;
            return true;
          }
          return false;
        },
        32_000,
        400
      );
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      let lateEntryCaptured = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          if (hud.includes('Step into the frame')) sawOutOfFrame = true;
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.length > 0) {
            lateEntryCaptured = true;
            return true;
          }
          return false;
        },
        36_000,
        600
      );
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '01-late-entry-recovery'));
      expect(sawOutOfFrame).toBe(true);
      expect(lateEntryCaptured).toBe(true);
      findings.push({
        id: 'D1-late-entry-recovery',
        status: 'pass',
        summary: `Late entry: sawOutOfFrame=${sawOutOfFrame}, capturedAfterEntry=${lateEntryCaptured}`,
      });

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport('persona-c-wrong-dir', 'claire-alex-part1', {
        persona: 'Personas C2 & D1 — Wrong Direction & Late Entry',
        packId: 'legacy-back-view-session / window-light-editorial',
        bootStartEpochMs: activeSession.bootStartEpochMs,
        elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
        screenshots,
        spokenCues: allSpokenCues,
        hudTimeline,
        frames: allCapturedFrames,
        findings,
      });
    } finally {
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  test('Boot 5 · Persona D2 (Alex: Countdown Abort, Poor Lighting, & Off-Level Tilt)', async () => {
    test.setTimeout(240_000);

    const session = await connectBootedEmulator(
      mediaPath('uat-messy-abort-break.mp4'),
      mediaPath('uat-messy-lighting.mp4')
    );
    activeSession = session;

    const { context, page } = await launchAndroidChromePage(session.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];
    const allSpokenCues: SpokenCueEntry[] = [];
    const allCapturedFrames: DetailedStoredFrame[] = [];
    let tiltStream: ReturnType<typeof startEmulatorTiltStream> | null = null;

    try {
      // 1. Mid-countdown abort & recovery on rear camera (uat-messy-abort-break.mp4: 24s loop)
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);

      // Synchronize to the 24s loop: stay on wle-1 (non-locking) until the 2.8s..4.6s empty wall appears,
      // then wait 20.5s so wle-3 opens right at t≈0.0s of the next loop (catching the 2.8s exit mid-countdown).
      let wallDetectedAtMs = 0;
      await sampleUntil(
        page,
        session.bootStartEpochMs,
        hudTimeline,
        async () => {
          const hud = await readDebugHudText(page);
          if (hud.includes('Step into the frame')) {
            wallDetectedAtMs = Date.now();
            return true;
          }
          return false;
        },
        28_000,
        250
      );
      if (wallDetectedAtMs > 0) {
        const remainingWaitMs = Math.max(0, 20_500 - (Date.now() - wallDetectedAtMs));
        if (remainingWaitMs > 0) {
          await page.waitForTimeout(remainingWaitMs);
        }
      }

      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      await clearSpokenCues(page);

      let sawAbortCue = false;
      let abortRecoveryCaptured = false;
      await sampleUntil(
        page,
        session.bootStartEpochMs,
        hudTimeline,
        async () => {
          const cues = await getSpokenCues(page);
          if (cues.some((c) => c.text.includes('Moved — hold still and try again'))) {
            sawAbortCue = true;
          }
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.length > 0 && sawAbortCue) {
            abortRecoveryCaptured = true;
            return true;
          }
          if (frames.length > 0 && elapsedSinceBootSec(session.bootStartEpochMs) > 55) {
            abortRecoveryCaptured = true;
            return true;
          }
          return false;
        },
        45_000,
        500
      );
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '02-abort-recovery'));
      expect(sawAbortCue).toBe(true);
      expect(abortRecoveryCaptured).toBe(true);
      findings.push({
        id: 'D2-mid-countdown-abort',
        status: 'pass',
        summary: `Countdown break & recovery: sawAbortCue=${sawAbortCue}, captured=${abortRecoveryCaptured}`,
      });

      // 2. Poor lighting & glare on front camera (uat-messy-lighting.mp4)
      // Disable Auto-Shutter while sampling so balanced frames never trigger Session Complete before backlit/dark/bright are observed.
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

      await page.getByRole('button', { name: 'Open director controls' }).click();
      const autoShutterToggle = page.getByRole('button', { name: /Hands-Free Auto-Shutter/ }).last();
      await autoShutterToggle.click();
      await expect(autoShutterToggle).toContainText('OFF');
      await page.getByRole('button', { name: 'Close director panel' }).click();

      let sawBacklit = false;
      let sawBacklitCue = false;
      let sawLowLight = false;
      let sawTooDarkCue = false;
      let sawBright = false;
      let sawBrightCue = false;
      const lightingDeadline = Date.now() + 44_000;
      let lastRecordedHud = '';
      while (Date.now() < lightingDeadline) {
        const snap = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="live-debug-hud"]');
          const hud = (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          const spoken =
            (window as unknown as { __cadreSpokenCues?: Array<{ text: string }> })
              .__cadreSpokenCues ?? [];
          const hasSpokenBacklit = spoken.some((c) =>
            /Backlit — turn 45° toward your window light/i.test(c.text)
          );
          return { hud, hasSpokenBacklit };
        });
        if (snap.hud && snap.hud !== lastRecordedHud) {
          lastRecordedHud = snap.hud;
          hudTimeline.push({
            atSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
            header: '03/03',
            hud: snap.hud,
          });
        }
        const cuePart = snap.hud.split('Cue:')[1] ?? '';
        if (snap.hud.includes('Light: backlit')) {
          sawBacklit = true;
          if (/Backlit — turn 45° toward your window light/i.test(cuePart)) {
            sawBacklitCue = true;
          }
        }
        if (snap.hasSpokenBacklit) {
          sawBacklitCue = true;
        }
        if (snap.hud.includes('Light: low-light')) {
          sawLowLight = true;
          if (/Too dark — move closer to a window or turn on a light/i.test(cuePart)) {
            sawTooDarkCue = true;
          }
        }
        if (snap.hud.includes('Light: bright')) {
          sawBright = true;
          if (/Bright glare — step out of direct light or pull a sheer curtain/i.test(cuePart)) {
            sawBrightCue = true;
          }
        }
        if (
          sawBacklit &&
          sawBacklitCue &&
          sawLowLight &&
          sawTooDarkCue &&
          sawBright &&
          sawBrightCue
        ) {
          break;
        }
        await page.waitForTimeout(100);
      }
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '03-lighting-matrix'));
      expect(sawBacklitCue).toBe(true);
      expect(sawTooDarkCue).toBe(true);
      expect(sawBrightCue).toBe(true);
      expect(await readDetailedIndexedDbFrames(page)).toHaveLength(0);
      findings.push({
        id: 'D2-lighting-advisories',
        status: 'pass',
        summary: `Lighting phases seen: backlit=${sawBacklit} (cue=${sawBacklitCue}), lowLight=${sawLowLight} (tooDarkCue=${sawTooDarkCue}), bright=${sawBright} (brightWarningCue=${sawBrightCue})`,
      });

      // 3. Off-level phone tilt via emulator sensor socket (115° -> +25° tilt blocks auto-capture; 90° -> 0° recovers)
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');
      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      await clearSpokenCues(page);

      tiltStream = startEmulatorTiltStream(activeSession.serial, 115);
      let hudTilted = '';
      let tiltWarnedInViewfinder = false;
      let tiltSpoken = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          hudTilted = await readDebugHudText(page);
          const tiltedCuePart = hudTilted.split('Cue:')[1] ?? '';
          if (/Tilt phone slightly (down|up) to level/i.test(tiltedCuePart)) {
            tiltWarnedInViewfinder = true;
          }
          const spoken = await getSpokenCues(page);
          if (spoken.some((c) => /Tilt phone slightly (down|up) to level/i.test(c.text))) {
            tiltSpoken = true;
          }
          return tiltWarnedInViewfinder && tiltSpoken;
        },
        16_000,
        400
      );
      await page.waitForTimeout(2500);
      const framesWhileTilted = (await readDetailedIndexedDbFrames(page)).length;

      // Open SetupSheet to confirm Android Chrome received the +25° tilt from sensor socket
      await page.getByRole('button', { name: 'Open lighting and camera setup guide' }).click();
      await expect(page.getByText('Phone Tilt Level')).toBeVisible();
      const tiltValueLocator = page.getByText(/[+-]?\d+° \/ target/);
      await tiltValueLocator.scrollIntoViewIfNeeded();
      const setupTiltText = (await tiltValueLocator.textContent().catch(() => '')) ?? '';
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '04-off-level-tilt'));
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();

      expect(tiltWarnedInViewfinder).toBe(true);
      expect(tiltSpoken).toBe(true);
      expect(framesWhileTilted).toBe(0);

      // Level phone back upright (90° -> 0° tilt) and verify recovery auto-capture succeeds
      tiltStream.setPitchDeg(90);
      let recoveredCaptureAfterLevel = false;
      await sampleUntil(
        page,
        activeSession.bootStartEpochMs,
        hudTimeline,
        async () => {
          const frames = await readDetailedIndexedDbFrames(page);
          if (frames.length > 0) {
            recoveredCaptureAfterLevel = true;
            return true;
          }
          return false;
        },
        32_000,
        700
      );
      expect(recoveredCaptureAfterLevel).toBe(true);

      findings.push({
        id: 'D2-off-level-tilt-gate',
        status: 'pass',
        summary: `With +25° phone tilt (${setupTiltText}), live & spoken tilt cue emitted (spoken=${tiltSpoken}), auto-capture blocked (${framesWhileTilted} frames), and upright 0° recovered to capture`,
      });

      appendUniqueSpokenCues(allSpokenCues, await getSpokenCues(page));
      appendUniqueFrames(allCapturedFrames, await readDetailedIndexedDbFrames(page));
      saveUatReport('persona-d-messy', 'alex-messy-environment', {
        persona: 'Persona D2 — Alex (Abort, Poor Lighting, & Off-Level Tilt)',
        packId: 'window-light-editorial',
        bootStartEpochMs: activeSession.bootStartEpochMs,
        elapsedSec: elapsedSinceBootSec(activeSession.bootStartEpochMs),
        screenshots,
        spokenCues: allSpokenCues,
        hudTimeline,
        frames: allCapturedFrames,
        findings,
      });
    } finally {
      if (tiltStream) tiltStream.stop();
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });

  test('Boot 6 · Persona D3 (Alex: Blur / Soft-Focus Capture Advisory)', async () => {
    test.setTimeout(180_000);

    const session = await connectBootedEmulator(
      mediaPath('uat-messy-blur.mp4'),
      mediaPath('uat-messy-lighting.mp4')
    );
    activeSession = session;

    const { context, page } = await launchAndroidChromePage(session.device);
    const screenshots: string[] = [];
    const hudTimeline: UatSessionReport['hudTimeline'] = [];
    const findings: UatSessionReport['findings'] = [];

    try {
      await resetAndroidOriginState(page);
      await page.goto('http://localhost:5173/?pack=window-light-editorial&debug=1&readyGate=0');
      await page.getByRole('button', { name: 'Start Guided Capture' }).click();
      await waitForAndroidCameraAndTracker(page);
      await page.getByRole('button', { name: 'Next shot' }).click();
      await page.getByRole('button', { name: 'Next shot' }).click();
      await expect(page.locator('header')).toContainText('03/03');

      await page.getByRole('button', { name: 'Capture photo now' }).click();
      await expect(
        page.getByText('Saved — photo may be soft; tap Retake or steady the phone')
      ).toBeVisible({ timeout: 10_000 });
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '05-blur-soft-focus-toast'));

      if (await page.getByText('Session Complete').isVisible().catch(() => false)) {
        await page.getByRole('button', { name: /Review Contact Sheet/ }).click();
      } else {
        await page.getByRole('button', { name: /Open Contact Sheet/ }).click();
      }
      await expect(page.getByText('Darkroom Contact Sheet')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText('Soft focus')).toBeVisible({ timeout: 10_000 });
      screenshots.push(await saveUatScreenshot(page, 'persona-d-messy', '06-blur-contact-sheet-badge'));

      const frames = await readDetailedIndexedDbFrames(page);
      expect(frames.length).toBeGreaterThanOrEqual(1);
      findings.push({
        id: 'D3-blur-sharpness-advisory',
        status: 'pass',
        summary:
          'Blurred capture triggered non-blocking soft-focus toast and ContactSheetModal "Soft focus" badge',
        evidence: `frames=${frames.length}`,
      });

      saveUatReport('persona-d-messy', 'alex-blur-advisory', {
        persona: 'Persona D3 — Alex (Blur / Soft-Focus Capture Advisory)',
        packId: 'window-light-editorial',
        bootStartEpochMs: session.bootStartEpochMs,
        elapsedSec: elapsedSinceBootSec(session.bootStartEpochMs),
        screenshots,
        spokenCues: await getSpokenCues(page),
        hudTimeline,
        frames,
        findings,
      });
    } finally {
      await context.close();
      stopAndroidEmulator();
      activeSession = null;
    }
  });
});
