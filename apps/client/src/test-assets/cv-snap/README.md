# CV Snap test assets

These fixtures are only for tests. The model, graph, and reference photographs
are not loaded by the normal application or the production CV catalog.

`catalog.json` uses the CV service localization catalog format. Each `pointId`
is the test graph node where its photo was taken, and `facingTarget` is the
neighboring test graph node in the viewing direction. Multiple photos at
`x27y19` represent different directions, not different player positions.

From `apps/client`, run the client fixture tests with:

```
npx vitest run --config vite.config.ts --environment jsdom src/navigation/cvSnapAssets.test.tsx
```

The test mocks CV match responses; it checks how confirmed poses use the real
graph and model, but does not measure recognition accuracy or visually render
the building.

To check the supplied photos with the real CV matcher, from `apps/cv-service`
run `.venv\Scripts\python.exe -m unittest -v test_localization_test_assets`.
This compares each full photograph with all four references and is not a
substitute for independent camera frames. In a separate November 2026 check,
simulating the client's center crop to 640x480 produced no match for Entrance
and Midle_Front, while Midle_Left and Midle_Right matched. The same images
matched when resized without cropping. This is a recognition/frame-cropping
limitation, not a graph coordinate conversion test failure.
