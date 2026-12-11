# Copilot instructions

## Architecture

- This repository contains a React/TypeScript PWA, two NestJS services, a Python CV service, and a separate Java positioning prototype.
- Runtime flow: browser client -> NestJS gateway (`:3000`) -> core backend HTTP (`:3001`) for routes and gRPC (`:50051`) for position estimation; the gateway forwards CV requests to FastAPI (`:8000`).
- The client loads the building model and navigation graph from its public assets. Python handles image/CV processing. The Java 17 code under `src/main/java` is not currently connected to the PWA or service request path; do not assume changes there affect runtime behavior.
- Development endpoints and setup notes: `QUICK_START.md` and `architecture.md`.

## Folder map

- `apps/client/src/`: PWA entry point, UI, hooks, and utilities.
  - `components/`: React UI, Three.js rendering (`ModelScene`, route line/arrow), camera overlays, and controls.
  - `hooks/`: device sensors and camera/CV flows.
  - `navigation/`: client navigation data, graph/path utilities, and `useNavigation`.
  - `public/`: building model and `building_navigation.json`.
- `apps/gateway/src/modules/`: REST API controllers/DTOs and forwarding; `cv/`, `position/`, and `wifi/`.
- `apps/core-backend/src/modules/`: route graph (`graph/`), gRPC positioning, database, and trilateration.
- `apps/cv-service/`: FastAPI endpoints, image/CV processing, and pytest tests.
- `proto/positioning.proto`: shared positioning gRPC contract.
- `src/main/java/com/example/indoorpositioning/`: standalone Java sensor/positioning and OpenCV prototype; Maven config is root `pom.xml`.
- `backend/`: Python graph-router prototype and its tests; the live route service is the NestJS core backend.

## Build, run, and test

Run commands from the repository root unless a working directory is shown. Install Node dependencies separately:

```bash
npm install --prefix apps/client
npm install --prefix apps/gateway
npm install --prefix apps/core-backend
```

- Full client + Nest services: `npm run start:dev:all`
- Full stack including CV: `npm run start:dev:all:with-cv`
- Individual services: `npm --prefix apps/client run dev -- --host`; `npm --prefix apps/gateway run start:dev`; `npm --prefix apps/core-backend run start:dev`
- Client: `npm --prefix apps/client run build`; `npm --prefix apps/client run lint`. Tests: from `apps/client`, run `npx vitest run --config ../../vitest.config.ts`.
- Gateway or core backend: from that app directory run `npm run build`, `npm test`, or `npm run test:e2e`.
- CV service setup: `npm run setup:cv-service`; run it with `npm run start:cv`. Tests: activate its `.venv`, change to `apps/cv-service`, then run `python -m pytest -v`.
- Java 17: from the root run `mvn test` or `mvn package`. The project has no `src/test` suite currently.
- Root multi-service scripts use Bash syntax; run them from Bash/WSL. Individual npm and Maven commands can be run in their usual environments.

## Coding and API conventions

- TypeScript: keep the client type-safe. Its app tsconfig enables `strict`, `noUnusedLocals`, `noUnusedParameters`, and `noFallthroughCasesInSwitch`; follow the local ESLint rules. Nest services use their package scripts for build, lint, formatting, and Jest tests.
- Python: use type annotations and Pydantic request/response models for FastAPI boundaries; follow the existing PEP 8-style formatting and pytest conventions. Keep dependency changes in the relevant `requirements*.txt`.
- API contracts are shared behavior: preserve endpoint paths, field names, casing, and meanings. Keep frontend request types/callers, gateway DTOs/forwarding, and FastAPI models in sync when changing a contract.
- CV payloads use JSON with `image_payload` as base64. The recalibration/scan contract requires `session_id`, integer `timestamp`, `estimated_position` (`x`, `y`, `floor`), and `image_payload`; `device_heading` is optional. Do not silently rename snake_case CV fields.
- The client calls relative `/api/...` URLs; Vite proxies them to the gateway in development. Route requests use `{ "startNode": "...", "targetNode": "..." }`. Keep gRPC changes aligned with `proto/positioning.proto` and both Nest gRPC endpoints.
- Add or update focused tests for behavior or contract changes in the affected stack.
