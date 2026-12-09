import hashlib
import json
import re
from collections import OrderedDict
from pathlib import Path
from threading import Lock
from typing import Literal

import cv2
import numpy as np
from pydantic import BaseModel, ConfigDict, Field


ROOT = Path(__file__).resolve().parent / "localization_references"
ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"


class Reference(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=ID_PATTERN)
    image: str = Field(min_length=1, max_length=255)
    pointId: str = Field(pattern=ID_PATTERN)
    facingTarget: str | None = Field(default=None, pattern=ID_PATTERN)


class Catalog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    searchRadiusMeters: float = Field(gt=0, le=100)
    updateThresholdMeters: float = Field(gt=0, le=20)
    references: list[Reference] = Field(max_length=10000)


class MatchRequest(BaseModel):
    image_payload: str = Field(min_length=1, max_length=2_000_000)
    reference_ids: list[str] = Field(max_length=256)
    revision: str = Field(min_length=1, max_length=64)


class ReferenceComparison(BaseModel):
    reference_id: str
    point_id: str
    image: str
    inliers: int
    matches: int


class MatchCandidate(ReferenceComparison):
    score: float
    coverage: float
    outline: list[tuple[float, float]]


class MatchAttempt(ReferenceComparison):
    reason: Literal["insufficient_matches", "unstable_geometry", "insufficient_inliers", "low_coverage"]


class MatchResponse(BaseModel):
    status: Literal["matched", "no_match", "busy", "references_changed"]
    reference_id: str | None = None
    point_id: str | None = None
    confidence: float = 0
    candidates: list[MatchCandidate] = Field(default_factory=list)
    attempts: list[MatchAttempt] = Field(default_factory=list)
    query_features: int | None = None
    margin: float | None = None
    processing_time_ms: int | None = None
    reason: Literal["no_references", "low_detail", "no_geometry", "low_score", "ambiguous"] | None = None


class LocalizationMatcher:
    def __init__(self, root: Path = ROOT) -> None:
        self.root = root.resolve()
        self.lock = Lock()
        self.catalog_lock = Lock()
        self.catalog_key: tuple[int, int] | None = None
        self.catalog_snapshot: tuple[Catalog, str, dict[str, Reference]] | None = None
        self.cache: OrderedDict[tuple[str, int, int], tuple[list, np.ndarray]] = OrderedDict()

    def _catalog(self) -> tuple[Catalog, str, dict[str, Reference]]:
        with self.catalog_lock:
            path = self.root / "catalog.json"
            stat = path.stat()
            key = (stat.st_mtime_ns, stat.st_size)
            if self.catalog_snapshot is not None and self.catalog_key == key:
                return self.catalog_snapshot
            raw = path.read_bytes()
            catalog = Catalog.model_validate_json(raw)
            references = {ref.id: ref for ref in catalog.references}
            if len(references) != len(catalog.references):
                raise ValueError("Localization reference IDs must be unique")
            for ref in catalog.references:
                image_path = (self.root / ref.image).resolve()
                if not image_path.is_relative_to(self.root) or image_path == self.root:
                    raise ValueError(f"Invalid image path for reference {ref.id}")
                if image_path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
                    raise ValueError(f"Unsupported image path for reference {ref.id}")
            self.catalog_snapshot = (catalog, hashlib.sha256(raw).hexdigest()[:16], references)
            self.catalog_key = key
            return self.catalog_snapshot

    def catalog(self) -> tuple[Catalog, str]:
        catalog, revision, _ = self._catalog()
        return catalog, revision

    def _features(self, ref: Reference) -> tuple[list, np.ndarray]:
        path = (self.root / ref.image).resolve()
        if not path.is_relative_to(self.root) or path == self.root:
            raise ValueError(f"Invalid image path for reference {ref.id}")
        stat = path.stat()
        if stat.st_size > 12_000_000:
            raise ValueError(f"Reference image is too large: {ref.id}")
        key = (str(path), stat.st_mtime_ns, stat.st_size)
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if image is None:
            raise ValueError(f"Cannot read reference image: {ref.id}")
        height, width = image.shape
        scale = min(640 / max(height, width), 1.0)
        if scale < 1:
            image = cv2.resize(image, (max(1, int(width * scale)), max(1, int(height * scale))))
        points, descriptors = cv2.SIFT_create(nfeatures=1000).detectAndCompute(image, None)
        if descriptors is None or len(points) < 20:
            raise ValueError(f"Reference image has too few features: {ref.id}")
        self.cache[key] = (points, descriptors)
        if len(self.cache) > 256:
            self.cache.popitem(last=False)
        return self.cache[key]

    def match(self, image: np.ndarray, request: MatchRequest) -> MatchResponse:
        if not self.lock.acquire(blocking=False):
            return MatchResponse(status="busy")
        try:
            _, revision, references = self._catalog()
            if revision != request.revision:
                return MatchResponse(status="references_changed")
            if len(set(request.reference_ids)) != len(request.reference_ids):
                raise ValueError("Duplicate reference IDs")
            if any(ref_id not in references for ref_id in request.reference_ids):
                raise ValueError("Unknown localization reference ID")
            if not request.reference_ids:
                return MatchResponse(status="no_match", reason="no_references")

            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            frame_points, frame_descriptors = cv2.SIFT_create(nfeatures=1000).detectAndCompute(gray, None)
            if frame_descriptors is None or len(frame_points) < 20:
                return MatchResponse(status="no_match", reason="low_detail", query_features=len(frame_points))
            matcher = cv2.BFMatcher()
            scores_by_pose: dict[tuple[str, str | None], MatchCandidate] = {}
            scored: list[MatchCandidate] = []
            attempts: list[MatchAttempt] = []
            height, width = gray.shape
            for ref_id in request.reference_ids:
                ref = references[ref_id]
                points, descriptors = self._features(ref)
                pairs = matcher.knnMatch(descriptors, frame_descriptors, k=2)
                good = [pair[0] for pair in pairs if len(pair) == 2 and pair[0].distance < 0.7 * pair[1].distance]
                comparison = {"reference_id": ref.id, "point_id": ref.pointId, "image": ref.image, "matches": len(good)}
                if len(good) < 12:
                    attempts.append(MatchAttempt(**comparison, inliers=0, reason="insufficient_matches"))
                    continue
                source = np.float32([points[item.queryIdx].pt for item in good])
                target = np.float32([frame_points[item.trainIdx].pt for item in good])
                homography, mask = cv2.findHomography(source, target, cv2.RANSAC, 4.0)
                if homography is None or mask is None:
                    attempts.append(MatchAttempt(**comparison, inliers=0, reason="unstable_geometry"))
                    continue
                inliers = int(mask.sum())
                ratio = inliers / len(good)
                if inliers < 12 or ratio < 0.6:
                    attempts.append(MatchAttempt(**comparison, inliers=inliers, reason="insufficient_inliers"))
                    continue
                inlier_points = target[mask.ravel().astype(bool)]
                hull = cv2.convexHull(inlier_points)
                coverage = cv2.contourArea(hull) / (height * width)
                if coverage < 0.02:
                    attempts.append(MatchAttempt(**comparison, inliers=inliers, reason="low_coverage"))
                    continue
                score = min(1.0, ratio * min(inliers / 30, 1.0))
                outline = [(round(float(x) / width, 4), round(float(y) / height, 4))
                           for x, y in cv2.approxPolyDP(hull, 2.0, True).reshape(-1, 2)]
                candidate = MatchCandidate(**comparison, inliers=inliers, score=score,
                                           coverage=round(coverage, 4), outline=outline)
                scored.append(candidate)
                pose = (ref.pointId, ref.facingTarget)
                if pose not in scores_by_pose or score > scores_by_pose[pose].score:
                    scores_by_pose[pose] = candidate
            diagnostics = {
                "attempts": sorted(attempts, key=lambda attempt: (attempt.inliers, attempt.matches), reverse=True)[:5],
                "query_features": len(frame_points),
            }
            poses = sorted(scores_by_pose.values(), key=lambda candidate: candidate.score, reverse=True)
            if not poses:
                return MatchResponse(status="no_match", reason="no_geometry", **diagnostics)
            best = poses[0]
            margin = best.score - poses[1].score if len(poses) > 1 else None
            candidates = sorted(scored, key=lambda candidate: (candidate.score, candidate is best), reverse=True)[:5]
            diagnostics.update(candidates=candidates, margin=margin)
            if best.score < 0.6:
                return MatchResponse(status="no_match", reason="low_score", **diagnostics)
            if margin is not None and margin < 0.1:
                return MatchResponse(status="no_match", reason="ambiguous", **diagnostics)
            return MatchResponse(
                status="matched", reference_id=best.reference_id, point_id=best.point_id,
                confidence=round(best.score, 4), **diagnostics,
            )
        finally:
            self.lock.release()


localization_matcher = LocalizationMatcher()
