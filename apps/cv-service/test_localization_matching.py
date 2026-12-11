import json
import base64
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from localization_matching import FilenameLocalizationMatcher, LocalizationMatcher, MatchRequest
import main
from unittest.mock import Mock, patch


def image(seed: int) -> np.ndarray:
    random = np.random.default_rng(seed)
    result = np.full((480, 640, 3), 200, np.uint8)
    for _ in range(150):
        x, y = random.integers([15, 15], [625, 465])
        cv2.circle(result, (int(x), int(y)), int(random.integers(3, 12)), (20, 40, 100), -1)
    return result


class LocalizationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        self.manifest = {
            "searchRadiusMeters": 15, "updateThresholdMeters": 1,
            "references": [
                {"id": "a", "image": "a.jpg", "pointId": "p1"},
                {"id": "b", "image": "b.jpg", "pointId": "p2", "facingTarget": "p1"},
            ],
        }
        (root / "catalog.json").write_text(json.dumps(self.manifest))
        cv2.imwrite(str(root / "a.jpg"), image(1))
        cv2.imwrite(str(root / "b.jpg"), image(2))
        self.matcher = LocalizationMatcher(root)
        self.revision = self.matcher.catalog()[1]

    def match(self, frame: np.ndarray, ids: list[str]):
        return self.matcher.match(frame, MatchRequest(image_payload="unused", reference_ids=ids, revision=self.revision))

    def test_only_active_references_are_loaded_and_matched(self) -> None:
        self.assertEqual(self.match(image(1), ["a"]).reference_id, "a")
        self.assertEqual(len(self.matcher.cache), 1)
        self.assertEqual(self.match(image(1), ["b"]).status, "no_match")
        self.assertEqual(self.match(image(2), ["b"]).point_id, "p2")
        self.assertEqual(len(self.matcher.cache), 2)

    def test_rejects_unknown_ids_and_changed_catalog(self) -> None:
        with self.assertRaisesRegex(ValueError, "Unknown localization"):
            self.match(image(1), ["missing"])
        self.matcher.root.joinpath("catalog.json").write_text(json.dumps({**self.manifest, "searchRadiusMeters": 12}))
        self.assertEqual(self.match(image(1), ["a"]).status, "references_changed")

    def test_rejects_reference_path_escape(self) -> None:
        self.manifest["references"][0]["image"] = "../outside.jpg"
        self.matcher.root.joinpath("catalog.json").write_text(json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, "Invalid image path"):
            self.matcher.catalog()

    def test_multiple_images_for_the_same_pose_are_not_ambiguous(self) -> None:
        self.manifest["references"][1]["pointId"] = "p1"
        self.manifest["references"][1].pop("facingTarget")
        cv2.imwrite(str(self.matcher.root / "b.jpg"), image(1))
        self.matcher.root.joinpath("catalog.json").write_text(json.dumps(self.manifest))
        self.revision = self.matcher.catalog()[1]
        self.assertEqual(self.match(image(1), ["a", "b"]).status, "matched")

    def test_ambiguous_different_poses_are_rejected(self) -> None:
        cv2.imwrite(str(self.matcher.root / "b.jpg"), image(1))
        self.assertEqual(self.match(image(1), ["a", "b"]).status, "no_match")

    def test_confidence_threshold_accepts_15_percent_and_rejects_below(self) -> None:
        points = [cv2.KeyPoint(float(30 + (i % 3) * 200), float(30 + (i // 3) * 100), 1) for i in range(33)]
        descriptors = np.zeros((33, 128), dtype=np.float32)
        frame_detector = Mock()
        frame_detector.detectAndCompute.return_value = (points, descriptors)
        for count, inliers, expected in ((8, 6, "matched"), (11, 7, "no_match")):
            with self.subTest(good_matches=count, inliers=inliers):
                pairs = [
                    [cv2.DMatch(i, i, 0.1), cv2.DMatch(i, i, 1.0)]
                    for i in range(count)
                ]
                feature_matcher = Mock()
                feature_matcher.knnMatch.return_value = pairs
                mask = np.array([1] * inliers + [0] * (count - inliers), dtype=np.uint8).reshape(-1, 1)
                with patch.object(self.matcher, "_features", return_value=(points, descriptors)), \
                     patch("localization_matching.cv2.SIFT_create", return_value=frame_detector), \
                     patch("localization_matching.cv2.BFMatcher", return_value=feature_matcher), \
                     patch("localization_matching.cv2.findHomography", return_value=(np.eye(3), mask)):
                    result = self.match(image(1), ["a"])
                self.assertEqual(result.status, expected)
                if expected == "matched":
                    self.assertEqual(result.confidence, 0.15)

    def test_endpoint_returns_match_for_active_reference(self) -> None:
        ok, encoded = cv2.imencode(".jpg", image(1))
        self.assertTrue(ok)
        payload = MatchRequest(
            image_payload=base64.b64encode(encoded).decode(),
            reference_ids=["a"], revision=self.revision,
        )
        with patch.object(main, "localization_matcher", self.matcher):
            result = main.match_localization(payload)
        self.assertEqual((result.status, result.reference_id, result.point_id), ("matched", "a", "p1"))
        self.assertGreaterEqual(result.confidence, 0.6)

    def test_test_t_filenames_define_pose_and_catalog_revision(self) -> None:
        root = self.matcher.root
        root.joinpath("a.jpg").rename(root / "x10y8_x12y8.jpg")
        root.joinpath("b.jpg").unlink()
        matcher = FilenameLocalizationMatcher(root)
        catalog, revision = matcher.catalog()
        self.assertEqual(catalog.searchRadiusMeters, 150)
        self.assertTrue(catalog.searchAllReferences)
        self.assertEqual(
            [(ref.id, ref.pointId, ref.facingTarget) for ref in catalog.references],
            [("x10y8_x12y8", "x10y8", "x12y8")],
        )
        cv2.imwrite(str(root / "x9y7_x9y6.jpeg"), image(2))
        self.assertNotEqual(matcher.catalog()[1], revision)
        self.assertEqual(
            matcher.match(image(1), MatchRequest(
                image_payload="unused", reference_ids=["x10y8_x12y8"], revision=revision,
            )).status,
            "references_changed",
        )

    def test_test_t_filename_suffix_allows_multiple_images_per_pose(self) -> None:
        root = self.matcher.root
        root.joinpath("a.jpg").rename(root / "x1y2_x3y4.jpg")
        root.joinpath("b.jpg").rename(root / "x1y2_x3y4_second.jpg")
        catalog, _ = FilenameLocalizationMatcher(root).catalog()
        self.assertEqual([(ref.pointId, ref.facingTarget) for ref in catalog.references],
                         [("x1y2", "x3y4"), ("x1y2", "x3y4")])

    def test_empty_test_t_reference_directory_has_an_empty_catalog(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            root.joinpath("README.md").write_text("Photos are not committed.")
            catalog, _ = FilenameLocalizationMatcher(root).catalog()
            self.assertEqual(catalog.references, [])

    def test_test_t_rejects_bad_names_and_duplicate_poses_with_same_id(self) -> None:
        root = self.matcher.root
        matcher = FilenameLocalizationMatcher(root)
        with self.assertRaisesRegex(ValueError, "Invalid Test T reference filename"):
            matcher.catalog()
        root.joinpath("a.jpg").rename(root / "x1y2_x3y4.jpg")
        root.joinpath("b.jpg").rename(root / "x1y2_x3y4.png")
        with self.assertRaisesRegex(ValueError, "Duplicate Test T reference ID"):
            matcher.catalog()


if __name__ == "__main__":
    unittest.main()
