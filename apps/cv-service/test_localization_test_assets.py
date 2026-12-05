import unittest
from pathlib import Path

import cv2

from localization_matching import LocalizationMatcher, MatchRequest


TEST_ASSETS = (
    Path(__file__).resolve().parents[1]
    / "client" / "src" / "test-assets" / "cv-snap"
)


class TestLocalizationPhotoAssets(unittest.TestCase):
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
