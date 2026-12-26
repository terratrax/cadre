import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import type {
  FacelessMode,
  GazeKind,
  QRShootManifest,
  ShotDirective,
} from '@/src/types/shoot';
import { sanitizeBc2LookId, sanitizePoseGroupKey } from '@/src/utils/frameStore';
import {
  DERIVED_STEP_STATIC_CUES,
  derivePoseStepsForShot,
  normalizePrintAspectRatio,
} from '@/src/utils/poseEngine';

const BC2_STARTING_POSITIONS = [
  'Stand about 1.8 meters back with your back turned toward the camera.',
  'Stand about 1.6 meters back near the light, turned sideways with your shoulder toward the camera.',
  'Stand about 1.9 meters back facing the camera in soft light.',
] as const;

const BC2_FALLBACK_POSE_BRIEF =
  'Follow the ghost frame gently with comfortable natural posture.';

const BC2_DEFAULT_JOINT_CUES = [
  'Level shoulders slightly',
  'Straighten head slightly',
] as const;

export const BC2_STATIC_CUES: readonly string[] = Array.from(
  new Set([
    ...BC2_STARTING_POSITIONS,
    BC2_FALLBACK_POSE_BRIEF,
    ...BC2_DEFAULT_JOINT_CUES,
    ...DERIVED_STEP_STATIC_CUES,
  ])
);

export interface Bc2ManifestFramingGuide {
  asShotCue?: string;
  cameraCue?: string;
  heroFinish?: string;
  studioTouchMood?: string | null;
  heroTargetRef?: string | null;
  detailCropCandidate?: boolean;
}

export interface Bc2ManifestRetouchDirectives {
  enforceFacelessCrop?: boolean;
  allowLipsCrop?: boolean;
  generateDetailCrop?: boolean;
}

export interface Bc2ShootManifestScene {
  sceneId: string;
  sceneIndex?: number;
  name?: string;
  space?: string | null;
  lightFamily?: string | null;
  wardrobe?: string | null;
  estimatedMinutes?: number;
  lookIds?: string[];
}

export interface Bc2ShootManifestShot {
  shotIndex: number;
  lookId: string;
  title: string;
  sceneId: string;
  aspect?: string | null;
  framingGuide?: Bc2ManifestFramingGuide;
  gaze?: string;
  facelessMode?: string;
  faceless?: boolean;
  allowLipsCrop?: boolean;
  wantDetailCrop?: boolean;
  sourceCropId?: string | null;
  facelessCoaching?: string | null;
  retouchDirectives?: Bc2ManifestRetouchDirectives;
}

export interface Bc2ShootManifestV1 {
  schemaVersion: number;
  shootId: string;
  generatedAt?: string;
  globalFacePreference?: 'show' | 'mix' | 'hidden';
  estimatedMinutes?: number;
  scenes?: Bc2ShootManifestScene[];
  shots: Bc2ShootManifestShot[];
}

const VALID_GAZES: ReadonlySet<GazeKind> = new Set([
  'direct_camera',
  'off_camera_window',
  'over_shoulder_camera',
  'over_shoulder_away',
  'eyes_down_closed',
  'detail_crop',
  'face_hidden',
  'away',
]);

function normalizeGaze(raw?: string): GazeKind {
  if (raw && VALID_GAZES.has(raw as GazeKind)) {
    return raw as GazeKind;
  }
  return 'direct_camera';
}

function normalizeFacelessMode(raw?: string): FacelessMode | undefined {
  if (raw === 'native_faceless' || raw === 'auto_crop_faceless') {
    return raw;
  }
  return undefined;
}

function sanitizeReferenceImage(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/')) {
    return trimmed;
  }
  return undefined;
}

function mapLightFamilyToLabel(lightFamily?: string | null): { label: string; kelvin: number; keyAngleDeg: number } {
  const lower = (lightFamily ?? '').toLowerCase();
  if (lower.includes('window')) {
    return { label: 'Window Daylight · 45°', kelvin: 5400, keyAngleDeg: -45 };
  }
  if (lower.includes('candle')) {
    return { label: 'Candlelight Ambient', kelvin: 2200, keyAngleDeg: 30 };
  }
  if (lower.includes('lamp') || lower.includes('warm') || lower.includes('tungsten')) {
    return { label: 'Warm Studio Lamp', kelvin: 3200, keyAngleDeg: 45 };
  }
  return { label: 'Natural Room Light', kelvin: 4800, keyAngleDeg: -30 };
}

/**
 * Maps BC2 `ShootManifestV1` JSON returned by `GET /api/v1/shoots/:id/manifest`
 * into a Cadre `QRShootManifest` preserving pose groups, look slugs, faceless/gaze
 * directives, normalized print aspect ratios, and lighting metadata.
 *
 * Returns `null` when the remote manifest has zero planned shots (the caller should
 * remain paired and retain the local deck for upload).
 */
export function adaptBc2ManifestToCadre(
  bc2Manifest: Bc2ShootManifestV1,
  opts?: { shootTitle?: string }
): QRShootManifest | null {
  if (!bc2Manifest || !Array.isArray(bc2Manifest.shots) || bc2Manifest.shots.length === 0) {
    return null;
  }

  const baseTemplate = SAMPLE_SHOOT_PACKS[0].shots[0];
  const sceneMap = new Map<string, Bc2ShootManifestScene>();
  for (const scene of bc2Manifest.scenes ?? []) {
    if (scene?.sceneId) {
      sceneMap.set(scene.sceneId, scene);
    }
  }

  const shots: ShotDirective[] = bc2Manifest.shots.map((shot, idx) => {
    const scene = sceneMap.get(shot.sceneId);
    const gaze = normalizeGaze(shot.gaze);
    const facelessMode = normalizeFacelessMode(shot.facelessMode);
    const faceless = Boolean(shot.faceless || shot.retouchDirectives?.enforceFacelessCrop);
    const lookId = sanitizeBc2LookId(shot.lookId);
    const poseGroupKey = sanitizePoseGroupKey(shot.lookId || `shot-${idx + 1}`, idx);
    const light = mapLightFamilyToLabel(scene?.lightFamily);
    const asShotCue = shot.framingGuide?.asShotCue?.trim();
    const facelessCoaching = shot.facelessCoaching?.trim();
    const startingPosition =
      gaze === 'face_hidden' || gaze === 'away' || gaze === 'over_shoulder_away'
        ? BC2_STARTING_POSITIONS[0]
        : gaze === 'over_shoulder_camera'
          ? BC2_STARTING_POSITIONS[1]
          : BC2_STARTING_POSITIONS[2];
    const poseBrief =
      [asShotCue, facelessCoaching].filter(Boolean).join(' ') || BC2_FALLBACK_POSE_BRIEF;

    const adaptedShot: ShotDirective = {
      id: shot.lookId || `bc2-shot-${idx + 1}`,
      lookId,
      poseGroupKey,
      title: shot.title?.trim() || `Planned Pose ${idx + 1}`,
      category: scene?.name?.trim() || 'Connected Studio',
      referenceImage: sanitizeReferenceImage(shot.framingGuide?.heroTargetRef),
      startingPosition,
      poseBrief,
      expressionId:
        gaze === 'over_shoulder_camera' ? 'over-shoulder-allure' : 'soft-editorial',
      faceless,
      ...(facelessMode ? { facelessMode } : {}),
      gaze,
      allowLipsCrop: Boolean(shot.allowLipsCrop ?? shot.retouchDirectives?.allowLipsCrop),
      requireSkeletonLock: true,
      requireExpressionLock: !faceless && facelessMode !== 'native_faceless',
      skeleton: { ...baseTemplate.skeleton },
      jointTargets: [
        {
          id: 'shoulderTilt',
          label: 'Shoulders',
          targetDeg: 0,
          toleranceDeg: 30,
          weight: 0.5,
          cueTooLow: BC2_DEFAULT_JOINT_CUES[0],
          cueTooHigh: BC2_DEFAULT_JOINT_CUES[0],
        },
        {
          id: 'headTilt',
          label: 'Head Line',
          targetDeg: 0,
          toleranceDeg: 30,
          weight: 0.5,
          cueTooLow: BC2_DEFAULT_JOINT_CUES[1],
          cueTooHigh: BC2_DEFAULT_JOINT_CUES[1],
        },
      ],
      lighting: {
        keyLightLabel: light.label,
        keyAngleDeg: light.keyAngleDeg,
        fillTip: 'Keep shadows soft across your face and torso.',
        shadowMood: scene?.lightFamily || 'Natural Ambient',
        kelvinTarget: light.kelvin,
        hasReflector: false,
      },
      camera: {
        heightLabel: shot.framingGuide?.cameraCue?.trim() || 'Chest height (1.35m)',
        distanceMeters: 1.9,
        tiltDeg: 0,
        focalEquivalentMm: 50,
        exposureBiasEv: '0.0 EV',
        aspectRatio: normalizePrintAspectRatio(shot.aspect),
        framingMode: 'three-quarter',
      },
    };

    return {
      ...adaptedShot,
      steps: derivePoseStepsForShot(adaptedShot),
    };
  });

  return {
    schemaVersion: '1.0',
    id: bc2Manifest.shootId,
    shootTitle: opts?.shootTitle?.trim() || 'Studio Shoot',
    sourceLabel: 'Connected Studio',
    photographerCredit: `${shots.length} Planned ${shots.length === 1 ? 'Shot' : 'Shots'}`,
    shots,
  };
}
