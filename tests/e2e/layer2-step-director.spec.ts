import { expect, type Page, test } from '@playwright/test';
import { SAMPLE_SHOOT_PACKS } from '../../src/data/samplePacks';
import type { QRShootManifest } from '../../src/types/shoot';
import { installDynamicCameraFeed, loadFixtureDataUrl } from './helpers/dynamicCamera';
import { readIndexedDbFrames } from './helpers/indexedDb';
import { buildCalibratedE2EManifest, encodeShootUrlParam } from './helpers/manifests';

interface SpokenCueEntry {
  text: string;
  source: string;
}

async function installSpeechSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const cues: Array<{ text: string; source: string }> = [];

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
          cues.push({ text, source: 'speech-synthesis' });
        }
        window.setTimeout(() => {
          utterance?.onend?.();
        }, 15);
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

    (window as unknown as { __cadreStepCues?: Array<{ text: string; source: string }> }).__cadreStepCues =
      cues;
    window.addEventListener('cadre:spoken-cue', (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; source?: string }>).detail;
      if (detail?.source !== 'studio-audio') return;
      const text = String(detail?.text ?? '').trim();
      if (text) {
        cues.push({ text, source: 'studio-audio' });
      }
    });
  });
}

async function getSpokenCues(page: Page): Promise<SpokenCueEntry[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as { __cadreStepCues?: Array<{ text: string; source: string }> }
      ).__cadreStepCues?.slice() ?? []
  );
}

function buildSequentialStepsManifest(): QRShootManifest {
  const calibrated = buildCalibratedE2EManifest();
  const base1 = calibrated.shots[0];
  const base2 = calibrated.shots[1];

  return {
    ...calibrated,
    id: 'e2e-step-director-seq',
    shootTitle: 'E2E Step Director Sequential',
    shots: [
      {
        ...base1,
        startingPosition: 'Stand centered about 2 meters back facing the camera.',
        poseBrief: 'Keep your shoulders relaxed and head level facing the lens.',
        steps: [
          {
            id: 'sd-seq-mark',
            category: 'mark_frame',
            label: 'Mark & Frame',
            prompts: [
              'Step into the center of the frame.',
              'Center your torso with headroom.',
              'Hold steady in the middle of the frame.',
            ],
            microAffirmation: 'Good.',
            condition: { kind: 'in_frame_centered' },
          },
          {
            id: 'sd-seq-base',
            category: 'base_turn',
            label: 'Base Stance',
            prompts: [
              'Stand tall facing the camera.',
              'Square your shoulders softly toward the lens.',
              'Hold an easy upright stance.',
            ],
            microAffirmation: 'Nice.',
            condition: { kind: 'torso_orientation', expectedFacing: 'front' },
          },
          {
            id: 'sd-seq-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: [
              'Relax both shoulders evenly downward.',
              'Let your shoulders drop softly.',
              'Keep your neckline level and calm.',
            ],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
        ],
      },
      {
        ...base2,
        startingPosition: 'Turn away from the camera for the second shot.',
      },
    ],
  };
}

function buildUnmetStepManifest(): QRShootManifest {
  const calibrated = buildCalibratedE2EManifest();
  const base1 = calibrated.shots[0];

  return {
    ...calibrated,
    id: 'e2e-step-director-soft-accept',
    shootTitle: 'E2E Step Director Soft Accept',
    shots: [
      {
        ...base1,
        id: 'sd-soft-shot-1',
        poseGroupKey: 'sd-soft-shot-1',
        startingPosition: 'Stand centered facing the camera.',
        poseBrief: 'Hold your shoulders level while testing step soft-accept.',
        jointTargets: [
          {
            id: 'shoulderTilt',
            label: 'Shoulders',
            targetDeg: 0,
            toleranceDeg: 45,
            weight: 0.5,
            cueTooLow: 'Level shoulders slightly',
            cueTooHigh: 'Level shoulders slightly',
          },
          {
            id: 'leftElbow',
            label: 'Left Arm',
            targetDeg: 35,
            toleranceDeg: 10,
            weight: 0.5,
            cueTooLow: 'Open your left elbow slightly',
            cueTooHigh: 'Bring your left hand up near your collarbone',
          },
        ],
        steps: [
          {
            id: 'sd-sa-mark',
            category: 'mark_frame',
            label: 'Mark & Frame',
            prompts: [
              'Step into the center of the frame.',
              'Center your torso with headroom.',
              'Hold steady in center frame.',
            ],
            microAffirmation: 'Good.',
            condition: { kind: 'in_frame_centered' },
          },
          {
            id: 'sd-sa-shoulders',
            category: 'shoulders',
            label: 'Shoulders',
            prompts: [
              'Relax both shoulders evenly downward.',
              'Let your shoulders settle softly.',
              'Keep your shoulders level.',
            ],
            microAffirmation: 'Soft.',
            condition: { kind: 'joint_target', jointIds: ['shoulderTilt'] },
          },
          {
            id: 'sd-sa-hands',
            category: 'hands_arms',
            label: 'Collarbone Reach',
            prompts: [
              'Lift your left fingertips lightly to your collarbone.',
              'Float your left elbow gently away from your ribs.',
              'Touch your collarbone softly with your left hand.',
            ],
            microAffirmation: 'Lovely.',
            condition: { kind: 'joint_target', jointIds: ['leftElbow'] },
            allowMirror: false,
          },
        ],
      },
    ],
  };
}

test.describe('Layer 2 · Step-by-Step Director, Soft-Accept, Clicker & Cache Rehydration', () => {
  test('delivers Stage 1 opening, progresses sequential PoseStep[] with spoken cues, and captures + advances', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await installSpeechSpy(page);
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const manifest = buildSequentialStepsManifest();
    await page.goto(`${encodeShootUrlParam(manifest, { preserveSteps: true })}&debug=1`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    const stepCard = page.getByTestId('step-director-progress');
    await expect(stepCard).toBeVisible();
    await expect(stepCard).toContainText('Stage 1 · Ready Gate');

    const readyBtn = page.getByTestId('ready-gesture-button');
    await expect(readyBtn).toBeVisible();

    // Verify Stage 1 spoken sequence includes Shot X of Y + startingPosition + ready prompt
    const expectedStart = manifest.shots[0].startingPosition!;
    await expect
      .poll(
        async () => {
          const texts = (await getSpokenCues(page)).map((c) => c.text);
          return (
            texts.some((t) => t.includes('Shot 1 of 2.')) &&
            texts.some((t) => t.includes(expectedStart))
          );
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    // Unlock Stage 1 ready gate
    await readyBtn.click();
    await expect(readyBtn).toBeHidden();

    // Verify Stage 2 progression updates UI pills & locks steps -> captures -> advances to Shot 2
    await expect(stepCard).toContainText(/Step \d+ of 3|All Steps Locked/, { timeout: 10_000 });
    await expect(stepCard).toContainText('Mark & Frame');
    await expect(stepCard).toContainText('Base Stance');
    await expect(stepCard).toContainText('Shoulders');
    await expect(stepCard).toContainText('All Steps Locked', { timeout: 20_000 });

    await expect
      .poll(
        async () => (await getSpokenCues(page)).map((c) => c.text),
        { timeout: 10_000 }
      )
      .toContain("Great, let's dial in your pose.");

    // Shot 1 captures and auto-advances to Shot 2 (which announces "Shot 2 of 2.")
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (1 photos)' })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.locator('header').getByText('02/02')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(
        async () => (await getSpokenCues(page)).some((c) => c.text.includes('Shot 2 of 2.')),
        { timeout: 10_000 }
      )
      .toBe(true);

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(1);
    expect(frames[0].shotId).toBe(manifest.shots[0].id);
  });

  test('soft-accepts un-met step without repeating cues verbatim, completes countdown cleanly, and saves 2-frame micro-burst', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await installSpeechSpy(page);
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const manifest = buildUnmetStepManifest();
    await page.goto(`${encodeShootUrlParam(manifest, { preserveSteps: true })}&readyGate=0&debug=1`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    const stepCard = page.getByTestId('step-director-progress');
    await expect(stepCard).toBeVisible();

    // First two steps pass/auto-skip on frontal pose, stopping on Collarbone Reach (leftElbow unmet)
    await expect(stepCard).toContainText('Step 3 of 3', { timeout: 10_000 });
    await expect(stepCard).toContainText('Collarbone Reach');

    // Progresses to Try 2/3 without repeating Try 1 prompt verbatim, then soft-accepts
    await expect(stepCard).toContainText('Try 2/3', { timeout: 10_000 });
    await expect(stepCard).toContainText('Soft 1', { timeout: 15_000 });
    await expect(stepCard).toContainText('All Steps Locked', { timeout: 10_000 });

    // Soft-accepted step must NOT abort countdown and must auto-trigger a 2-frame micro-burst
    await expect(page.getByText('Session Complete')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole('button', { name: /Review Contact Sheet \(2\)/ })).toBeVisible();

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(2);
    expect(frames.map((f) => f.takeIndex).sort((a, b) => a - b)).toEqual([1, 2]);

    // Verify distinct phrasings (never repeated verbatim) for the unmet step
    const unmetPrompts = manifest.shots[0].steps![2].prompts;
    const spokenTexts = (await getSpokenCues(page)).map((c) => c.text);
    const prompt1Count = spokenTexts.filter((t) => t === unmetPrompts[0]).length;
    const prompt2Count = spokenTexts.filter((t) => t === unmetPrompts[1]).length;
    const prompt3Count = spokenTexts.filter((t) => t === unmetPrompts[2]).length;
    expect(prompt1Count).toBeLessThanOrEqual(1);
    expect(prompt2Count).toBeLessThanOrEqual(1);
    expect(prompt3Count).toBeLessThanOrEqual(1);
    expect(prompt1Count + prompt2Count).toBeGreaterThanOrEqual(2);
  });

  test('supports Bluetooth clicker (AudioVolumeUp / Enter) override across Stage 1, Stage 2 steps, and capture', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await installSpeechSpy(page);
    const frontalUrl = loadFixtureDataUrl('pose-standing-frontal.jpg');
    await installDynamicCameraFeed(page, frontalUrl, { width: 1080, height: 1440, fps: 15 });

    const manifest = buildUnmetStepManifest();
    await page.goto(`${encodeShootUrlParam(manifest, { preserveSteps: true })}&debug=1`);
    await page.getByRole('button', { name: 'Close setup sheet' }).click();
    await expect(page.getByText('Loading pose & face tracker...')).toBeHidden({ timeout: 30_000 });

    const stepCard = page.getByTestId('step-director-progress');
    await expect(stepCard).toContainText('Stage 1 · Ready Gate');
    await expect(page.getByTestId('ready-gesture-button')).toBeVisible();

    // Clear focus from any button so Enter override is never swallowed by an interactive control
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    // Clicker press #1 (AudioVolumeUp): unlocks Stage 1 Ready Gate
    await page.keyboard.press('AudioVolumeUp');
    await expect(page.getByTestId('ready-gesture-button')).toBeHidden({ timeout: 5_000 });
    await expect(stepCard).toContainText(/Step \d+ of 3/, { timeout: 10_000 });

    // Wait for Stage 2 to reach the unmet final step (or soft-accept active steps via Enter)
    await expect(stepCard).toContainText('Step 3 of 3', { timeout: 10_000 });
    await expect(stepCard).toContainText('Collarbone Reach');

    // Clicker press #2 (Enter): soft-accepts final step and triggers capture immediately (with 2-frame micro-burst)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });
    await page.keyboard.press('Enter');

    await expect(stepCard).toContainText('Soft 1', { timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Open Contact Sheet (2 photos)' })).toBeVisible({
      timeout: 15_000,
    });

    const frames = await readIndexedDbFrames(page);
    expect(frames).toHaveLength(2);

    // Open Diagnostics to verify clicker_override telemetry is recorded
    await page.getByRole('button', { name: 'Device Check (T1–T7)' }).click();
    const telemetryCard = page.getByTestId('step-telemetry-card');
    await expect(telemetryCard).toBeVisible();
    await expect(telemetryCard).toContainText(/clicker_accepted.*clicker_override/);
  });

  test('rehydrates stale cadre_active_manifest_v1 built-in pack into v2 with fresh startingPosition & steps', async ({
    page,
  }) => {
    const builtInPack = SAMPLE_SHOOT_PACKS[0];
    const staleLegacyManifest = {
      ...builtInPack,
      shootTitle: 'Legacy Stale Pack Title',
      shots: builtInPack.shots.map((shot, idx) => {
        const clone = { ...shot } as Record<string, unknown>;
        delete clone.steps;
        delete clone.startingPosition;
        if (idx === 0) {
          clone.expressionId = 'warm-smile';
        }
        return clone;
      }),
    };

    // Seed stale v1 key on diagnostics route (suppresses auto-shutter), then reload root '/'
    await page.goto('/?diagnostics=1');
    await page.evaluate((staleJson) => {
      localStorage.removeItem('cadre_active_manifest_v2');
      localStorage.setItem('cadre_active_manifest_v1', staleJson);
    }, JSON.stringify(staleLegacyManifest));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Window Light Editorial' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('header').getByText('01/03')).toBeVisible();

    const storageState = await page.evaluate(() => ({
      v1: localStorage.getItem('cadre_active_manifest_v1'),
      v2: localStorage.getItem('cadre_active_manifest_v2'),
    }));

    expect(storageState.v1).toBeNull();
    expect(storageState.v2).not.toBeNull();

    const rehydrated = JSON.parse(storageState.v2!) as QRShootManifest;
    expect(rehydrated.id).toBe(builtInPack.id);
    expect(rehydrated.shootTitle).toBe(builtInPack.shootTitle);
    expect(rehydrated.shots).toHaveLength(builtInPack.shots.length);

    // User override on Shot 0 expressionId is preserved while fresh startingPosition & steps are restored
    expect(rehydrated.shots[0].expressionId).toBe('warm-smile');
    for (let i = 0; i < builtInPack.shots.length; i += 1) {
      expect(rehydrated.shots[i].startingPosition).toBe(builtInPack.shots[i].startingPosition);
      expect(rehydrated.shots[i].steps).toEqual(builtInPack.shots[i].steps);
    }
  });
});
