export type PrintAspectRatioKey = '1:1' | '4:5' | '5:4' | '3:4' | '4:3' | '2:3' | '3:2';
export type AspectRatioKey = PrintAspectRatioKey | '9:16';
export type LensMode = '1x' | '2x';
export type PoseOrientation = 'standing' | 'seated' | 'prone_reclining';
export type PoseStepCategory =
  | 'mark_frame'
  | 'base_turn'
  | 'shoulders'
  | 'hands_arms'
  | 'head_gaze'
  | 'breath_expression';

export type PoseStepStatus =
  | 'pending'
  | 'active'
  | 'completed'
  | 'soft_accepted'
  | 'skipped';

export type HandAnchorTarget =
  | 'collarbone'
  | 'chin'
  | 'hip'
  | 'lap'
  | 'forearm'
  | 'waist'
  | 'relaxed_side';

export interface PoseStepCondition {
  kind:
    | 'in_frame_centered'
    | 'torso_orientation'
    | 'joint_target'
    | 'hand_anchor'
    | 'head_pose_gaze'
    | 'expression_lock';
  jointIds?: JointAngleTarget['id'][];
  expectedFacing?: 'front' | 'back' | 'three_quarter' | 'side';
  anchorTarget?: HandAnchorTarget;
  anchorSide?: 'left' | 'right' | 'either';
  maxYawDeg?: number;
  minYawDeg?: number;
  maxPitchDeg?: number;
}

export interface PoseStep {
  id: string;
  category: PoseStepCategory;
  label: string;
  prompts: [string, string, string];
  microAffirmation: string;
  condition: PoseStepCondition;
  optional?: boolean;
  allowMirror?: boolean;
}

export interface StepTelemetryRecord {
  shotId: string;
  stepId: string;
  stepCategory: PoseStepCategory;
  outcome: 'skipped' | 'completed' | 'soft_accepted' | 'clicker_accepted';
  tries: number;
  durationMs: number;
  softAcceptReason?: 'try3_timeout' | 'long_stillness' | 'clicker_override' | null;
  mirroredAccepted: boolean;
  abstainedJoints: string[];
  hadHardBlocker: boolean;
}

export interface HeadPoseEuler {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

export type DirectorStage =
  | 'stage1_opening'
  | 'stage2_steps'
  | 'stage2_locked'
  | 'detail_free';
export type GazeKind =
  | 'direct_camera'
  | 'off_camera_window'
  | 'over_shoulder_camera'
  | 'over_shoulder_away'
  | 'eyes_down_closed'
  | 'detail_crop'
  | 'face_hidden'
  | 'away';
export type FacelessMode = 'native_faceless' | 'auto_crop_faceless';
export type CaptureSource =
  | 'image-capture'
  | 'video-canvas'
  | 'simulator'
  | 'legacy-migration'
  | 'native-camerax'
  | 'native-avfoundation';
export type UploadStatus = 'pending' | 'uploading' | 'uploaded' | 'failed';
export type LightingHint = 'window' | 'lamp' | 'candle' | 'mixed';
export type CaptureOrientation = 'portrait' | 'landscape' | 'square';

export type ExpressionProfileId =
  | 'soft-editorial'
  | 'warm-smile'
  | 'confident-smize'
  | 'over-shoulder-allure'
  | 'serene-chin-tilt'
  | 'candid-laugh';

export interface BlendshapeRule {
  category: string;
  min?: number;
  max?: number;
  weight: number;
  cueLow: string;
  cueHigh: string;
  altCuesLow?: string[];
  altCuesHigh?: string[];
}

export interface ExpressionProfile {
  id: ExpressionProfileId;
  name: string;
  shortLabel: string;
  moodNote: string;
  breathingTip: string;
  rules: BlendshapeRule[];
}

export interface Point2D {
  x: number; // Normalized 0..1 within target portrait frame
  y: number; // Normalized 0..1 within target portrait frame
}

export interface PoseSkeletonTemplate {
  nose: Point2D;
  leftEye: Point2D;
  rightEye: Point2D;
  leftShoulder: Point2D;
  rightShoulder: Point2D;
  leftElbow: Point2D;
  rightElbow: Point2D;
  leftWrist: Point2D;
  rightWrist: Point2D;
  leftHip: Point2D;
  rightHip: Point2D;
}

export interface JointAngleTarget {
  id: 'leftElbow' | 'rightElbow' | 'shoulderTilt' | 'torsoLean' | 'headTilt';
  label: string;
  targetDeg: number;
  toleranceDeg: number;
  weight: number;
  cueTooLow: string;
  cueTooHigh: string;
  altCuesTooLow?: string[];
  altCuesTooHigh?: string[];
}

export interface LightingSetup {
  keyLightLabel: string;
  keyAngleDeg: number; // 0 = front camera, -45 = camera-left 45°, +90 = side right
  fillTip: string;
  shadowMood: string;
  kelvinTarget: number;
  hasReflector: boolean;
  reflectorAngleDeg?: number;
}

export interface CameraSetup {
  heightLabel: string;
  distanceMeters: number;
  tiltDeg: number; // Positive = tilt slightly upward, negative = slightly downward
  focalEquivalentMm: number;
  exposureBiasEv: string;
  aspectRatio: AspectRatioKey;
  framingMode: 'chest-up' | 'three-quarter' | 'seated';
}

export type StudioCapability = 'guided_shoot' | 'retouching';
export type StudioShootStatus = 'ready' | 'in_progress' | 'complete';
export type StudioSurfaceTint = 'obsidian' | 'warm-noir' | 'slate';

export interface StudioThemeTokens {
  accentColor?: string;
  logoUrl?: string;
  surfaceTint?: StudioSurfaceTint;
  tagline?: string;
}

export type SubjectStyle = 'all' | 'women' | 'men';

export type ShootPackTag =
  | 'Headshots'
  | 'Modeling'
  | 'Lifestyle'
  | 'Editorial'
  | 'Free-Shoot'
  | 'Custom';

export interface ShotDirective {
  id: string;
  title: string;
  category: string;
  referenceImage?: string;
  startingPosition?: string;
  poseBrief: string;
  expressionId: ExpressionProfileId;
  customExpressionNote?: string;
  skeleton: PoseSkeletonTemplate;
  jointTargets: JointAngleTarget[];
  steps?: PoseStep[];
  lighting: LightingSetup;
  camera: CameraSetup;
  faceless?: boolean;
  facelessMode?: FacelessMode;
  gaze?: GazeKind;
  allowLipsCrop?: boolean;
  requireSkeletonLock?: boolean;
  requireExpressionLock?: boolean;
  postureOrientation?: PoseOrientation;
  lookId?: string;
  poseGroupKey?: string;
  freeShoot?: boolean;
}

export interface QRShootManifest {
  schemaVersion: '1.0';
  id: string;
  shootTitle: string;
  sourceLabel: string;
  photographerCredit: string;
  packTag?: ShootPackTag;
  subjectStyle?: SubjectStyle;
  coverImage?: string;
  shots: ShotDirective[];
}

export interface JointEvaluation {
  id: JointAngleTarget['id'];
  label: string;
  score: number; // 0..100
  measuredDeg: number;
  targetDeg: number;
  aligned: boolean;
  visible?: boolean;
  cue: string | null;
}

export type ExposureStatus = 'balanced' | 'backlit' | 'low-light' | 'bright';

export interface VisionTelemetry {
  postureScore: number; // 0..100
  expressionScore: number; // 0..100
  overallScore: number; // 0..100
  isBodyVisible: boolean;
  isFaceVisible: boolean;
  isLocked: boolean;
  lockProgress: number; // 0..1 during hold before countdown
  exposureStatus: ExposureStatus;
  ambientLuminance: number; // 0..255
  activeCue: string;
  expressionCue: string;
  joints: JointEvaluation[];
  detectedLandmarks: Array<{ x: number; y: number; visibility?: number }> | null;
  framingIssue?: string | null;
  tiltIssue?: string | null;
  tiltAdvisory?: string | null;
  exposureAdvisory?: string | null;
  deviceTiltDeg?: number;
  isReadyForShot?: boolean;
  readyGestureProgress?: number;
  activeCueKey?: string | null;
  expressionGated?: boolean;
  skeletonGated?: boolean;
  inferenceFps?: number;
  inferenceResolution?: { width: number; height: number } | null;
  directorStage?: DirectorStage;
  currentStepIndex?: number;
  totalSteps?: number;
  currentStepId?: string | null;
  currentStepLabel?: string | null;
  currentStepTry?: 1 | 2 | 3;
  stepStatuses?: Array<{ id: string; label: string; status: PoseStepStatus }>;
  softAcceptedStepIds?: string[];
  mirroredPoseActive?: boolean;
  headPoseEuler?: HeadPoseEuler | null;
  expressionSuspended?: boolean;
  postureSuspended?: boolean;
  orientationMismatch?: boolean;
  turnedBackwards?: boolean;
}

export interface Bc2CaptureMeta {
  variationLabel?: string;
  lightingHint?: LightingHint;
  orientation?: CaptureOrientation;
}

export type CaptureStorageMode = 'device-only' | 'studio-only' | 'studio-with-local-copy';

export interface CapturedFrame {
  id: string;
  shootId?: string;
  manifestId?: string;
  pairedRemoteShootId?: string | null;
  shotId: string;
  shotTitle: string;
  shotIndex: number;
  poseGroupKey?: string;
  takeIndex?: number;
  idempotencyKey?: string;
  uploadStatus?: UploadStatus;
  uploadError?: string | null;
  remoteTakeId?: string | null;
  storageMode?: CaptureStorageMode;
  imagePurged?: boolean;
  sentAt?: number;
  lookId?: string;
  captureMeta?: Bc2CaptureMeta;
  burstGroupId?: string;
  burstIndex?: number;
  burstTotal?: number;
  dataUrl: string;
  thumbnailUrl?: string;
  aspectRatio: AspectRatioKey;
  width?: number;
  height?: number;
  megapixels?: number;
  byteSize?: number;
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  captureSource?: CaptureSource;
  lensMode?: LensMode;
  postureScore: number;
  expressionScore: number;
  expressionName: string;
  capturedAt: number;
  referenceImage?: string;
  sharpnessScore?: number;
  softFocusWarning?: boolean;
  freeShoot?: boolean;
}

export interface StoredFrameRecord extends Omit<CapturedFrame, 'dataUrl' | 'thumbnailUrl'> {
  shootId: string;
  poseGroupKey: string;
  takeIndex: number;
  idempotencyKey: string;
  uploadStatus: UploadStatus;
  width: number;
  height: number;
  megapixels: number;
  byteSize: number;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  captureSource: CaptureSource;
  blob: Blob;
  thumbnailBlob?: Blob;
}

export interface CameraPrefs {
  facingMode: 'user' | 'environment';
  mirrorPreview: boolean;
  voiceCoach: boolean;
  audioSonar: boolean;
  autoShutter: boolean;
  burstOnLock: boolean;
  skeletonOpacity: number; // 0.2 .. 1.0
  showReferencePip: boolean;
  lensMode?: LensMode;
  requireReadyGesture?: boolean;
  keepLocalCopyWhenPaired?: boolean;
  reviewEachShotImmediately?: boolean;
  fastBurst12Mp?: boolean;
  freeShootTimerSec?: 3 | 5 | 10;
}
