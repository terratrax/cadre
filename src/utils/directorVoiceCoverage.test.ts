import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeSlugFilename, RUNTIME_CUES, STAGE1_SHOT_PREFIXES } from '@/scripts/generate-director-voice.mjs';
import { DIRECTOR_VOICE_MANIFEST } from '@/src/data/directorVoiceManifest';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { normalizeCueKey } from '@/src/utils/audioCoach';
import { adaptBc2ManifestToCadre, BC2_STATIC_CUES } from '@/src/utils/bc2ManifestAdapter';
import {
  buildSpokenShotBriefClips,
  buildStage1OpeningClips,
  DERIVED_STEP_STATIC_CUES,
  TILT_CUE_BY_DIRECTION,
} from '@/src/utils/poseEngine';

const SLUG_PATH_REGEX = /^\/audio\/director\/[a-z0-9-]+-[a-f0-9]{8}\.mp3$/;

describe('DIRECTOR_VOICE_MANIFEST 100% phrase coverage & voice-aware hashing', () => {
  it('covers 100% of runtime cues, expressions, sample packs, and BC2/derived step cues', () => {
    const expectedPhrases = new Set<string>();
    const add = (raw: string | undefined) => {
      if (!raw) return;
      const norm = normalizeCueKey(raw);
      if (norm) expectedPhrases.add(norm);
    };

    // 1. All runtime cues + all 1 <= X <= Y <= 12 Stage 1 prefixes (78 entries)
    expect(STAGE1_SHOT_PREFIXES).toHaveLength(78);
    for (const cue of RUNTIME_CUES) add(cue);
    for (const prefix of STAGE1_SHOT_PREFIXES) add(prefix);

    for (const explicitRuntimeCue of [
      '3',
      '2',
      '1',
      'Got it.',
      'Burst saved.',
      'Softly turn your chin slightly',
      'Right there.',
      'Faceless pose. No need to look at the camera.',
      "Great, let's dial in your pose.",
      "Raise one hand above your head when you're ready",
      "Raise your hand when you're ready.",
      'Framing guide active — tap 3s Timer or Shutter when ready',
      'Moved — hold still and try again',
      'All shots complete. Come back to your phone to review your Contact Sheet.',
      'Hold right there — perfect alignment',
      'Turn slightly toward your window light',
      'Audio diagnostics sweep ready.',
    ]) {
      add(explicitRuntimeCue);
    }

    // 2. Every ExpressionProfile in src/data/expressions.ts
    for (const profile of Object.values(EXPRESSION_PROFILES)) {
      add(profile.moodNote);
      add(`Expression: ${profile.moodNote}`);
      for (const rule of profile.rules) {
        add(rule.cueLow);
        add(rule.cueHigh);
        for (const alt of rule.altCuesLow ?? []) add(alt);
        for (const alt of rule.altCuesHigh ?? []) add(alt);
      }
    }

    // 3. Every ShotDirective in src/data/samplePacks.ts
    for (const pack of SAMPLE_SHOOT_PACKS) {
      const total = pack.shots.length;
      pack.shots.forEach((shot, idx) => {
        add(shot.startingPosition);
        for (const clip of buildSpokenShotBriefClips(shot, idx, total, { requireReadyGesture: true })) {
          add(clip);
        }
        for (const clip of buildSpokenShotBriefClips(shot, idx, total, { requireReadyGesture: false })) {
          add(clip);
        }
        for (const clip of buildStage1OpeningClips(shot, idx, total, { requireReadyGesture: true })) {
          add(clip);
        }
        for (const clip of buildStage1OpeningClips(shot, idx, total, { requireReadyGesture: false })) {
          add(clip);
        }
        for (const jt of shot.jointTargets) {
          add(jt.cueTooLow);
          add(jt.cueTooHigh);
          for (const alt of jt.altCuesTooLow ?? []) add(alt);
          for (const alt of jt.altCuesTooHigh ?? []) add(alt);
        }
        for (const step of shot.steps ?? []) {
          for (const prompt of step.prompts) add(prompt);
          add(step.microAffirmation);
        }
      });
    }

    // 4. BC2 static cues, derived step static cues, and adapted BC2 shots
    for (const cue of BC2_STATIC_CUES) add(cue);
    for (const cue of DERIVED_STEP_STATIC_CUES) add(cue);

    const sampleBc2 = adaptBc2ManifestToCadre({
      schemaVersion: 1,
      shootId: 'bc2-coverage-check',
      scenes: [{ sceneId: 'sc-1', name: 'Window Scene', lightFamily: 'window' }],
      shots: [
        { shotIndex: 0, lookId: 'cat-front', title: 'Front', sceneId: 'sc-1', gaze: 'direct_camera' },
        { shotIndex: 1, lookId: 'cat-back', title: 'Back', sceneId: 'sc-1', gaze: 'face_hidden', faceless: true },
        { shotIndex: 2, lookId: 'cat-over', title: 'Over', sceneId: 'sc-1', gaze: 'over_shoulder_camera' },
      ],
    });
    expect(sampleBc2).not.toBeNull();
    for (const shot of sampleBc2?.shots ?? []) {
      add(shot.startingPosition);
      for (const jt of shot.jointTargets) {
        add(jt.cueTooLow);
        add(jt.cueTooHigh);
      }
      for (const step of shot.steps ?? []) {
        for (const prompt of step.prompts) add(prompt);
        add(step.microAffirmation);
      }
    }

    const missing: string[] = [];
    const invalidPaths: Array<{ phrase: string; url: string }> = [];

    for (const phrase of expectedPhrases) {
      const url = DIRECTOR_VOICE_MANIFEST[phrase];
      if (!url) {
        missing.push(phrase);
      } else if (!SLUG_PATH_REGEX.test(url)) {
        invalidPaths.push({ phrase, url });
      }
    }

    expect(missing).toEqual([]);
    expect(invalidPaths).toEqual([]);

    for (const [phrase, url] of Object.entries(DIRECTOR_VOICE_MANIFEST)) {
      expect(SLUG_PATH_REGEX.test(url), `Invalid manifest path for "${phrase}": ${url}`).toBe(true);
      expect(url).toBe(`/audio/director/${makeSlugFilename(phrase)}`);
    }
  });

  it('hashes ${model}:${voice}:${phrase} in makeSlugFilename so model/voice changes bust clip slugs', () => {
    const phrase = 'Hold right there — perfect alignment';
    const defaultSlug = makeSlugFilename(phrase);
    const diffVoiceSlug = makeSlugFilename(phrase, 'gemini-2.5-flash-preview-tts', 'Rachel');
    const diffModelSlug = makeSlugFilename(phrase, 'tts-elevenlabs-turbo-v2-5', 'Sulafat');
    const veniceSlug = makeSlugFilename(phrase, 'tts-elevenlabs-turbo-v2-5', 'Rachel');

    expect(defaultSlug).toMatch(/^[a-z0-9-]+-[a-f0-9]{8}\.mp3$/);
    expect(diffVoiceSlug).not.toBe(defaultSlug);
    expect(diffModelSlug).not.toBe(defaultSlug);
    expect(veniceSlug).not.toBe(diffVoiceSlug);
    expect(veniceSlug).not.toBe(diffModelSlug);

    const expectedHash = crypto
      .createHash('sha256')
      .update(`tts-elevenlabs-turbo-v2-5:Rachel:${phrase}`)
      .digest('hex')
      .slice(0, 8);
    expect(veniceSlug).toBe(`hold-right-there-perfect-alignment-${expectedHash}.mp3`);
  });

  it('covers all iter-03 viewfinder cue strings and keeps Rotate phone to portrait visual-only', () => {
    const requiredKeys = [
      ...Object.values(TILT_CUE_BY_DIRECTION),
      'Nice.',
      'Perfect.',
      'Turn to face the camera',
      'Burst saved.',
      'Softly turn your chin slightly',
      'Hold right there — perfect alignment',
    ];
    for (const phrase of requiredKeys) {
      const norm = normalizeCueKey(phrase);
      expect(
        Boolean(DIRECTOR_VOICE_MANIFEST[norm]),
        `Missing manifest entry for "${phrase}" (normalized: "${norm}")`
      ).toBe(true);
    }

    const speakPaths = [
      'src/hooks/useVisionDirector.ts',
      'src/utils/stepDirector.ts',
      'src/utils/visionDirectorState.ts',
      'src/utils/poseEngine.ts',
    ];
    for (const rel of speakPaths) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(src, `${rel} must not contain 'Rotate phone to portrait'`).not.toContain(
        'Rotate phone to portrait'
      );
    }
  });
});
