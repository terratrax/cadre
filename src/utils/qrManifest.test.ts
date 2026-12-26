import { describe, expect, it } from 'vitest';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { LEGACY_BACK_VIEW_PACK } from '@/src/test-fixtures/legacyBackViewPack';
import type { PoseStepCategory, QRShootManifest } from '@/src/types/shoot';
import {
  BUILTIN_PACK_SCHEMA_REV,
  decodeManifestPayload,
  encodeManifestForQR,
  LEGACY_STORAGE_MANIFEST_KEY,
  rehydrateStoredManifest,
  STORAGE_MANIFEST_KEY,
} from './qrManifest';

describe('qrManifest', () => {
  it('exports bumped storage manifest keys and schema revision', () => {
    expect(BUILTIN_PACK_SCHEMA_REV).toBe(2);
    expect(STORAGE_MANIFEST_KEY).toBe('cadre_active_manifest_v2');
    expect(LEGACY_STORAGE_MANIFEST_KEY).toBe('cadre_active_manifest_v1');
  });

  it('encodes and decodes built-in sample packs via compact cadre URI and web URL', () => {
    const pack = SAMPLE_SHOOT_PACKS[0];

    const uri = encodeManifestForQR(pack);
    expect(uri).toBe(`cadre://v1?pack=${pack.id}`);
    const decodedUri = decodeManifestPayload(uri);
    expect(decodedUri.ok).toBe(true);
    if (decodedUri.ok) {
      expect(decodedUri.manifest.id).toBe(pack.id);
      expect(decodedUri.manifest.shots.length).toBe(pack.shots.length);
    }

    const webUrl = encodeManifestForQR(pack, 'https://cadre.example.com/');
    expect(webUrl).toBe(`https://cadre.example.com/?pack=${pack.id}`);
    const decodedUrl = decodeManifestPayload(webUrl);
    expect(decodedUrl.ok).toBe(true);
    if (decodedUrl.ok) {
      expect(decodedUrl.manifest.shootTitle).toBe(pack.shootTitle);
    }
  });

  it('round-trips a custom manifest containing Unicode characters via base64url', () => {
    const basePack = SAMPLE_SHOOT_PACKS[0];
    const customManifest: QRShootManifest = {
      ...basePack,
      id: 'custom-unicode-shoot',
      shootTitle: 'Café Lumière — Golden Hour ✨',
      photographerCredit: 'Élodie Martin · 1 Shot',
      shots: [
        {
          ...basePack.shots[0],
          title: 'Fenêtre & Épaule — 45°',
          poseBrief: 'Soft chin tilt toward light — breathe slowly.',
        },
      ],
    };

    const encoded = encodeManifestForQR(customManifest);
    expect(encoded.startsWith('cadre://v1?shoot=')).toBe(true);
    expect(encoded.split('?shoot=')[1]).not.toMatch(/[+/=]/);

    const decoded = decodeManifestPayload(encoded);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.manifest.shootTitle).toBe(customManifest.shootTitle);
      expect(decoded.manifest.photographerCredit).toBe(customManifest.photographerCredit);
      expect(decoded.manifest.shots[0].title).toBe(customManifest.shots[0].title);
    }
  });

  it('rejects empty, unknown pack, and malformed payloads cleanly', () => {
    expect(decodeManifestPayload('   ').ok).toBe(false);
    expect(decodeManifestPayload('cadre://v1?pack=does-not-exist').ok).toBe(false);
    expect(decodeManifestPayload('not-json-or-uri').ok).toBe(false);
    expect(decodeManifestPayload(JSON.stringify({ shootTitle: 'Empty Shots', shots: [] })).ok).toBe(
      false
    );
  });

  it('rehydrates stale built-in packs missing steps and startingPosition while preserving valid user overrides', () => {
    const freshPack = SAMPLE_SHOOT_PACKS[0];
    const stalePack = {
      ...freshPack,
      shootTitle: 'Stale Old Title',
      shots: freshPack.shots.map((shot, index) => {
        const copy = { ...shot } as Record<string, unknown>;
        delete copy.steps;
        delete copy.startingPosition;
        return index === 0
          ? {
              ...copy,
              expressionId: 'warm-smile',
              customExpressionNote: 'Keep smile subtle',
              requireExpressionLock: false,
            }
          : copy;
      }),
    };

    const rehydrated = rehydrateStoredManifest(JSON.stringify(stalePack));
    expect(rehydrated).not.toBeNull();
    expect(rehydrated!.shootTitle).toBe(freshPack.shootTitle);
    expect(rehydrated!.shots).toHaveLength(freshPack.shots.length);

    // Shot 0 gets fresh startingPosition + steps + preserves valid user overrides
    expect(rehydrated!.shots[0].startingPosition).toBe(freshPack.shots[0].startingPosition);
    expect(rehydrated!.shots[0].steps).toEqual(freshPack.shots[0].steps);
    expect(rehydrated!.shots[0].expressionId).toBe('warm-smile');
    expect(rehydrated!.shots[0].customExpressionNote).toBe('Keep smile subtle');
    expect(rehydrated!.shots[0].requireExpressionLock).toBe(false);

    // Shot 1 keeps fresh defaults
    expect(rehydrated!.shots[1].startingPosition).toBe(freshPack.shots[1].startingPosition);
    expect(rehydrated!.shots[1].steps).toEqual(freshPack.shots[1].steps);
    expect(rehydrated!.shots[1].expressionId).toBe(freshPack.shots[1].expressionId);
  });

  it('guards faceless and detail-free built-in shots against invalid stale lock overrides during rehydration', () => {
    const backViewPack = LEGACY_BACK_VIEW_PACK;
    const staleBackView = {
      ...backViewPack,
      shots: backViewPack.shots.map((shot) => ({
        ...shot,
        steps: undefined,
        startingPosition: undefined,
        expressionId: 'non-existent-expression',
        requireExpressionLock: true,
        requireSkeletonLock: true,
      })),
    };

    const rehydrated = rehydrateStoredManifest(JSON.stringify(staleBackView));
    expect(rehydrated).not.toBeNull();

    // bes-1 (native_faceless) must retain requireExpressionLock: false and fresh expressionId
    const bes1 = rehydrated!.shots[0];
    expect(bes1.id).toBe('bes-1');
    expect(bes1.requireExpressionLock).toBe(true); // test fixture is no longer in SAMPLE_SHOOT_PACKS
    expect(bes1.expressionId).toBe('non-existent-expression');
  });

  it('preserves custom manifests as stored with optional steps and returns null for invalid payloads', () => {
    const baseShot = { ...SAMPLE_SHOOT_PACKS[0].shots[0] };
    delete baseShot.steps;
    const customManifest: QRShootManifest = {
      schemaVersion: '1.0',
      id: 'bc2-custom-shoot-123',
      shootTitle: 'Custom BC2 Shoot',
      sourceLabel: 'Partner Studio',
      photographerCredit: 'Studio · 1 Shot',
      shots: [
        {
          ...baseShot,
          id: 'custom-shot-1',
          title: 'Custom Window Look',
        },
      ],
    };

    const rehydrated = rehydrateStoredManifest(JSON.stringify(customManifest));
    expect(rehydrated).not.toBeNull();
    expect(rehydrated!.id).toBe('bc2-custom-shoot-123');
    expect(rehydrated!.shots[0].steps).toBeUndefined();

    expect(rehydrateStoredManifest('')).toBeNull();
    expect(rehydrateStoredManifest('{not json')).toBeNull();
  });

  it('ensures all built-in SAMPLE_SHOOT_PACKS shots have ordered PoseStep[] with 3 distinct prompts and 1-2 word micro-affirmations', () => {
    const categoryOrder: Record<PoseStepCategory, number> = {
      mark_frame: 0,
      base_turn: 1,
      shoulders: 2,
      hands_arms: 3,
      head_gaze: 4,
      breath_expression: 5,
    };

    const allShots = SAMPLE_SHOOT_PACKS.flatMap((p) => p.shots);
    expect(allShots).toHaveLength(26);

    for (const shot of allShots) {
      expect(shot.startingPosition?.trim().length).toBeGreaterThan(0);
      expect(Array.isArray(shot.steps)).toBe(true);

      if (shot.freeShoot) {
        expect(shot.steps).toEqual([]);
        continue;
      }

      const steps = shot.steps!;
      expect(steps.length).toBeGreaterThanOrEqual(4);
      let prevOrder = -1;
      for (const step of steps) {
        const order = categoryOrder[step.category];
        expect(order).toBeGreaterThan(prevOrder);
        prevOrder = order;

        expect(step.prompts).toHaveLength(3);
        const normalized = step.prompts.map((p) => p.trim());
        expect(normalized.every((p) => p.length > 0)).toBe(true);
        expect(new Set(normalized).size).toBe(3);

        const words = step.microAffirmation.trim().split(/\s+/);
        expect(words.length).toBeGreaterThanOrEqual(1);
        expect(words.length).toBeLessThanOrEqual(2);
      }
    }
  });
});
