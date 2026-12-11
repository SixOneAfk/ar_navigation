import json
import unittest
from pathlib import Path

import cv2

from localization_matching import FilenameLocalizationMatcher, LocalizationMatcher, MatchRequest


TEST_ASSETS = (
    Path(__file__).resolve().parents[1]
    / "client" / "src" / "test-assets" / "cv-snap"
)
TEST_T_ASSETS = Path(__file__).resolve().parent / "test_t_references"
HAS_TEST_T_PHOTOS = any(
    any(TEST_T_ASSETS.glob(pattern)) for pattern in ("*.jpg", "*.jpeg", "*.png", "*.webp")
)


class TestLocalizationPhotoAssets(unittest.TestCase):
    @unittest.skipUnless(HAS_TEST_T_PHOTOS, "Test T reference photos are not included in the repository")
    def test_contrast_and_crop_variations_match(self) -> None:
        matcher = FilenameLocalizationMatcher()
        catalog, revision = matcher.catalog()
        ids = [ref.id for ref in catalog.references]
        for reference_id, variation in (
            ("x9y14_x9y16", "dark"), ("x9y14_x9y16", "crop"),
            ("x9y7_x9y6", "crop"),
        ):
            with self.subTest(reference=reference_id, variation=variation):
                ref = next(ref for ref in catalog.references if ref.id == reference_id)
                frame = cv2.imread(str(matcher.root / ref.image))
                height, width = frame.shape[:2]
                scale = min(640 / max(height, width), 1.0)
                frame = cv2.resize(frame, (int(width * scale), int(height * scale)))
                if variation == "dark":
                    frame = cv2.convertScaleAbs(frame, alpha=0.65, beta=0)
                else:
                    height, width = frame.shape[:2]
                    frame = cv2.resize(frame[height // 8:-height // 8, width // 8:-width // 8], (width, height))
                result = matcher.match(frame, MatchRequest(image_payload="test", reference_ids=ids, revision=revision))
                self.assertEqual((result.status, result.reference_id), ("matched", reference_id))

    @unittest.skipUnless(HAS_TEST_T_PHOTOS, "Test T reference photos are not included in the repository")
    def test_test_t_photos_match_their_named_pose_with_full_portrait_frames(self) -> None:
        matcher = FilenameLocalizationMatcher()
        catalog, revision = matcher.catalog()
        graph_path = Path(__file__).resolve().parents[1] / "client" / "public" / "T_navigation.json"
        point_ids = {point["id"] for point in json.loads(graph_path.read_text())["points"]}
        reference_ids = [reference.id for reference in catalog.references]
        self.assertTrue({
            "x10y8_x12y8", "x13y14_x14y14", "x6y14_x4y14",
            "x9y14_x9y16", "x9y7_x9y6",
        }.issubset(reference_ids))
        for reference in catalog.references:
            with self.subTest(reference=reference.id):
                self.assertIn(reference.pointId, point_ids)
                self.assertIn(reference.facingTarget, point_ids)
                image = cv2.imread(str(matcher.root / reference.image))
                self.assertIsNotNone(image)
                height, width = image.shape[:2]
                scale = min(640 / max(height, width), 1.0)
                frame = cv2.resize(image, (int(width * scale), int(height * scale)))
                ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
                self.assertTrue(ok)
                frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
                result = matcher.match(frame, MatchRequest(
                    image_payload="test", reference_ids=reference_ids, revision=revision,
                ))
                self.assertEqual((result.status, result.reference_id, result.point_id),
                                 ("matched", reference.id, reference.pointId))

    def test_reference_images_match_their_own_pose(self) -> None:
        matcher = LocalizationMatcher(TEST_ASSETS)
        catalog, revision = matcher.catalog()
        reference_ids = [reference.id for reference in catalog.references]

        for reference in catalog.references:
            with self.subTest(reference=reference.id):
                image = cv2.imread(str(TEST_ASSETS / reference.image))
                self.assertIsNotNone(image, f"Could not read {reference.image}")
                height, width = image.shape[:2]
                scale = min(640 / max(height, width), 1.0)
                frame = cv2.resize(image, (int(width * scale), int(height * scale)))
                result = matcher.match(frame, MatchRequest(
                    image_payload="test",
                    reference_ids=reference_ids,
                    revision=revision,
                ))
                self.assertEqual(result.status, "matched")
                self.assertEqual(result.reference_id, reference.id)
                self.assertEqual(result.point_id, reference.pointId)
