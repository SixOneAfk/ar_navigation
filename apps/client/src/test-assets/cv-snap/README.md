# Archived CV test photos

These reference photographs are kept for matcher tests only. They are not
loaded by the normal application or the production CV catalog.

`catalog.json` records the poses used with the removed test model and graph.
Its node IDs do not identify positions in the active building and must not be
copied into the production catalog.

To check the archived photos with the real CV matcher, from `apps/cv-service`
run `.venv\Scripts\python.exe -m unittest -v test_localization_test_assets`.
This compares each full photograph with all four references and is not a
substitute for independent camera frames. In a separate November 2026 check,
simulating the client's center crop to 640x480 produced no match for Entrance
and Midle_Front, while Midle_Left and Midle_Right matched. The same images
matched when resized without cropping. This is a recognition/frame-cropping
limitation, not a graph coordinate conversion test failure.
