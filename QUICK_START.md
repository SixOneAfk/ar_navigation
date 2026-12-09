# AR Nav Quick Start

Use this if you want to hand the app to a friend and get it running fast.

## Prerequisites

- Node.js and npm
- Python 3.10+ for the CV service

## Install dependencies

From the repo root, install Node dependencies:

```bash
npm install --prefix apps/client
npm install --prefix apps/core-backend
npm install --prefix apps/gateway
```

Set up the Python CV service (one-time setup):

```bash
npm run setup:cv-service
```

Create HTTPS certificates for the client (one-time, per machine). Phone camera,
motion sensors and voice need HTTPS. The files are git-ignored; without them the
dev server falls back to plain HTTP. With [mkcert](https://github.com/FiloSottile/mkcert),
replace `192.168.x.x` with your laptop's LAN IP:

```bash
cd apps/client && mkcert -key-file localhost-key.pem -cert-file lan-cert.pem localhost 127.0.0.1 192.168.x.x
```

## Launch the app

### Option 1: Full stack with CV service (recommended)

Start all services including the CV pipeline in one command:

```bash
npm run start:dev:all:with-cv
```

This starts:

- Client UI on `https://localhost:5173`
- Gateway on `http://localhost:3000`
- Core backend on `http://localhost:3001`
- CV service on `http://localhost:8000` (Swagger UI at `/docs`)

#### Temporary LAN test over HTTP

```bash
NAV_DEV_HTTP=1 npm run start:dev:all:with-cv
```

Open the HTTP address using the laptop's LAN IP and forwarded port `5173`.
In Chrome on Android, open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`,
enter the exact HTTP origin with its port, select **Enabled**, and tap **Relaunch**.
Open the app and grant camera access. After testing, reset the flag to **Default**
and restart the stack without `NAV_DEV_HTTP` to use the LAN certificates again.

### Option 2: Nest services only (without CV)

```bash
npm run start:dev:all
```

Starts Client, Gateway, and Core Backend. Useful if you don't need OCR/CV features.

### Option 3: CV service alone

```bash
npm run start:cv
```

Starts only the Python FastAPI CV service on port 8000.

### Test CV service

From the repo root, run the test suite:

```bash
cd apps/cv-service
source .venv/bin/activate
python -m pytest test_main.py test_structural_lines.py -v
cd ../..
```

Optional environment variables:

- `CV_SERVICE_URL` for gateway -> CV forwarding (default `http://localhost:8000`)
- `CORE_BACKEND_URL` for gateway -> route API forwarding (default `http://localhost:3001`)
- `POSITIONING_PROTO_PATH` to override the automatically resolved `proto/positioning.proto` path

## Open the app

Open the client in your browser:

- `https://localhost:5173`

For phone testing through a single public entry point:

```bash
ngrok http https://localhost:5173
```

Use the ngrok HTTPS URL on the phone. In dev mode, the frontend now proxies same-origin `/api/*` requests to the gateway on `http://localhost:3000`, so the phone only needs one public URL.

The app requests camera access on launch and starts available motion sensors.
If the browser requires a tap for permissions, use **Enable navigation** or select
a destination under **Where to?** and tap **Go**. An active route offers voice
guidance and **End route**.
CV localization is on by default and starts after the camera and map are ready.
Open **Menu → CV diagnostics** for the analyzed frame with the matched area,
ranked reference photos and scores, rejected comparisons, route progress, and
snap confirmations. Expand **Frame diagnostics** for timings or **Reference catalog**
for the photos in the current search area. The panel includes an auto-snap switch.

The building model and graph overlays start hidden. Use **Show Model** and
**Show Graph** in the menu or Camera panel to display them. The graph switch also
controls the route line. The navigation arrow is available with either setting.
Floor/wall and object analysis are off by default. Enable them in **Menu → Camera**.
The app requests zoom 1 when supported. If the view is too wide, use the Camera
lens selector to choose the normal rear lens when the browser exposes it.
Browser zoom values and lens labels vary; verify the view and recalibrate the
horizontal FOV for the selected lens before relying on metric pose estimates.
Enabled floor analysis sends centered 640x480 JPEG frames at up to five frames per
second as base64 JSON to `POST /api/v1/cv/structural-lines`. Requests never overlap.

Up to three connected floor-wall boundaries and wall outlines are drawn over the live video. The panel also shows boundary confidence, camera pitch and roll, candidate counts, CV processing time, and full round-trip time. Stable high-confidence roll estimates are used as a bounded correction for the Three.js camera orientation. When the camera points more than 30 degrees down, wall-pose estimation pauses while floor and roll tracking continue.

The first OCR request can take longer while EasyOCR initializes and downloads model files to its local cache. Live structural-line tracking does not initialize or run EasyOCR.

## Optional object analysis

The earlier scene-analysis experiment is also available, disabled by default.
If its runtime and model were already prepared on this machine, no installation
is necessary. Otherwise run this explicit preparation command from the repo root:

```bash
cd apps/cv-service
.venv/bin/python prepare_scene_model.py --install
cd ../..
```

Preparation needs network access and installs the optional Ultralytics runtime
and YOLOE model. It preserves the base CPU torch and headless OpenCV dependencies.
The optional runtime/model use AGPL-3.0. Camera requests never download weights.

Enable `Object analysis` in Camera; it runs only with an active
camera. Cyan contours show predicted objects.
`Read text` in Camera optionally adds Tesseract OCR in pink; it is off by default.
The confidence slider and separate object/OCR timings are in Camera. Disable the
object switch to stop further requests and clear overlays. An inference already
running on the server may finish. Detections are diagnostic, not navigation fixes.

## Optional notes

- The old wall-pose catalog is disabled for the current model; floor tracking remains available.
- CV localization references are configured in `apps/cv-service/localization_references/catalog.json`.

- The client loads the building model from `apps/client/public/Floor 1__full_GRAPH_removed_fence.glb`, exported from `Floor 1__full_GRAPH_removed_fence.blend`.
- If you only want to demo the web UI, `npm run start:dev:all` is usually enough.
- Route query API through gateway: `POST /api/v1/position/route` from the frontend, or `POST http://localhost:3000/api/v1/position/route` directly, with `{ "startNode": "N101", "targetNode": "N201" }`.
- Structural-line API through gateway: `POST /api/v1/cv/structural-lines` from the frontend, or `POST http://localhost:3000/api/v1/cv/structural-lines` directly.
- OCR recalibration API through gateway: `POST /api/v1/cv/scan` from the frontend, or `POST http://localhost:3000/api/v1/cv/scan` directly, with task payload contract fields (`session_id`, `timestamp`, `estimated_position`, `image_payload`).
