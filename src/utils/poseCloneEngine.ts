import {
  FaceLandmarker,
  FilesetResolver,
  PoseLandmarker,
  type Category,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import { EXPRESSION_PROFILES } from '@/src/data/expressions';
import type {
  AspectRatioKey,
  ExpressionProfileId,
  GazeKind,
  JointAngleTarget,
  Point2D,
  PoseSkeletonTemplate,
  ShotDirective,
} from '@/src/types/shoot';
import {
  areFaceLandmarksOccluded,
  derivePoseStepsForShot,
  isTorsoTurnedBackwards,
} from '@/src/utils/poseEngine';

// All cues below exist verbatim in src/data/directorVoiceManifest.ts so cloned poses
// preserve 100% offline pre-recorded voice coaching without runtime TTS synthesis.
const CLONE_VERIFIED_CUES = {
  startingStanding: 'Stand about 1.9 meters back facing the camera in soft light.',
  startingTurned:
    'Stand about 1.6 meters back near the light, turned sideways with your shoulder toward the camera.',
  startingBack: 'Stand about 1.8 meters back with your back turned toward the camera.',
  leftElbowLow: 'Relax and straighten your left arm down at your side',
  leftElbowHigh: 'Bend your left elbow slightly',
  rightElbowLow: 'Ease your right elbow slightly outward',
  rightElbowHigh: 'Bend your right elbow slightly',
  shoulderLow: 'Bring your left shoulder gently down level',
  shoulderHigh: 'Bring your right shoulder gently down level',
  torsoLow: 'Balance your upper torso gently left',
  torsoHigh: 'Balance your upper torso gently right',
  headLow: 'Angle the top of your head subtly left',
  headHigh: 'Angle the top of your head subtly right',
} as const;

export interface ClonedPoseResult {
  shot: ShotDirective;
  confidence: number;
  detectedAngles: {
    leftElbowDeg: number;
    rightElbowDeg: number;
    shoulderTiltDeg: number;
    torsoLeanDeg: number;
    headTiltDeg: number;
  };
  expressionId: ExpressionProfileId;
  gaze: GazeKind;
  faceless: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0.03, Math.min(0.97, value));
}

function angleBetweenPoints(a: Point2D, b: Point2D, c: Point2D): number {
  const abx = a.x - b.x;
  const aby = a.y - b.y;
  const cbx = c.x - b.x;
  const cby = c.y - b.y;
  const magAB = Math.hypot(abx, aby);
  const magCB = Math.hypot(cbx, cby);
  if (magAB < 1e-4 || magCB < 1e-4) return 150;
  const cos = Math.max(-1, Math.min(1, (abx * cbx + aby * cby) / (magAB * magCB)));
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

function lineTiltDeg(a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) < 1e-4) return 0;
  return Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
}

function toPoint(lm: NormalizedLandmark | undefined, fallback: Point2D): Point2D {
  if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return fallback;
  return { x: clamp01(lm.x), y: clamp01(lm.y) };
}

/**
 * Extracts Cadre's 11-point `PoseSkeletonTemplate` from MediaPipe's 33 pose landmarks.
 * Returns `null` if shoulders or head are missing/unreliable.
 */
export function extractPoseTemplateFromLandmarks(
  landmarks: ReadonlyArray<NormalizedLandmark> | null | undefined
): PoseSkeletonTemplate | null {
  if (!landmarks || landmarks.length < 25) return null;

  const nose = landmarks[0];
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  if (!nose || !leftShoulder || !rightShoulder) return null;

  const coreVisible = [nose, leftShoulder, rightShoulder].every(
    (p) => (p.visibility ?? 1) >= 0.25 && Number.isFinite(p.x) && Number.isFinite(p.y)
  );
  if (!coreVisible) return null;

  return {
    nose: toPoint(nose, { x: 0.5, y: 0.24 }),
    leftEye: toPoint(landmarks[2], { x: 0.53, y: 0.22 }),
    rightEye: toPoint(landmarks[5], { x: 0.47, y: 0.22 }),
    leftShoulder: toPoint(leftShoulder, { x: 0.62, y: 0.37 }),
    rightShoulder: toPoint(rightShoulder, { x: 0.38, y: 0.37 }),
    leftElbow: toPoint(landmarks[13], { x: 0.67, y: 0.54 }),
    rightElbow: toPoint(landmarks[14], { x: 0.33, y: 0.54 }),
    leftWrist: toPoint(landmarks[15], { x: 0.65, y: 0.7 }),
    rightWrist: toPoint(landmarks[16], { x: 0.35, y: 0.7 }),
    leftHip: toPoint(landmarks[23], { x: 0.58, y: 0.7 }),
    rightHip: toPoint(landmarks[24], { x: 0.42, y: 0.7 }),
  };
}

export function computeAnglesFromSkeleton(skeleton: PoseSkeletonTemplate): ClonedPoseResult['detectedAngles'] {
  const leftElbowDeg = angleBetweenPoints(skeleton.leftShoulder, skeleton.leftElbow, skeleton.leftWrist);
  const rightElbowDeg = angleBetweenPoints(skeleton.rightShoulder, skeleton.rightElbow, skeleton.rightWrist);

  // Raw shoulder tilt normalized to [-45, 45]
  const rawShoulder = lineTiltDeg(skeleton.rightShoulder, skeleton.leftShoulder);
  const shoulderTiltDeg = Math.max(-35, Math.min(35, rawShoulder > 90 ? rawShoulder - 180 : rawShoulder < -90 ? rawShoulder + 180 : rawShoulder));

  const midHipX = (skeleton.leftHip.x + skeleton.rightHip.x) / 2;
  const midHipY = (skeleton.leftHip.y + skeleton.rightHip.y) / 2;
  const midShoulderX = (skeleton.leftShoulder.x + skeleton.rightShoulder.x) / 2;
  const midShoulderY = (skeleton.leftShoulder.y + skeleton.rightShoulder.y) / 2;
  const torsoLeanDeg = Math.max(
    -35,
    Math.min(35, Math.round((Math.atan2(midShoulderX - midHipX, midHipY - midShoulderY) * 180) / Math.PI))
  );

  const rawHead = lineTiltDeg(skeleton.rightEye, skeleton.leftEye);
  const headTiltDeg = Math.max(-30, Math.min(30, rawHead > 90 ? rawHead - 180 : rawHead < -90 ? rawHead + 180 : rawHead));

  return {
    leftElbowDeg,
    rightElbowDeg,
    shoulderTiltDeg,
    torsoLeanDeg,
    headTiltDeg,
  };
}

export function deriveJointTargetsFromSkeleton(
  skeleton: PoseSkeletonTemplate
): { targets: JointAngleTarget[]; angles: ClonedPoseResult['detectedAngles'] } {
  const angles = computeAnglesFromSkeleton(skeleton);

  const targets: JointAngleTarget[] = [
    {
      id: 'shoulderTilt',
      label: 'Shoulders',
      targetDeg: angles.shoulderTiltDeg,
      toleranceDeg: 14,
      weight: 0.25,
      cueTooLow: CLONE_VERIFIED_CUES.shoulderLow,
      cueTooHigh: CLONE_VERIFIED_CUES.shoulderHigh,
    },
    {
      id: 'headTilt',
      label: 'Head Tilt',
      targetDeg: angles.headTiltDeg,
      toleranceDeg: 14,
      weight: 0.2,
      cueTooLow: CLONE_VERIFIED_CUES.headLow,
      cueTooHigh: CLONE_VERIFIED_CUES.headHigh,
    },
    {
      id: 'leftElbow',
      label: 'Left Arm',
      targetDeg: angles.leftElbowDeg,
      toleranceDeg: 32,
      weight: 0.2,
      cueTooLow: CLONE_VERIFIED_CUES.leftElbowLow,
      cueTooHigh: CLONE_VERIFIED_CUES.leftElbowHigh,
    },
    {
      id: 'rightElbow',
      label: 'Right Arm',
      targetDeg: angles.rightElbowDeg,
      toleranceDeg: 32,
      weight: 0.2,
      cueTooLow: CLONE_VERIFIED_CUES.rightElbowLow,
      cueTooHigh: CLONE_VERIFIED_CUES.rightElbowHigh,
    },
    {
      id: 'torsoLean',
      label: 'Torso Lean',
      targetDeg: angles.torsoLeanDeg,
      toleranceDeg: 16,
      weight: 0.15,
      cueTooLow: CLONE_VERIFIED_CUES.torsoLow,
      cueTooHigh: CLONE_VERIFIED_CUES.torsoHigh,
    },
  ];

  return { targets, angles };
}

/**
 * Deterministic nearest-profile match against Cadre's 6 curated expression profiles.
 */
export function classifyExpressionFromBlendshapes(
  categories: ReadonlyArray<Category> | null | undefined
): ExpressionProfileId {
  if (!categories || categories.length === 0) {
    return 'soft-editorial';
  }
  const map = new Map<string, number>();
  for (const cat of categories) {
    map.set(cat.categoryName, cat.score);
  }

  let bestId: ExpressionProfileId = 'soft-editorial';
  let bestScore = -Infinity;

  for (const [id, profile] of Object.entries(EXPRESSION_PROFILES) as Array<
    [ExpressionProfileId, (typeof EXPRESSION_PROFILES)[ExpressionProfileId]]
  >) {
    let weighted = 0;
    let totalW = 0;
    for (const rule of profile.rules) {
      const val = map.get(rule.category) ?? 0;
      let match = 1;
      if (typeof rule.min === 'number' && val < rule.min) {
        match = Math.max(0, 1 - (rule.min - val) * 2.4);
      } else if (typeof rule.max === 'number' && val > rule.max) {
        match = Math.max(0, 1 - (val - rule.max) * 2.4);
      }
      weighted += match * rule.weight;
      totalW += rule.weight;
    }
    const norm = totalW > 0 ? weighted / totalW : 0;
    if (norm > bestScore) {
      bestScore = norm;
      bestId = id;
    }
  }

  return bestId;
}

export function classifyFacingAndGaze(
  landmarks: ReadonlyArray<NormalizedLandmark>,
  hasFace: boolean
): { gaze: GazeKind; faceless: boolean } {
  const mutable = [...landmarks];
  const probeShot: ShotDirective = {
    id: 'probe',
    title: 'Probe',
    category: 'Custom',
    poseBrief: '',
    expressionId: 'soft-editorial',
    skeleton: extractPoseTemplateFromLandmarks(mutable) ?? {
      nose: { x: 0.5, y: 0.24 },
      leftEye: { x: 0.53, y: 0.22 },
      rightEye: { x: 0.47, y: 0.22 },
      leftShoulder: { x: 0.62, y: 0.37 },
      rightShoulder: { x: 0.38, y: 0.37 },
      leftElbow: { x: 0.67, y: 0.54 },
      rightElbow: { x: 0.33, y: 0.54 },
      leftWrist: { x: 0.65, y: 0.7 },
      rightWrist: { x: 0.35, y: 0.7 },
      leftHip: { x: 0.58, y: 0.7 },
      rightHip: { x: 0.42, y: 0.7 },
    },
    jointTargets: [],
    lighting: {
      keyLightLabel: 'Natural Light',
      keyAngleDeg: -30,
      fillTip: '',
      shadowMood: '',
      kelvinTarget: 5200,
      hasReflector: false,
    },
    camera: {
      heightLabel: 'Eye level',
      distanceMeters: 1.9,
      tiltDeg: 0,
      focalEquivalentMm: 50,
      exposureBiasEv: '0.0 EV',
      aspectRatio: '3:4',
      framingMode: 'three-quarter',
    },
  };

  if (isTorsoTurnedBackwards(mutable, probeShot)) {
    return hasFace
      ? { gaze: 'over_shoulder_camera', faceless: false }
      : { gaze: 'face_hidden', faceless: true };
  }
  if (!hasFace && areFaceLandmarksOccluded(mutable)) {
    return { gaze: 'face_hidden', faceless: true };
  }
  return { gaze: 'direct_camera', faceless: false };
}

export function buildClonedShotDirective(params: {
  id?: string;
  title: string;
  referenceImageDataUrl: string;
  landmarks: ReadonlyArray<NormalizedLandmark>;
  faceBlendshapes?: ReadonlyArray<Category> | null;
  aspectRatio?: AspectRatioKey;
}): ClonedPoseResult | null {
  const skeleton = extractPoseTemplateFromLandmarks(params.landmarks);
  if (!skeleton) return null;

  const { targets, angles } = deriveJointTargetsFromSkeleton(skeleton);
  const expressionId = classifyExpressionFromBlendshapes(params.faceBlendshapes);
  const hasFace = Boolean(params.faceBlendshapes && params.faceBlendshapes.length > 0);
  const { gaze, faceless } = classifyFacingAndGaze(params.landmarks, hasFace);

  const visibleCount = [0, 11, 12, 13, 14, 15, 16, 23, 24].filter(
    (idx) => (params.landmarks[idx]?.visibility ?? 0.8) >= 0.45
  ).length;
  const confidence = Math.round((visibleCount / 9) * 100);

  const startingPosition = faceless
    ? CLONE_VERIFIED_CUES.startingBack
    : gaze === 'over_shoulder_camera'
      ? CLONE_VERIFIED_CUES.startingTurned
      : CLONE_VERIFIED_CUES.startingStanding;

  const baseShot: ShotDirective = {
    id: params.id || `custom-pose-${Date.now().toString(36)}`,
    title: params.title.trim() || 'Reference Pose',
    category: 'Custom Reference',
    referenceImage: params.referenceImageDataUrl,
    startingPosition,
    poseBrief: 'Match the extracted ghost silhouette and relax into the reference posture.',
    expressionId,
    skeleton,
    jointTargets: targets,
    faceless,
    gaze,
    requireSkeletonLock: true,
    requireExpressionLock: !faceless,
    postureOrientation: 'standing',
    lighting: {
      keyLightLabel: 'Soft Window Light',
      keyAngleDeg: -35,
      fillTip: 'Keep your face softly lit with minimal harsh overhead shadows.',
      shadowMood: 'Balanced editorial light',
      kelvinTarget: 5200,
      hasReflector: false,
    },
    camera: {
      heightLabel: 'Chest to eye level',
      distanceMeters: 1.9,
      tiltDeg: 0,
      focalEquivalentMm: 50,
      exposureBiasEv: '0.0 EV',
      aspectRatio: params.aspectRatio ?? '3:4',
      framingMode: 'three-quarter',
    },
  };

  const shot: ShotDirective = {
    ...baseShot,
    steps: derivePoseStepsForShot(baseShot),
  };

  return {
    shot,
    confidence,
    detectedAngles: angles,
    expressionId,
    gaze,
    faceless,
  };
}

let cachedImagePoseLandmarker: PoseLandmarker | null = null;
let cachedImageFaceLandmarker: FaceLandmarker | null = null;

async function ensureImageLandmarkers(): Promise<{
  pose: PoseLandmarker;
  face: FaceLandmarker | null;
}> {
  if (cachedImagePoseLandmarker) {
    return { pose: cachedImagePoseLandmarker, face: cachedImageFaceLandmarker };
  }
  const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
  cachedImagePoseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: '/mediapipe/models/pose_landmarker_lite.task',
      delegate: 'CPU',
    },
    runningMode: 'IMAGE',
    numPoses: 1,
    minPoseDetectionConfidence: 0.45,
    minPosePresenceConfidence: 0.45,
  });
  try {
    cachedImageFaceLandmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: '/mediapipe/models/face_landmarker.task',
        delegate: 'CPU',
      },
      runningMode: 'IMAGE',
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
  } catch {
    cachedImageFaceLandmarker = null;
  }
  return { pose: cachedImagePoseLandmarker, face: cachedImageFaceLandmarker };
}

/**
 * Analyzes a user-selected reference photo strictly on-device (zero cloud uploads)
 * and synthesizes a guided `ShotDirective` with ghost skeleton + voice coaching.
 */
export async function analyzeReferenceImageOnDevice(
  fileOrBlob: Blob,
  opts?: { title?: string }
): Promise<ClonedPoseResult> {
  const objectUrl = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image file.'));
      el.src = objectUrl;
    });

    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const drawW = Math.max(1, Math.round((img.naturalWidth || 640) * scale));
    const drawH = Math.max(1, Math.round((img.naturalHeight || 853) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = drawW;
    canvas.height = drawH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas unavailable for on-device pose analysis.');
    }
    ctx.drawImage(img, 0, 0, drawW, drawH);

    const { pose, face } = await ensureImageLandmarkers();
    const poseRes = pose.detect(canvas);
    const landmarks = poseRes.landmarks?.[0];
    if (!landmarks || landmarks.length === 0) {
      throw new Error('No clear person detected in this photo. Try a well-lit waist-up or full-body portrait.');
    }

    let blendshapes: Category[] | null = null;
    if (face) {
      try {
        const faceRes = face.detect(canvas);
        blendshapes = faceRes.faceBlendshapes?.[0]?.categories ?? null;
      } catch {
        blendshapes = null;
      }
    }

    // Compact local thumbnail for Lookbook preview and viewfinder PiP
    const thumbScale = Math.min(1, 640 / Math.max(drawW, drawH));
    const thumbW = Math.max(1, Math.round(drawW * thumbScale));
    const thumbH = Math.max(1, Math.round(drawH * thumbScale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = thumbW;
    thumbCanvas.height = thumbH;
    const thumbCtx = thumbCanvas.getContext('2d');
    thumbCtx?.drawImage(canvas, 0, 0, thumbW, thumbH);
    const referenceImageDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.8);

    const result = buildClonedShotDirective({
      title: opts?.title || 'Reference Pose',
      referenceImageDataUrl,
      landmarks,
      faceBlendshapes: blendshapes,
      aspectRatio: drawW > drawH ? '4:3' : '3:4',
    });

    if (!result) {
      throw new Error('Shoulders or head were not clearly visible. Choose a clearer reference portrait.');
    }

    return result;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
