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
TEST_T_ROOT = Path(__file__).resolve().parent / "test_t_references"
ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"
TEST_T_FILENAME_PATTERN = re.compile(r"(x\d+y\d+)_(x\d+y\d+)(?:_[A-Za-z0-9-]+)?")
MIN_MATCH_CONFIDENCE = 0.15


class Reference(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=ID_PATTERN)
    image: str = Field(min_length=1, max_length=255)
    pointId: str = Field(pattern=ID_PATTERN)
    facingTarget: str | None = Field(default=None, pattern=ID_PATTERN)


class Catalog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    searchRadiusMeters: float = Field(gt=0, le=150)
    updateThresholdMeters: float = Field(gt=0, le=20)
    searchAllReferences: bool = False
    references: list[Reference] = Field(max_length=10000)


class MatchRequest(BaseModel):
    image_payload: str = Field(min_length=1, max_length=2_000_000)
    reference_ids: list[str] = Field(max_length=256)
    revision: str = Field(min_length=1, max_length=64)


class MatchResponse(BaseModel):
    status: Literal["matched", "no_match", "busy", "references_changed"]
    reference_id: str | None = None
    point_id: str | None = None
    confidence: float = 0
    reason: str | None = None


class LocalizationMatcher:
    def __init__(self, root: Path = ROOT) -> None:
        self.root = root.resolve()
        self.lock = Lock()
        self.catalog_lock = Lock()
        self.catalog_key: tuple[int, int] | None = None
        self.catalog_snapshot: tuple[Catalog, str, dict[str, Reference]] | None = None
        self.cache: OrderedDict[tuple[str, int, int], tuple[list, np.ndarray]] = OrderedDict()
        self.contrast = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))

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
        points, descriptors = cv2.SIFT_create(nfeatures=1000).detectAndCompute(self.contrast.apply(image), None)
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
                return MatchResponse(status="no_match", reason="no references selected")

            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            frame_points, frame_descriptors = cv2.SIFT_create(nfeatures=1000).detectAndCompute(self.contrast.apply(gray), None)
            if frame_descriptors is None or len(frame_points) < 20:
                return MatchResponse(status="no_match", reason="camera frame has too few visual features")
            matcher = cv2.BFMatcher()
            scores_by_pose: dict[tuple[str, str | None], tuple[float, Reference]] = {}
            rejection = "insufficient matching features"
            for ref_id in request.reference_ids:
                ref = references[ref_id]
                points, descriptors = self._features(ref)
                pairs = matcher.knnMatch(descriptors, frame_descriptors, k=2)
                good = [pair[0] for pair in pairs if len(pair) == 2 and pair[0].distance < 0.7 * pair[1].distance]
                if len(good) < 6:
                    continue
                if rejection == "insufficient matching features":
                    rejection = "inconsistent match geometry"
                source = np.float32([points[item.queryIdx].pt for item in good])
                target = np.float32([frame_points[item.trainIdx].pt for item in good])
                homography, mask = cv2.findHomography(source, target, cv2.RANSAC, 4.0)
                if homography is None or mask is None:
                    continue
                inliers = int(mask.sum())
                ratio = inliers / len(good)
                if inliers < 6 or ratio < 0.6:
                    continue
                rejection = "insufficient image coverage"
                inlier_points = target[mask.ravel().astype(bool)]
                coverage = cv2.contourArea(cv2.convexHull(inlier_points)) / (gray.shape[0] * gray.shape[1])
                if coverage < 0.02:
                    continue
                score = min(1.0, ratio * min(inliers / 30, 1.0))
                pose = (ref.pointId, ref.facingTarget)
                if pose not in scores_by_pose or score > scores_by_pose[pose][0]:
                    scores_by_pose[pose] = (score, ref)
            scores = list(scores_by_pose.values())
            scores.sort(key=lambda item: item[0], reverse=True)
            if not scores:
                return MatchResponse(status="no_match", reason=rejection)
            if scores[0][0] < MIN_MATCH_CONFIDENCE:
                return MatchResponse(status="no_match", reason="match confidence too low")
            if len(scores) > 1 and scores[0][0] - scores[1][0] < 0.1:
                return MatchResponse(status="no_match", reason="ambiguous competing poses")
            score, ref = scores[0]
            return MatchResponse(status="matched", reference_id=ref.id, point_id=ref.pointId, confidence=round(score, 4))
        finally:
            self.lock.release()


class FilenameLocalizationMatcher(LocalizationMatcher):
    def __init__(self, root: Path = TEST_T_ROOT) -> None:
        super().__init__(root)
        self.filename_key: tuple[tuple[str, int, int], ...] | None = None

    def _catalog(self) -> tuple[Catalog, str, dict[str, Reference]]:
        with self.catalog_lock:
            files = sorted(
                path for path in self.root.iterdir()
                if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
            )
            key = tuple((path.name, path.stat().st_mtime_ns, path.stat().st_size) for path in files)
            if self.catalog_snapshot is not None and self.filename_key == key:
                return self.catalog_snapshot

            references: dict[str, Reference] = {}
            for path in files:
                match = TEST_T_FILENAME_PATTERN.fullmatch(path.stem)
                if not match:
                    raise ValueError(f"Invalid Test T reference filename: {path.name}")
                if not path.resolve().is_relative_to(self.root):
                    raise ValueError(f"Invalid image path for reference {path.name}")
                if path.stem in references:
                    raise ValueError(f"Duplicate Test T reference ID: {path.stem}")
                references[path.stem] = Reference(
                    id=path.stem, image=path.name,
                    pointId=match.group(1), facingTarget=match.group(2),
                )
            catalog = Catalog(
                searchRadiusMeters=150, updateThresholdMeters=1,
                searchAllReferences=True,
                references=list(references.values()),
            )
            revision_data = {"files": key, "catalog": catalog.model_dump()}
            revision = hashlib.sha256(json.dumps(revision_data, sort_keys=True).encode("utf-8")).hexdigest()[:16]
            self.catalog_snapshot = (catalog, revision, references)
            self.filename_key = key
            return self.catalog_snapshot


localization_matcher = FilenameLocalizationMatcher()
