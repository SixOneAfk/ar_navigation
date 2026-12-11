import base64
import re
from typing import Any, Optional

import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from localization_matching import MatchRequest, MatchResponse, localization_matcher
from scene_analysis import scene_analyzer
from structural_lines import detect_structural_lines
from wall_pose import estimate_camera_pose

try:
    import cv2
except Exception:  # pragma: no cover
    cv2 = None

try:
    import easyocr
except Exception:  # pragma: no cover
    easyocr = None

try:
    import pytesseract
except Exception:  # pragma: no cover
    pytesseract = None


app = FastAPI(title="Nav_Ar CV Service", version="1.0.0")


KNOWN_SIGNAGE = {
    "101": "N101",
    "ROOM101": "N101",
    "102": "N103",
    "ROOM102": "N103",
    "STAIRSF2": "N104",
    "201": "N201",
    "ROOM201": "N201",
}


class EstimatedPosition(BaseModel):
    x: float
    y: float
    floor: int


class RecalibrateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    session_id: str
    timestamp: int
    estimated_position: EstimatedPosition
    image_payload: str
    device_heading: Optional[float] = None


class ScanRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    device_id: str = Field(alias="deviceId")
    frame_base64: str = Field(alias="frameBase64")
    mime_type: str = Field(default="image/jpeg", alias="mimeType")
    timestamp: str


class RecalibrateResponse(BaseModel):
    recalibrated: bool
    detected_text: Optional[str]
    confidence: float
    matched_node_id: Optional[str]
    candidate_count: int


class NormalizedLine(BaseModel):
    x1: float = Field(ge=0.0, le=1.0)
    y1: float = Field(ge=0.0, le=1.0)
    x2: float = Field(ge=0.0, le=1.0)
    y2: float = Field(ge=0.0, le=1.0)


class NormalizedPoint(BaseModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)


class SceneAnalysisRequest(BaseModel):
    image_payload: str = Field(min_length=1, max_length=2_000_000)
    minimum_confidence: float = Field(default=0.25, ge=0.05, le=0.95)
    include_text: bool = False


class SceneDetection(BaseModel):
    kind: str
    label: str
    confidence: float = Field(ge=0.0, le=1.0)
    polygon: list[NormalizedPoint] = Field(min_length=3, max_length=32)


class SceneAnalysisResponse(BaseModel):
    status: str
    detector_status: str
    text_status: str
    model_name: str
    vocabulary_size: int
    detections: list[SceneDetection]
    messages: list[str]
    image_width: int
    image_height: int
    object_time_ms: float
    text_time_ms: float
    processing_time_ms: float
    diagnostic_only: bool = True


class WallOutline(BaseModel):
    top_left: NormalizedPoint
    top_right: NormalizedPoint
    bottom_right: NormalizedPoint
    bottom_left: NormalizedPoint


class FloorBoundaryDetection(BaseModel):
    line: NormalizedLine
    angle_deg: float
    confidence: float = Field(ge=0.0, le=1.0)


class WallOutlineDetection(BaseModel):
    outline: WallOutline
    confidence: float = Field(ge=0.0, le=1.0)
    floor_boundary_index: int = Field(ge=0)


class WorldPoint(BaseModel):
    x: float
    y: float
    z: float


class CameraIntrinsics(BaseModel):
    fx: float = Field(gt=0.0)
    fy: float = Field(gt=0.0)
    cx: float
    cy: float
    distortion: list[float] = Field(default_factory=lambda: [0.0] * 5, min_length=4, max_length=14)


class WallReference(BaseModel):
    id: str = Field(min_length=1)
    corners: list[WorldPoint] = Field(min_length=4, max_length=4)


class PositionDelta(BaseModel):
    x: float
    y: float
    z: float
    horizontal_m: float
    distance_m: float


class CameraPoseEstimate(BaseModel):
    position: WorldPoint
    delta: PositionDelta
    confidence: float = Field(ge=0.0, le=1.0)
    reprojection_error_px: float
    distance_to_wall_m: float
    method: str
    diagnostic_only: bool


class StructuralLinesRequest(BaseModel):
    session_id: str
    timestamp: int
    image_payload: str
    device_roll_deg: Optional[float] = None
    device_pitch_deg: Optional[float] = None
    estimated_position: Optional[WorldPoint] = None
    camera_intrinsics: Optional[CameraIntrinsics] = None
    wall_reference: Optional[WallReference] = None
    reference_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    intrinsics_confidence: float = Field(default=0.35, ge=0.0, le=1.0)


class StructuralLinesResponse(BaseModel):
    detected: bool
    floor_boundaries: list[FloorBoundaryDetection] = Field(default_factory=list)
    floor_boundary: Optional[NormalizedLine]
    boundary_angle_deg: Optional[float]
    boundary_confidence: float = Field(ge=0.0, le=1.0)
    camera_roll_deg: Optional[float]
    roll_confidence: float = Field(ge=0.0, le=1.0)
    wall_outline: Optional[WallOutline]
    wall_confidence: float = Field(ge=0.0, le=1.0)
    wall_outlines: list[WallOutlineDetection] = Field(default_factory=list)
    wall_candidate_count: int
    wall_detection_skipped: bool = False
    wall_detection_reason: Optional[str] = None
    device_pitch_deg: Optional[float] = None
    selected_wall_id: Optional[str] = None
    pose_estimate: Optional[CameraPoseEstimate] = None
    pose_failure_reason: Optional[str] = None
    candidate_count: int
    vertical_candidate_count: int
    image_width: int
    image_height: int
    processing_time_ms: float


def _decode_image(payload: str) -> np.ndarray:
    if cv2 is None:
        raise HTTPException(status_code=500, detail="opencv is not installed")

    encoded = payload.split(",", 1)[1] if "," in payload else payload
    try:
        binary = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 image payload: {exc}") from exc

    if not binary:
        raise HTTPException(status_code=400, detail="Image payload is empty")
    image_np = np.frombuffer(binary, dtype=np.uint8)
    try:
        image = cv2.imdecode(image_np, cv2.IMREAD_COLOR)
    except cv2.error as exc:
        raise HTTPException(status_code=400, detail="Unable to decode image data") from exc
    if image is None:
        raise HTTPException(status_code=400, detail="Unable to decode image data")

    return image


def _preprocess_for_ocr(image: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    thresholded = cv2.adaptiveThreshold(
        blurred,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        31,
        5,
    )

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    cleaned = cv2.morphologyEx(thresholded, cv2.MORPH_CLOSE, kernel, iterations=1)
    return cleaned


def _ocr_candidates(processed: np.ndarray) -> list[tuple[str, float]]:
    candidates: list[tuple[str, float]] = []

    if easyocr is not None:
        reader = easyocr.Reader(["en"], gpu=False)
        for _bbox, text, conf in reader.readtext(processed):
            candidates.append((text, float(conf)))
        if candidates:
            return candidates

    if pytesseract is not None:
        data = pytesseract.image_to_data(processed, output_type=pytesseract.Output.DICT)
        texts = data.get("text", [])
        confs = data.get("conf", [])
        for idx, text in enumerate(texts):
            normalized = str(text).strip()
            if not normalized:
                continue
            conf_raw = str(confs[idx]) if idx < len(confs) else "-1"
            try:
                conf_value = max(float(conf_raw), 0.0) / 100.0
            except ValueError:
                conf_value = 0.0
            candidates.append((normalized, conf_value))

    return candidates


def _normalize_text(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", text.upper())


def _score_match(candidate: str, known: str) -> float:
    if candidate == known:
        return 1.0
    shorter = min(len(candidate), len(known))
    if shorter == 0:
        return 0.0
    shared = 0
    for index in range(shorter):
        if candidate[index] == known[index]:
            shared += 1
    return shared / max(len(candidate), len(known))


def _match_node(candidates: list[tuple[str, float]]) -> tuple[Optional[str], Optional[str], float]:
    best_node: Optional[str] = None
    best_text: Optional[str] = None
    best_score = 0.0

    for raw_text, ocr_conf in candidates:
        normalized = _normalize_text(raw_text)
        if not normalized:
            continue

        if normalized in KNOWN_SIGNAGE:
            confidence = max(ocr_conf, 0.4)
            return KNOWN_SIGNAGE[normalized], normalized, confidence

        for known, node_id in KNOWN_SIGNAGE.items():
            score = _score_match(normalized, known) * ocr_conf
            if score > best_score:
                best_score = score
                best_node = node_id
                best_text = normalized

    if best_score >= 0.4:
        return best_node, best_text, best_score

    return None, None, 0.0


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok", "service": "cv-service"}


@app.get("/api/v1/localization/references")
def localization_references() -> dict[str, Any]:
    try:
        catalog, revision = localization_matcher.catalog()
        return {**catalog.model_dump(), "revision": revision}
    except (ValueError, OSError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/localization/match", response_model=MatchResponse)
def match_localization(payload: MatchRequest) -> MatchResponse:
    image = _decode_image(payload.image_payload)
    if image.shape[1] > 1280 or image.shape[0] > 960:
        raise HTTPException(status_code=400, detail="Localization frames must not exceed 1280x960")
    try:
        return localization_matcher.match(image, payload)
    except (ValueError, OSError, cv2.error) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/v1/scene-analysis", response_model=SceneAnalysisResponse)
def analyze_scene(payload: SceneAnalysisRequest) -> SceneAnalysisResponse:
    image = _decode_image(payload.image_payload)
    if image.shape[0] > 960 or image.shape[1] > 1280:
        raise HTTPException(status_code=400, detail="Scene frames must not exceed 1280x960")
    return SceneAnalysisResponse(**scene_analyzer.analyze(
        image, payload.minimum_confidence, payload.include_text,
    ))


@app.post("/api/v1/structural-lines", response_model=StructuralLinesResponse)
def structural_lines(payload: StructuralLinesRequest) -> StructuralLinesResponse:
    image = _decode_image(payload.image_payload)
    result = detect_structural_lines(image, payload.device_pitch_deg)
    pose_estimate: dict[str, Any] | None = None
    pose_failure_reason: str | None = None
    wall_detections = result.get("wall_outlines") or []
    if not wall_detections and result["wall_outline"] is not None:
        wall_detections = [{
            "outline": result["wall_outline"],
            "confidence": result["wall_confidence"],
            "floor_boundary_index": 0,
        }]

    if result.get("wall_detection_skipped"):
        pose_failure_reason = "wall_detection_skipped_phone_tilt"
    elif not wall_detections:
        pose_failure_reason = "wall_outline_not_detected"
    elif payload.wall_reference is None:
        pose_failure_reason = "wall_reference_not_selected"
    elif payload.camera_intrinsics is None:
        pose_failure_reason = "camera_intrinsics_not_available"
    elif payload.estimated_position is None:
        pose_failure_reason = "estimated_position_not_available"
    else:
        failures: list[str] = []
        for detection in wall_detections:
            estimate, failure = estimate_camera_pose(
                detection["outline"],
                [corner.model_dump() for corner in payload.wall_reference.corners],
                payload.camera_intrinsics.model_dump(),
                payload.estimated_position.model_dump(),
                result["image_width"],
                result["image_height"],
                detection["confidence"],
                payload.reference_confidence,
                payload.intrinsics_confidence,
            )
            if failure is not None:
                failures.append(failure)
            if estimate is None:
                continue
            if pose_estimate is None or (
                estimate["confidence"], -estimate["reprojection_error_px"]
            ) > (pose_estimate["confidence"], -pose_estimate["reprojection_error_px"]):
                pose_estimate = estimate
        if pose_estimate is None:
            pose_failure_reason = failures[0] if failures else "pose_solution_not_found"

    result["selected_wall_id"] = payload.wall_reference.id if payload.wall_reference else None
    result["pose_estimate"] = pose_estimate
    result["pose_failure_reason"] = pose_failure_reason
    return StructuralLinesResponse(**result)


@app.post("/api/v1/recalibrate", response_model=RecalibrateResponse)
def recalibrate_position(payload: RecalibrateRequest) -> RecalibrateResponse:
    image = _decode_image(payload.image_payload)
    processed = _preprocess_for_ocr(image)
    candidates = _ocr_candidates(processed)
    matched_node_id, detected_text, confidence = _match_node(candidates)

    return RecalibrateResponse(
        recalibrated=matched_node_id is not None,
        detected_text=detected_text,
        confidence=round(float(confidence), 3),
        matched_node_id=matched_node_id,
        candidate_count=len(candidates),
    )


@app.post("/scan")
def scan_frame(payload: ScanRequest) -> dict[str, object]:
    synthetic = RecalibrateRequest(
        session_id=payload.device_id,
        timestamp=0,
        estimated_position=EstimatedPosition(x=0.0, y=0.0, floor=1),
        image_payload=payload.frame_base64,
    )
    result = recalibrate_position(synthetic)
    return {
        "status": "accepted",
        "device_id": payload.device_id,
        "result": result.model_dump(),
    }
