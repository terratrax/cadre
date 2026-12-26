import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  installDynamicCameraFeed,
  installDynamicVideoRoute,
  playFixtureVideo,
} from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';
import {
  buildAbortMidCountdownManifest,
  buildBackViewCorpusManifest,
  buildOccludedAndLightingManifest,
  buildVideoCorpusSixExpressionsManifest,
  encodeShootUrlParam,
} from './helpers/manifests';

const VIDEOS_DIR = path.resolve(import.meta.dirname, 'fixtures/videos');

const REQUIRED_CORPUS_CLIPS = [
  '01-soft-editorial.mp4',
  '02-warm-smile.mp4',
  '03-confident-smize.mp4',
  '04-over-shoulder-allure.mp4',
  '05-serene-chin-tilt.mp4',
  '06-candid-laugh.mp4',
  '07-abort-mid-countdown.mp4',
  '08-bes2-reclining.mp4',
  '09-bes1-back-view.mp4',
  '10-occluded-and-lighting.mp4',
] as const;

function assertAllCorpusClipsPresent(): void {
  const missing: string[] = [];
  for (const filename of REQUIRED_CORPUS_CLIPS) {
    const fullPath = path.join(VIDEOS_DIR, filename);
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).size < 1024) {
      missing.push(fullPath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing or invalid required E2E video corpus clip(s):\n${missing.join('\n')}\nRun "node scripts/generate-e2e-corpus.mjs --execute" in /home/terratrax/code/terratrax/cadre to generate them.`
    );
  }
}

interface SpokenCueRecord {
  text: string;
  atMs: number;
}

async function installSpeechSynthesisSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const spoken: Array<{ text: string; atMs: number }> = [];

    class SpySpeechSynthesisUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      volume = 1;
      lang = 'en-US';
      onend: ((ev?: unknown) => void) | null = null;
      onerror: ((ev?: unknown) => void) | null = null;
      constructor(text = '') {
        this.text = String(text);
      }
    }

    const spySynth = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ name: 'Cadre E2E Voice', lang: 'en-US' }],
      cancel: () => {
        spySynth.speaking = false;
        spySynth.pending = false;
      },
      pause: () => {},
      resume: () => {},
      speak: (utterance: { text?: string; onend?: ((ev?: unknown) => void) | null }) => {
        const text = String(utterance?.text ?? '').trim();
        if (text) {
          spoken.push({ text, atMs: Date.now() });
        }
        window.setTimeout(() => {
          utterance?.onend?.();
        }, 10);
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };

    try {
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        configurable: true,
        writable: true,
        value: SpySpeechSynthesisUtterance,
      });
    } catch {
      // Ignore if non-configurable
    }

    try {
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: spySynth,
      });
    } catch {
      if (window.speechSynthesis) {
        window.speechSynthesis.speak = spySynth.speak as unknown as typeof window.speechSynthesis.speak;
        window.speechSynthesis.cancel = spySynth.cancel;
      }
    }

    (window as unknown as { __cadreSpokenCues?: Array<{ text: string; atMs: number }> }).__cadreSpokenCues =
      spoken;
    window.addEventListener('cadre:spoken-cue', (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; source?: string }>).detail;
      if (detail?.source !== 'studio-audio') return;
      const text = String(detail?.text ?? '').trim();
      if (text) {
        spoken.push({ text, atMs: Date.now() });
      }
    });
  });
}

async function getSpokenCues(page: Page): Promise<SpokenCueRecord[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as { __cadreSpokenCues?: Array<{ text: string; atMs: number }> }
      ).__cadreSpokenCues?.slice() ?? []
  );
}

interface DetailedStoredFrame {
  id: string;
  shotId: string;
  expressionName: string;
  postureScore: number;
  expressionScore: number;
}

async function readDetailedIndexedDbFrames(page: Page): Promise<DetailedStoredFrame[]> {
  return page.evaluate(
    () =>
      new Promise<DetailedStoredFrame[]>((resolve, reject) => {
        const req = indexedDB.open('cadre_studio_db', 1);
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('frames')) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction('frames', 'readonly');
          const getAll = tx.objectStore('frames').getAll();
          getAll.onerror = () => {
            db.close();
            reject(getAll.error ?? new Error('Failed to read frames'));
          };
          getAll.onsuccess = () => {
            const rows = (getAll.result || []) as Array<Record<string, unknown>>;
            db.close();
            resolve(
              rows.map((r) => ({
                id: String(r.id ?? ''),
                shotId: String(r.shotId ?? ''),
                expressionName: String(r.expressionName ?? ''),
                postureScore: Number(r.postureScore ?? 0),
                expressionScore: Number(r.expressionScore ?? 0),
              }))
            );
          };
        };
      })
  );
}

async function readDebugHudText(page: Page): Promise<string> {
  return (await page.getByTestId('live-debug-hud').textContent().catch(() => '')) ?? '';
}

test.describe('Layer 2 · Synthetic .mp4 Video Corpus E2E (R3 & R5)', () => {
  test.beforeAll(() => {
    assertAllCorpusClipsPresent();
  });

  test('completes full guided lock (requireExpressionLock: true) across all 6 EXPRESSION_PROFILES with auto-advance', async ({
    page,
  }) => {
    test.setTimeout(150_000);

    await installSpeechSynthesisSpy(page);
    await installDynamicVideoRoute(page);
    await installDynamicCameraFeed(page, undefined, { width: 540, height: 720, fps: 16 });

    const manifest = buildVideoCorpusSixExpressionsManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    const steps = [
      {
        clip: '01-soft-editorial.mp4',
        shotId: 'vc-01-soft-editorial',
        expectedShotCounter: '01/06',
        expectedExpressionName: 'Editorial Gaze',
        expectOffCenterLeft: true,
        checkNoCloserCue: false,
      },
      {
        clip: '02-warm-smile.mp4',
        shotId: 'vc-02-warm-smile',
        expectedShotCounter: '02/06',
        expectedExpressionName: 'Warm Smile',
        expectOffCenterLeft: false,
        checkNoCloserCue: false,
      },
      {
        clip: '03-confident-smize.mp4',
        shotId: 'vc-03-confident-smize',
        expectedShotCounter: '03/06',
        expectedExpressionName: 'Confident Smize',
        expectOffCenterLeft: false,
        checkNoCloserCue: false,
      },
      {
        clip: '04-over-shoulder-allure.mp4',
        shotId: 'vc-04-over-shoulder-allure',
        expectedShotCounter: '04/06',
        expectedExpressionName: 'Over-Shoulder',
        expectOffCenterLeft: false,
        checkNoCloserCue: true,
      },
      {
        clip: '05-serene-chin-tilt.mp4',
        shotId: 'vc-05-serene-chin-tilt',
        expectedShotCounter: '05/06',
        expectedExpressionName: 'Serene Tilt',
        expectOffCenterLeft: false,
        checkNoCloserCue: false,
      },
      {
        clip: '06-candid-laugh.mp4',
        shotId: 'vc-06-candid-laugh',
        expectedShotCounter: '06/06',
        expectedExpressionName: 'Candid Laugh',
        expectOffCenterLeft: false,
        checkNoCloserCue: false,
      },
    ] as const;

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      await expect(page.locator('header').getByText(step.expectedShotCounter)).toBeVisible({
        timeout: 15_000,
      });

      const observedHudSnapshots: string[] = [];
      await playFixtureVideo(page, step.clip, { loop: i > 0, fps: 16 });

      if (step.expectOffCenterLeft) {
        await expect
          .poll(
            async () => {
              const hud = await readDebugHudText(page);
              observedHudSnapshots.push(hud);
              return hud;
            },
            { timeout: 10_000 }
          )
          .toContain('Take one small step to your left');
      }

      // Wait for countdown step (3, 2, or 1) and IndexedDB frame persistence (allowing R4 micro-bursts on soft-accepted shots)
      const expectedCount = i + 1;
      await expect
        .poll(
          async () => {
            const hud = await readDebugHudText(page);
            if (hud) observedHudSnapshots.push(hud);
            const frames = await readDetailedIndexedDbFrames(page);
            return new Set(frames.map((f) => f.shotId)).size;
          },
          { timeout: 30_000 }
        )
        .toBe(expectedCount);

      if (step.checkNoCloserCue) {
        for (const hud of observedHudSnapshots) {
          expect(hud).not.toContain('Step a little closer toward the camera');
        }
      }

      const frames = await readDetailedIndexedDbFrames(page);
      const captured = frames.find((f) => f.shotId === step.shotId);
      expect(captured).toBeDefined();
      expect(captured?.expressionName).toBe(step.expectedExpressionName);
      expect(captured?.postureScore).toBeGreaterThanOrEqual(78);
      expect(captured?.expressionScore).toBeGreaterThanOrEqual(75);
    }

    await expect(page.getByRole('heading', { name: 'All 6 Shots Captured' })).toBeVisible({
      timeout: 15_000,
    });
    const spoken = await getSpokenCues(page);
    expect(spoken.some((s) => s.text === '3' || s.text === '2' || s.text === '1')).toBe(true);
  });

  test('aborts mid-countdown on movement, enforces 1800ms cooldown, and completes recovery capture', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    await installSpeechSynthesisSpy(page);
    await installDynamicVideoRoute(page);
    await installDynamicCameraFeed(page, undefined, { width: 540, height: 720, fps: 16 });

    const manifest = buildAbortMidCountdownManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    await playFixtureVideo(page, '07-abort-mid-countdown.mp4', { loop: false, fps: 16 });

    // Confirm countdown starts before the t=2.8s exit
    await expect(page.getByText('HOLD POSE & EXPRESSION')).toBeVisible({ timeout: 15_000 });

    // Wait for mid-countdown movement abort voice cue
    let abortRecord: SpokenCueRecord | undefined;
    await expect
      .poll(
        async () => {
          const cues = await getSpokenCues(page);
          abortRecord = cues.find((c) => c.text === 'Moved — hold still and try again');
          return Boolean(abortRecord);
        },
        { timeout: 15_000 }
      )
      .toBe(true);

    // Immediately after abort: 0 captures in IndexedDB
    expect(await readIndexedDbFrames(page)).toHaveLength(0);

    // During the 1800ms cooldown window, no capture may fire
    await page.waitForTimeout(1000);
    expect(await readIndexedDbFrames(page)).toHaveLength(0);

    // After cooldown + 1.2s hold + 3-2-1 countdown, recovery capture succeeds
    await expect
      .poll(async () => (await readIndexedDbFrames(page)).length, { timeout: 25_000 })
      .toBe(1);

    const stored = await readDetailedIndexedDbFrames(page);
    expect(stored).toHaveLength(1);
    expect(stored[0].shotId).toBe('vc-07-abort-recovery');
    expect(stored[0].postureScore).toBeGreaterThanOrEqual(78);
    expect(stored[0].expressionScore).toBeGreaterThanOrEqual(75);
  });

  test('locks reclining (bes-2) without false closer cue and corrects back-view centering (bes-1)', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    await installSpeechSynthesisSpy(page);
    await installDynamicVideoRoute(page);
    await installDynamicCameraFeed(page, undefined, { width: 720, height: 540, fps: 16 });

    const manifest = buildBackViewCorpusManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Shot 1: bes-2 prone_reclining
    await expect(page.locator('header').getByText('01/02')).toBeVisible();
    const recliningHuds: string[] = [];
    await playFixtureVideo(page, '08-bes2-reclining.mp4', { loop: false, fps: 16 });

    await expect
      .poll(
        async () => {
          const hud = await readDebugHudText(page);
          if (hud) recliningHuds.push(hud);
          return (await readIndexedDbFrames(page)).length;
        },
        { timeout: 20_000 }
      )
      .toBe(1);

    for (const hud of recliningHuds) {
      expect(hud).not.toContain('Step a little closer toward the camera');
    }

    // Auto-advance to Shot 2: bes-1 back-view (face_hidden)
    await expect(page.locator('header').getByText('02/02')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Faceless', { exact: true }).first()).toBeVisible();

    await playFixtureVideo(page, '09-bes1-back-view.mp4', { loop: false, fps: 16 });

    // Off-center back-view near camera-left MUST emit corrected "step to your right" cue
    await expect
      .poll(async () => await readDebugHudText(page), { timeout: 10_000 })
      .toContain('Take one small step to your right');

    await expect
      .poll(async () => (await readIndexedDbFrames(page)).length, { timeout: 20_000 })
      .toBe(2);

    const frames = await readDetailedIndexedDbFrames(page);
    expect(frames.map((f) => f.shotId).sort()).toEqual(['bes-1', 'bes-2']);
    for (const f of frames) {
      expect(f.postureScore).toBeGreaterThanOrEqual(78);
    }
  });

  test('detects occluded arm, backlit & pitch-dark auto-shutter blocks, and recovers to capture', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    await installSpeechSynthesisSpy(page);
    await installDynamicVideoRoute(page);
    await installDynamicCameraFeed(page, undefined, { width: 540, height: 720, fps: 16 });

    const manifest = buildOccludedAndLightingManifest();
    await page.goto(`${encodeShootUrlParam(manifest)}&debug=1&readyGate=0`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    // Phase A (0.0s .. 7.4s): Left arm occluded -> cue + auto-shutter blocked -> enters frame -> capture 1
    await playFixtureVideo(page, '10-occluded-and-lighting.mp4', {
      loop: false,
      fps: 16,
      startTimeSec: 0,
    });

    await expect
      .poll(async () => await readDebugHudText(page), { timeout: 10_000 })
      .toMatch(/Step back slightly so your (left|right) arm is in view/);
    expect(await readIndexedDbFrames(page)).toHaveLength(0);

    await expect
      .poll(async () => (await readIndexedDbFrames(page)).length, { timeout: 20_000 })
      .toBe(1);

    // Wait for auto-advance to Shot 2 (02/02) before starting Phase B at t=7.4s
    await expect(page.locator('header').getByText('02/02')).toBeVisible({ timeout: 15_000 });

    // Phase B (7.4s .. 16.4s): Backlit -> Low Light (< 30 lum, Too dark block) -> Balanced -> capture 2
    await playFixtureVideo(page, '10-occluded-and-lighting.mp4', {
      loop: false,
      fps: 16,
      startTimeSec: 7.4,
    });

    await expect(page.getByText('Light · Backlit')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Light · Low Light')).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => await readDebugHudText(page), { timeout: 10_000 })
      .toContain('Too dark — move closer to a window or turn on a light');

    // Auto-shutter must still be blocked during pitch-dark segment
    expect(await readIndexedDbFrames(page)).toHaveLength(1);

    await expect(page.getByText('Light · Balanced')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await readIndexedDbFrames(page)).length, { timeout: 20_000 })
      .toBe(2);

    const frames = await readDetailedIndexedDbFrames(page);
    expect(frames.map((f) => f.shotId).sort()).toEqual(['vc-10-lighting', 'vc-10-occluded']);
  });
});
