export const CV_FRAME_WIDTH = 640;
export const CV_FRAME_HEIGHT = 480;
export const CV_FRAME_INTERVAL_MS = 1000;
export const STRUCTURAL_FRAME_INTERVAL_MS = 200;
const JPEG_QUALITY = 0.8;

export type RecalibrationResult = {
  recalibrated: boolean;
  detected_text: string | null;
  confidence: number;
  matched_node_id: string | null;
  marker_position: {
    x: number;
    y: number;
    z: number;
    floor: number;
  } | null;
  candidate_count: number;
  ocr_candidates?: Array<{
    text: string;
    confidence: number;
  }>;
  failure_reason?: string | null;
  cv_horizon_roll_deg?: number | null;
  cv_horizon_confidence?: number;
};

export type PositionEstimate = {
  x: number;
  y: number;
  z: number;
  confidence: number;
  source: string;
};

export type CvScanResponse = {
  status: string;
  source: string;
  receivedAt: string;
  frameId?: string;
  sequenceNumber?: number;
  recalibration: RecalibrationResult;
  markerPosition?: {
    x: number;
    y: number;
    z: number;
    floor: number;
  } | null;
  positionEstimate?: PositionEstimate | null;
  correctionDecision?: {
    mode: 'hard_snap' | 'soft_blend' | 'reject';
    applied: boolean;
    reason: string;
    candidateDistanceM: number;
  };
};

export type NormalizedLine = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type NormalizedPoint = {
  x: number;
  y: number;
};

export type WallOutline = {
  top_left: NormalizedPoint;
  top_right: NormalizedPoint;
  bottom_right: NormalizedPoint;
  bottom_left: NormalizedPoint;
};

export type FloorBoundaryDetection = {
  line: NormalizedLine;
  angle_deg: number;
  confidence: number;
};

export type WallOutlineDetection = {
  outline: WallOutline;
  confidence: number;
  floor_boundary_index: number;
};

export type WorldPosition = {
  x: number;
  y: number;
  z: number;
};

export type CameraPoseEstimate = {
  position: WorldPosition;
  delta: WorldPosition & {
    horizontal_m: number;
    distance_m: number;
  };
  confidence: number;
  reprojection_error_px: number;
  distance_to_wall_m: number;
  method: string;
  diagnostic_only: boolean;
};

export type StructuralLinesResult = {
  detected: boolean;
  floor_boundaries?: FloorBoundaryDetection[];
  floor_boundary: NormalizedLine | null;
  boundary_angle_deg: number | null;
  boundary_confidence: number;
  camera_roll_deg: number | null;
  roll_confidence: number;
  wall_outline: WallOutline | null;
  wall_confidence: number;
  wall_outlines?: WallOutlineDetection[];
  wall_candidate_count: number;
  wall_detection_skipped?: boolean;
  wall_detection_reason?: string | null;
  device_pitch_deg?: number | null;
  selected_wall_id: string | null;
  pose_estimate: CameraPoseEstimate | null;
  pose_failure_reason: string | null;
  candidate_count: number;
  vertical_candidate_count: number;
  image_width: number;
  image_height: number;
  processing_time_ms: number;
};

export type StructuralLinesResponse = {
  status: string;
  source: string;
  receivedAt: string;
  frameId: string;
  sequenceNumber: number;
  structuralLines: StructuralLinesResult;
};

export type StructuralFrameMetadata = {
  deviceRollDeg?: number;
  devicePitchDeg?: number;
  estimatedPosition?: WorldPosition;
  wallReference?: {
    id: string;
    corners: [WorldPosition, WorldPosition, WorldPosition, WorldPosition];
  };
  referenceConfidence?: number;
  horizontalFovDeg?: number;
  intrinsicsConfidence?: number;
};

export type CvScanMetadata = {
  frameId?: string;
  sequenceNumber?: number;
  poseConfidence?: number;
  velocityHintMps?: number;
  devicePitchDeg?: number;
  deviceRollDeg?: number;
  estimatedPosition?: {
    x: number;
    y: number;
    z?: number;
    floor: number;
  };
  deviceHeading?: number;
};

function renderJpegFrame(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvas: HTMLCanvasElement,
): string {
  canvas.width = CV_FRAME_WIDTH;
  canvas.height = CV_FRAME_HEIGHT;

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas 2D context is unavailable');
  }

  const targetAspect = CV_FRAME_WIDTH / CV_FRAME_HEIGHT;
  const sourceAspect = sourceWidth / sourceHeight;
  let sourceX = 0;
  let sourceY = 0;
  let cropWidth = sourceWidth;
  let cropHeight = sourceHeight;

  if (sourceAspect > targetAspect) {
    cropWidth = sourceHeight * targetAspect;
    sourceX = (sourceWidth - cropWidth) / 2;
  } else if (sourceAspect < targetAspect) {
    cropHeight = sourceWidth / targetAspect;
    sourceY = (sourceHeight - cropHeight) / 2;
  }

  context.drawImage(
    source,
    sourceX,
    sourceY,
    cropWidth,
    cropHeight,
    0,
    0,
    CV_FRAME_WIDTH,
    CV_FRAME_HEIGHT,
  );

  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

export function captureJpegFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): string | null {
  if (
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0
  ) {
    return null;
  }

  return renderJpegFrame(video, video.videoWidth, video.videoHeight, canvas);
}

export function captureLocalizationFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  const { videoWidth: width, videoHeight: height } = video;
  if (video.readyState < 2 || width === 0 || height === 0) return null;
  const longEdge = Math.max(CV_FRAME_WIDTH, CV_FRAME_HEIGHT);
  const scale = Math.min(1, longEdge / Math.max(width, height), Math.sqrt(CV_FRAME_WIDTH * CV_FRAME_HEIGHT / (width * height)));
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable');
  context.drawImage(video, 0, 0, width, height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

export function captureImageJpeg(
  image: HTMLImageElement,
  canvas: HTMLCanvasElement,
): string {
  if (image.naturalWidth === 0 || image.naturalHeight === 0) {
    throw new Error('Selected image has no pixel data');
  }

  return renderJpegFrame(
    image,
    image.naturalWidth,
    image.naturalHeight,
    canvas,
  );
}

export async function sendCvFrame(
  imagePayload: string,
  sessionId: string,
  metadataOrSignal?: CvScanMetadata | AbortSignal,
  signalArg?: AbortSignal,
): Promise<CvScanResponse> {
  // Keep compatibility with existing call sites that pass AbortSignal as third argument.
  const metadata =
    metadataOrSignal instanceof AbortSignal || metadataOrSignal === undefined
      ? undefined
      : metadataOrSignal;
  const signal =
    metadataOrSignal instanceof AbortSignal ? metadataOrSignal : signalArg;

  const response = await fetch('/api/v1/cv/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      timestamp: Date.now(),
      estimated_position: metadata?.estimatedPosition ?? { x: 0, y: 0, z: 0, floor: 1 },
      image_payload: imagePayload,
      device_heading: metadata?.deviceHeading,
      pose_confidence: metadata?.poseConfidence,
      velocity_hint_mps: metadata?.velocityHintMps,
      device_pitch_deg: metadata?.devicePitchDeg,
      device_roll_deg: metadata?.deviceRollDeg,
      frame_id: metadata?.frameId,
      sequence_number: metadata?.sequenceNumber,
    }),
    signal,
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(
      `Gateway returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`,
    );
  }

  return (await response.json()) as CvScanResponse;
}

export function cameraIntrinsicsFromHorizontalFov(
  horizontalFovDeg: number,
): {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  distortion: [number, number, number, number, number];
} {
  if (
    !Number.isFinite(horizontalFovDeg)
    || horizontalFovDeg < 30
    || horizontalFovDeg > 120
  ) {
    throw new Error('Horizontal camera FOV must be between 30 and 120 degrees');
  }
  const fx = CV_FRAME_WIDTH / (
    2 * Math.tan((horizontalFovDeg * Math.PI) / 360)
  );
  return {
    fx,
    fy: fx,
    cx: CV_FRAME_WIDTH / 2,
    cy: CV_FRAME_HEIGHT / 2,
    distortion: [0, 0, 0, 0, 0],
  };
}

export function cameraPitchFromDeviceOrientation(
  betaDeg: number,
  screenAngleDeg = 0,
): number | undefined {
  if (!Number.isFinite(betaDeg) || !Number.isFinite(screenAngleDeg)) {
    return undefined;
  }
  const screenRotation = ((screenAngleDeg % 360) + 360) % 360;
  if (screenRotation === 90 || screenRotation === 270) {
    return undefined;
  }
  const uprightBeta = screenRotation === 180 ? -betaDeg : betaDeg;
  return Math.max(-90, Math.min(90, 90 - uprightBeta));
}

export async function sendStructuralLineFrame(
  imagePayload: string,
  sessionId: string,
  sequenceNumber: number,
  metadata: StructuralFrameMetadata = {},
  signal?: AbortSignal,
): Promise<StructuralLinesResponse> {
  const frameId = `structural-${sequenceNumber}`;
  const cameraIntrinsics = cameraIntrinsicsFromHorizontalFov(
    metadata.horizontalFovDeg ?? 60,
  );
  const response = await fetch('/api/v1/cv/structural-lines', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      timestamp: Date.now(),
      image_payload: imagePayload,
      device_roll_deg: metadata.deviceRollDeg,
      device_pitch_deg: metadata.devicePitchDeg,
      estimated_position: metadata.estimatedPosition,
      camera_intrinsics: cameraIntrinsics,
      wall_reference: metadata.wallReference,
      reference_confidence: metadata.referenceConfidence ?? 0,
      intrinsics_confidence: metadata.intrinsicsConfidence ?? 0.35,
      frame_id: frameId,
      sequence_number: sequenceNumber,
    }),
    signal,
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(
      `Gateway returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`,
    );
  }

  return (await response.json()) as StructuralLinesResponse;
}
