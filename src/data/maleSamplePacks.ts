import type { QRShootManifest, ShotDirective } from '@/src/types/shoot';
import { REFERENCE_IMAGES } from '@/src/data/referenceImages';

function cloneShot(
  base: ShotDirective,
  override: Pick<ShotDirective, 'id' | 'title' | 'referenceImage' | 'poseBrief'>
): ShotDirective {
  return {
    ...base,
    id: override.id,
    title: override.title,
    referenceImage: override.referenceImage,
    poseBrief: override.poseBrief,
  };
}

/**
 * Builds balanced men's SFW pose packs by reusing proven `startingPosition`,
 * `skeleton`, `jointTargets`, `steps`, `expressionId`, `lighting`, and `camera`
 * templates from the base packs so every spoken cue stays verbatim in
 * `src/data/directorVoiceManifest.ts`.
 */
export function buildMaleSamplePacks(basePacks: QRShootManifest[]): QRShootManifest[] {
  const [editorial, headshots, modeling, lifestyle] = basePacks;
  if (!editorial || !headshots || !modeling || !lifestyle) {
    return [];
  }

  return [
    {
      schemaVersion: '1.0',
      id: 'mens-executive-headshots',
      shootTitle: "Men's Executive & LinkedIn",
      sourceLabel: 'Cadre Core Collection',
      photographerCredit: '3 Shots',
      packTag: 'Headshots',
      subjectStyle: 'men',
      coverImage: REFERENCE_IMAGES.maleExecFront,
      shots: [
        cloneShot(headshots.shots[0], {
          id: 'meh-1',
          title: 'Classic Executive Front',
          referenceImage: REFERENCE_IMAGES.maleExecFront,
          poseBrief:
            'Square your blazer shoulders to the camera, lengthen your neck, and hold a calm closed-lip smile.',
        }),
        cloneShot(headshots.shots[1], {
          id: 'meh-2',
          title: 'Approachable Three-Quarter',
          referenceImage: REFERENCE_IMAGES.maleExecThreeQuarter,
          poseBrief:
            'Angle your torso 25° off-center, bring your chin slightly forward, and share a warm natural smile.',
        }),
        cloneShot(headshots.shots[2], {
          id: 'meh-3',
          title: 'Confident Leadership Lean',
          referenceImage: REFERENCE_IMAGES.freeShootStudio,
          poseBrief:
            'Shift weight cleanly onto your back foot, keep shoulders open, and hold a steady direct gaze.',
        }),
      ],
    },
    {
      schemaVersion: '1.0',
      id: 'mens-modeling-comp-card',
      shootTitle: "Men's Modeling Comp Card",
      sourceLabel: 'Cadre Core Collection',
      photographerCredit: '3 Shots',
      packTag: 'Modeling',
      subjectStyle: 'men',
      coverImage: REFERENCE_IMAGES.maleModelFrontDigital,
      shots: [
        cloneShot(modeling.shots[0], {
          id: 'mmc-1',
          title: 'Clean Front Digital',
          referenceImage: REFERENCE_IMAGES.maleModelFrontDigital,
          poseBrief:
            'Stand upright squared to the lens, arms relaxed at your sides, with a clean neutral expression.',
        }),
        cloneShot(modeling.shots[1], {
          id: 'mmc-2',
          title: 'Three-Quarter Profile',
          referenceImage: REFERENCE_IMAGES.modelProfile34,
          poseBrief:
            'Angle your shoulders 35° to the side light, relax your jaw, and hold calm eye contact.',
        }),
        cloneShot(modeling.shots[2], {
          id: 'mmc-3',
          title: 'Editorial Stance',
          referenceImage: REFERENCE_IMAGES.maleEditorialWindow,
          poseBrief:
            'Ease your weight onto one hip beside the window light and keep your posture tall and unforced.',
        }),
      ],
    },
    {
      schemaVersion: '1.0',
      id: 'mens-window-editorial',
      shootTitle: "Men's Editorial Portraits",
      sourceLabel: 'Cadre Core Collection',
      photographerCredit: '2 Shots',
      packTag: 'Editorial',
      subjectStyle: 'men',
      coverImage: REFERENCE_IMAGES.maleEditorialWindow,
      shots: [
        cloneShot(editorial.shots[0], {
          id: 'mwe-1',
          title: 'Architectural Window Turn',
          referenceImage: REFERENCE_IMAGES.maleEditorialWindow,
          poseBrief:
            'Turn your torso toward the tall window light, keep shoulders relaxed, and look calmly to the lens.',
        }),
        cloneShot(editorial.shots[2], {
          id: 'mwe-2',
          title: 'Studio Overcoat Portrait',
          referenceImage: REFERENCE_IMAGES.freeShootStudio,
          poseBrief:
            'Stand tall with balanced weight, soften your shoulders down, and hold a quiet editorial gaze.',
        }),
      ],
    },
    {
      schemaVersion: '1.0',
      id: 'mens-lifestyle-dating',
      shootTitle: "Men's Natural Lifestyle",
      sourceLabel: 'Cadre Core Collection',
      photographerCredit: '2 Shots',
      packTag: 'Lifestyle',
      subjectStyle: 'men',
      coverImage: REFERENCE_IMAGES.maleLifestyleSeated,
      shots: [
        cloneShot(lifestyle.shots[0], {
          id: 'mnl-1',
          title: 'Casual Seated Smile',
          referenceImage: REFERENCE_IMAGES.maleLifestyleSeated,
          poseBrief:
            'Sit relaxed at an easy angle near the window, lean slightly forward, and offer a warm genuine smile.',
        }),
        cloneShot(lifestyle.shots[1], {
          id: 'mnl-2',
          title: 'Relaxed Window Portrait',
          referenceImage: REFERENCE_IMAGES.maleExecThreeQuarter,
          poseBrief:
            'Keep your chest angled slightly open and bring your eyes warmly into the lens with relaxed shoulders.',
        }),
      ],
    },
  ];
}
