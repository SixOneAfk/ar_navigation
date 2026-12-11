# CV localization references

The active Test T setup currently uses `../test_t_references` instead of this
catalog. Image filenames must be `x<column>y<row>_x<column>y<row>.jpeg`
(also `.jpg`, `.png`, or `.webp`): the first point is the camera position and
the second is the point it faces. Append a unique suffix such as `_2` for
additional views of the same pose. Add images to that folder to update the
catalog automatically. Both points must exist in the active Test T graph.
The original catalog below is retained for the original building.
Localization preserves the camera frame's aspect ratio so portrait reference
views are not cropped; recognition still requires validation with live frames.
Test T uses a 150 m graph-distance search radius. Localization first searches
references reachable from the estimated graph point. After three unsuccessful
matches, or if no nearby references or estimated point exist, it searches the
whole catalog for visual recovery. Recovery may match a disconnected section;
it does not assert that a graph path exists to that section.

Put reference photographs in this directory and add each to `catalog.json`:

```json
{
  "id": "your_reference_id",
  "image": "your_reference.jpg",
  "pointId": "existing_graph_point_id",
  "facingTarget": "another_existing_graph_point_id"
}
```

`facingTarget` is optional. Paths are relative to this directory. IDs must be
unique. Several images may use the same graph point and facing target; give each
image a unique ID and filename. Invalid graph points and
unreadable images are reported in the camera panel.

`searchRadiusMeters` limits selection by walking distance along valid graph
branches; `updateThresholdMeters` controls when the search is refreshed as the
nearest graph point changes. These use the existing estimated graph location,
which can itself be inaccurate near walls. CV localization starts when camera
access is granted and can be switched off in the camera panel; no destination or
route is required. Frames are sampled once per second after each request
completes. Three consecutive matches are required, and the same pose must be
absent for three frames before reacquisition.
Corrections also have an eight-second cooldown. Calibrate these settings and
validate reference viewpoints in the building before relying on localization.
The minimum match confidence is 15%; geometric checks and ambiguity rejection
still apply. This low threshold increases the risk of incorrect snaps. The
camera panel and browser console report search scope, matching failures,
confirmation progress, and stale responses without logging camera images.
Contrast normalization improves some lighting changes, but low-texture scenes,
viewpoint changes and cross-room visual similarity can still cause failures or
incorrect recovery. Test with independent live footage before use.
