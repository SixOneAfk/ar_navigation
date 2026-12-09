import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { ModelScene } from './components/ModelScene';
import { CameraPermissionPanel } from './components/CameraPermissionPanel';
import { MobileNavigation } from './components/MobileNavigation';
import { CompassWidget } from './components/CompassWidget';
import { GyroCamera } from './components/GyroCamera';
import { NavigationStatus } from './components/NavigationStatus';
import { NavigationTracker } from './components/NavigationTracker';
import { NavigationRouteLine } from './components/NavigationRouteLine';
import { NavigationArrow } from './components/NavigationArrow';
import { VirtualJoystick, type JoystickValue } from './components/VirtualJoystick';
import { useGyroscope } from './hooks/useGyroscope';
import { useCompass } from './hooks/useCompass';
import { useAcceleration } from './hooks/useAcceleration';
import { useEffect, useMemo, useRef, useState, type ElementRef } from 'react';
import * as THREE from 'three';
import { useNavigation } from './navigation/useNavigation';
import { useVoiceGuidance } from './hooks/useVoiceGuidance';
import type { GuidancePose } from './navigation/voiceGuidance';
import type { ModelSceneFrame } from './navigation/navigationData';
import { calculateRollBiasDeg } from './utils/cvRoll';
import {
  BUILDING_MODEL_NAME,
  BUILDING_MODEL_POSITION,
  BUILDING_MODEL_URL,
  WALL_POSE_ENABLED,
  WALL_POSE_PAUSED_MESSAGE,
} from './utils/modelAssets';
import { resolveCvLocalizationSnap } from './navigation/cvSnap';
import {
  parseWallReferenceCatalog,
  type CameraPoseSnapshot,
  type WallReference,
} from './utils/wallReferences';

const INITIAL_NAV_POSITION = { x: 0, y: 1.6, z: 3.5 };
const MODEL_PATH = BUILDING_MODEL_URL;
const DEFAULT_STEP_THRESHOLD = 1.15;
const DEFAULT_STEP_DEBOUNCE_MS = 350;
const DEFAULT_RAW_DEADBAND = 0.12;
const DEFAULT_STEP_STRIDE_METERS = 0.65;
const DEFAULT_VERTICAL_DEBUG_ENABLED = false;
const CV_ROLL_MIN_CONFIDENCE = 0.65;
const CV_ROLL_COOLDOWN_MS = 400;
const CV_ROLL_MAX_APPLY_STEP_DEG = 1.5;
const CV_ROLL_MIN_RESIDUAL_DEG = 0.25;
const CV_ROLL_MAX_BIAS_DEG = 12;
type MoveMode = 'off' | 'gyro' | 'buttons' | 'walk';
type PanelId = 'camera' | 'gyro' | 'accel' | 'calibration' | 'compass' | 'navigation' | 'cv' | null;

/**
 * CHANGE FROM INITIAL MAIN CLONE
 *
 * What changed:
 * - The original App only enabled orientation permission and camera rotation.
 * - The current App owns movement modes, joystick state, motion permission, and step data.
 *
 * Why:
 * - The AR client needed walking and manual navigation in addition to gyro rotation.
 *
 * Previous behavior:
 * - Gyro permission controlled only camera orientation.
 *
 * Current behavior:
 * - Sensor permission feeds gyro rotation and accelerometer step detection.
 * - Movement remains camera-relative and the GLB is kept at world scale.
 *
 * Impact:
 * - Affects movement modes, joystick movement, walking calibration, and camera position.
 * - Introduced by the frontend movement work in 4a4507d and later client commits.
 */

export default function App() {
  const [openPanel, setOpenPanel] = useState<PanelId>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stepThreshold, setStepThreshold] = useState(DEFAULT_STEP_THRESHOLD);
  const [stepDebounceMs, setStepDebounceMs] = useState(DEFAULT_STEP_DEBOUNCE_MS);
  const [rawDeadband, setRawDeadband] = useState(DEFAULT_RAW_DEADBAND);
  const [stepStrideMeters, setStepStrideMeters] = useState(DEFAULT_STEP_STRIDE_METERS);
  const [moveMode, setMoveMode] = useState<MoveMode>('walk');
  const [joystick, setJoystick] = useState<JoystickValue>({ x: 0, y: 0 });
  const [verticalAxis, setVerticalAxis] = useState(0);
  const [debugVerticalEnabled, setDebugVerticalEnabled] = useState(DEFAULT_VERTICAL_DEBUG_ENABLED);
  const [headingDegrees, setHeadingDegrees] = useState(0);
  const [modelFrame, setModelFrame] = useState<ModelSceneFrame | null>(null);
  const [modelVisible, setModelVisible] = useState(false);
  const [graphVisible, setGraphVisible] = useState(false);
  const navigation = useNavigation(modelFrame, INITIAL_NAV_POSITION.y);
  const voicePoseRef = useRef<GuidancePose | null>(null);
  const voiceGuidance = useVoiceGuidance({
    route: navigation.activeRoute,
    worldPoints: navigation.worldPoints,
    destinationName: navigation.availableDestinations.find(
      (destination) => destination.id === navigation.activeRoute?.destination,
    )?.name ?? null,
    routeMessage: navigation.routeMessage,
    poseRef: voicePoseRef,
  });
  const [horizonOffsetDeg, setHorizonOffsetDeg] = useState(0);
  const lastCvHorizonAppliedAtRef = useRef(0);
  const cameraPoseRef = useRef<CameraPoseSnapshot>({
    position: { ...INITIAL_NAV_POSITION },
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
  });
  const [wallReferences, setWallReferences] = useState<WallReference[]>([]);
  const [wallReferenceError, setWallReferenceError] = useState<string | null>(
    WALL_POSE_ENABLED ? null : WALL_POSE_PAUSED_MESSAGE,
  );
  const [snapPosition, setSnapPosition] = useState<{ x: number; y: number; z: number } | null>(null);
  const [snapFacingTarget, setSnapFacingTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const orbitControlsRef = useRef<ElementRef<typeof OrbitControls>>(null);
  const pendingLocalizationSnapRef = useRef(false);

  const accelConfig = useMemo(
    () => ({
      stepThreshold,
      stepDebounceMs,
      rawDeadband,
    }),
    [rawDeadband, stepDebounceMs, stepThreshold],
  );

  const {
    state: gyroState,
    orientationRef,
    headingRef,
    motionRef,
    requestPermission: requestGyroPermission,
  } = useGyroscope();
  const {
    state: compassState,
    headingRef: compassHeadingRef,
    requestPermission: requestCompassPermission,
  } = useCompass();
  const {
    state: accelState,
    sample: accelSample,
    stepCount,
    requestPermission: requestAccelPermission,
    stop: stopAcceleration,
    reset: resetAcceleration,
  } = useAcceleration(accelConfig);
  const gyroActive = gyroState === 'granted';
  const compassActive = compassState === 'granted';
  const cameraActive = moveMode === 'buttons' || (gyroActive && moveMode !== 'off');
  const sensorsReady = moveMode === 'buttons' || (gyroActive && (moveMode !== 'walk' || accelState === 'granted'));
  const sensorPermissionDenied = gyroState === 'denied' || (moveMode === 'walk' && accelState === 'denied');
  const sensorsUnsupported = gyroState === 'unsupported' || (moveMode === 'walk' && accelState === 'unsupported');
  const sensorsInsecure = gyroState === 'insecure' || (moveMode === 'walk' && accelState === 'insecure');
  const sensorsPending = gyroState === 'requesting' || compassState === 'requesting' || accelState === 'requesting';

  const requestSensorPermission = async () => {
    await Promise.all([
      !gyroActive && gyroState !== 'requesting' && requestGyroPermission(),
      !compassActive && compassState !== 'requesting' && requestCompassPermission(),
      accelState !== 'granted' && accelState !== 'requesting' && requestAccelPermission(),
    ]);
  };

  const autoStartSensors = useRef(() => {
    const orientation = window.DeviceOrientationEvent as (typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<string>;
    }) | undefined;
    const motion = window.DeviceMotionEvent as (typeof DeviceMotionEvent & {
      requestPermission?: () => Promise<string>;
    }) | undefined;
    // Explicit sensor permissions must start in a user gesture.
    if (!orientation?.requestPermission && !motion?.requestPermission) void requestGyroPermission();
    if (!orientation?.requestPermission) void requestCompassPermission();
    if (!motion?.requestPermission) void requestAccelPermission();
  });

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) autoStartSensors.current();
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setJoystick({ x: 0, y: 0 });
    setVerticalAxis(0);
  }, [moveMode]);
  useEffect(() => {
    let cancelled = false;

    if (!WALL_POSE_ENABLED) return;

    const loadWallReferences = async () => {
      try {
        const response = await fetch(
          `${import.meta.env.BASE_URL}wall_references.json`,
        );
        if (!response.ok) {
          throw new Error(
            `Wall catalog request failed with HTTP ${response.status}.`,
          );
        }
        const catalog = parseWallReferenceCatalog(await response.json());
        const expectedModel = BUILDING_MODEL_NAME;
        if (catalog.source_model !== expectedModel) {
          throw new Error(
            `Wall catalog belongs to ${catalog.source_model}, expected ${expectedModel}.`,
          );
        }
        if (!cancelled) {
          setWallReferences(catalog.walls);
          setWallReferenceError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setWallReferences([]);
          setWallReferenceError(
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    };

    void loadWallReferences();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!navigation.initialPosition) return;
    cameraPoseRef.current.position = {
      x: navigation.initialPosition.x,
      y: navigation.initialPosition.y,
      z: navigation.initialPosition.z,
    };
  }, [navigation.initialPosition]);

  const format = (value: number) => value.toFixed(3);
  // Picking a panel closes the menu list, so only one overlay covers the view.
  const togglePanel = (panel: Exclude<PanelId, null>) => {
    setOpenPanel((current) => (current === panel ? null : panel));
    setMenuOpen(false);
  };
  const closePanel = () => setOpenPanel(null);
  const toggleMenu = () => {
    if (openPanel) {
      setOpenPanel(null);
      setMenuOpen(true);
      return;
    }
    setMenuOpen((current) => !current);
  };
  const navigationStatusProps = {
    buildingName: navigation.buildingName,
    currentPointId: navigation.currentPointId,
    debugSnapshot: navigation.debugSnapshot,
    debugEnabled: navigation.debugEnabled,
    loadError: navigation.loadError,
    alignmentWarning: navigation.alignmentWarning,
    navigationPoints: navigation.navigationPoints,
    availableDestinations: navigation.availableDestinations,
    destinationId: navigation.destinationId,
    activeRoute: navigation.activeRoute,
    routeMessage: navigation.routeMessage,
    onNavigate: navigation.navigateTo,
    onCancelNavigation: navigation.cancelNavigation,
    headingDegrees,
    voiceGuidance,
  };

  const applyCvHorizonCorrection = ({
    cameraRollDeg,
    confidence,
  }: {
    cameraRollDeg: number;
    confidence: number;
  }) => {
    if (!gyroActive) return;
    if (!Number.isFinite(cameraRollDeg) || !Number.isFinite(confidence)) return;
    if (confidence < CV_ROLL_MIN_CONFIDENCE) return;

    const screenAngleDeg = window.screen.orientation?.angle ?? 0;
    if (Math.abs(screenAngleDeg) % 180 === 90) return;

    const rawRollDeg = orientationRef.current?.gamma;
    if (typeof rawRollDeg !== 'number' || !Number.isFinite(rawRollDeg)) return;

    const targetOffsetDeg = calculateRollBiasDeg(rawRollDeg, cameraRollDeg);
    if (Math.abs(targetOffsetDeg) > CV_ROLL_MAX_BIAS_DEG) return;

    const residualDeg = targetOffsetDeg - horizonOffsetDeg;
    if (Math.abs(residualDeg) < CV_ROLL_MIN_RESIDUAL_DEG) return;

    const now = Date.now();
    if (now - lastCvHorizonAppliedAtRef.current < CV_ROLL_COOLDOWN_MS) {
      return;
    }

    const weightedStepDeg = Math.max(
      -CV_ROLL_MAX_APPLY_STEP_DEG,
      Math.min(CV_ROLL_MAX_APPLY_STEP_DEG, residualDeg * confidence),
    );
    setHorizonOffsetDeg((previous) => Math.max(
      -CV_ROLL_MAX_BIAS_DEG,
      Math.min(CV_ROLL_MAX_BIAS_DEG, previous + weightedStepDeg),
    ));
    lastCvHorizonAppliedAtRef.current = now;
  };

  const handleLocalizationConfirmed = (reference: { id: string; pointId: string; facingTarget: string | null }) => {
    const { position, facingTarget: target } = resolveCvLocalizationSnap(reference, navigation.worldPoints);
    pendingLocalizationSnapRef.current = true;
    setSnapPosition({ x: position.x, y: position.y, z: position.z });
    setSnapFacingTarget(target ? { x: target.x, y: target.y, z: target.z } : null);
    cameraPoseRef.current.position = { x: position.x, y: position.y, z: position.z };
    navigation.observePlayerPosition(new THREE.Vector3(position.x, position.y, position.z), true);
    if (target) {
      setHeadingDegrees((Math.atan2(target.x - position.x, position.z - target.z) * 180 / Math.PI + 360) % 360);
    }
  };

  return (
    <div className="app-shell">
      <CameraPermissionPanel
        autoStart
        isOpen={openPanel === 'camera'}
        diagnosticsOpen={openPanel === 'cv'}
        activeRoute={navigation.activeRoute}
        renderControls={(camera) => (
          <MobileNavigation camera={camera} navigation={navigation} voice={voiceGuidance}
            visible={!openPanel && !menuOpen}
            sensorsReady={sensorsReady}
            sensorsPending={sensorsPending}
            sensorMessage={sensorPermissionDenied ? 'Allow motion access in your browser settings, then try again.'
              : sensorsInsecure ? 'Open the app in a secure browser context to use motion sensors.'
              : sensorsUnsupported ? 'Motion sensors are unavailable. Use Buttons in Menu → Gyro.'
              : 'Enable motion sensors for walking guidance.'}
            requestSensors={() => void requestSensorPermission()} />
        )}
        onClose={() => setOpenPanel(null)}
        orientationRef={orientationRef}
        orientationActive={gyroActive}
        onHorizonCorrectionResolved={applyCvHorizonCorrection}
        modelFrame={modelFrame}
        cameraPoseRef={cameraPoseRef}
        wallReferences={wallReferences}
        wallReferenceError={wallReferenceError}
        modelVisible={modelVisible}
        onModelVisibilityChange={setModelVisible}
        graphVisible={graphVisible}
        onGraphVisibilityChange={setGraphVisible}
        localizationGraph={navigation.graph}
        localizationPointId={navigation.routingPointId}
        onLocalizationConfirmed={handleLocalizationConfirmed}
      />


      <div className="control-dock primary-dock">
        <button
          type="button"
          className="control-dock__btn"
          data-active={menuOpen}
          aria-expanded={menuOpen}
          onClick={toggleMenu}
        >
          Menu
        </button>
        {menuOpen && (
          <div className="control-dock__submenu" role="group" aria-label="Main controls menu">
            <span className="control-dock__submenu-title">Navigation</span>
            <button type="button" className="control-dock__btn control-dock__submenu-btn"
              onClick={() => togglePanel('cv')}>
              CV diagnostics
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn"
              onClick={() => togglePanel('navigation')}>
              Route details
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn" data-active={openPanel === 'camera'}
              onClick={() => togglePanel('camera')}>
              Camera
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn" data-active={openPanel === 'gyro'}
              onClick={() => togglePanel('gyro')}>
              Gyro
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn" data-active={openPanel === 'accel'}
              onClick={() => togglePanel('accel')}>
              Motion
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn" data-active={openPanel === 'calibration'}
              onClick={() => togglePanel('calibration')}>
              Tune
            </button>
            <button type="button" className="control-dock__btn control-dock__submenu-btn" data-active={openPanel === 'compass'}
              onClick={() => togglePanel('compass')}>
              Compass
            </button>

            <span className="control-dock__submenu-title">View</span>
            <button
              type="button"
              className="control-dock__btn control-dock__submenu-btn"
              data-active={!modelVisible}
              onClick={() => setModelVisible((current) => !current)}
            >
              {modelVisible ? 'Hide Model' : 'Show Model'}
            </button>
            <button
              type="button"
              className="control-dock__btn control-dock__submenu-btn"
              data-active={!graphVisible}
              onClick={() => setGraphVisible((current) => !current)}
            >
              {graphVisible ? 'Hide Graph' : 'Show Graph'}
            </button>
          </div>
        )}
      </div>

      {openPanel === 'compass' && (
        <CompassWidget
          headingRef={headingRef}
          compassHeadingRef={compassHeadingRef}
          orientationRef={orientationRef}
          enabled={compassActive}
          horizonOffsetDeg={horizonOffsetDeg}
          onCalibrateHorizon={(currentRollDeg) => setHorizonOffsetDeg(currentRollDeg)}
          onResetHorizon={() => setHorizonOffsetDeg(0)}
          activeRoute={navigation.activeRoute}
          currentPointId={navigation.currentPointId}
          onClose={closePanel}
        />
      )}

      {openPanel === 'navigation' && (
        <NavigationStatus
          {...navigationStatusProps}
          isOpen
          collapsible={false}
          onClose={closePanel}
        />
      )}

      {openPanel === 'gyro' && (
        <div className="gyro-panel">
          <h2 className="gyro-panel__title">Gyroscope</h2>
          <NavigationStatus
            {...navigationStatusProps}
            className="navigation-status navigation-status--inline"
            isOpen
            collapsible={false}
          />
          <button
            type="button"
            className="panel-close-btn"
            onClick={() => setOpenPanel(null)}
            aria-label="Close gyroscope panel"
          >
            Close
          </button>

          <div className="gyro-panel__actions">
            <button
              type="button"
              className="gyro-panel__btn"
              onClick={requestSensorPermission}
                disabled={sensorsPending}
            >
                {sensorsPending ? 'Requesting…' : 'Enable Sensors (Gyro + Compass + Motion)'}
            </button>
          </div>

          <div className="gyro-panel__actions" aria-label="Movement mode">
            {(['off', 'gyro', 'walk', 'buttons'] as MoveMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className="gyro-panel__btn"
                data-active={moveMode === mode}
                onClick={() => setMoveMode(mode)}
              >
                {mode === 'off' ? 'Move Off' : mode === 'gyro' ? 'Gyro Move' : mode === 'walk' ? 'Walk Forward' : 'Buttons'}
              </button>
            ))}
          </div>

          {moveMode === 'buttons' && (
            <div className="gyro-panel__joystick-area">
              <VirtualJoystick
                value={joystick}
                onChange={setJoystick}
                onRelease={() => setJoystick({ x: 0, y: 0 })}
              />
              <span className="gyro-panel__joystick-readout">
                X {joystick.x.toFixed(2)} / Y {joystick.y.toFixed(2)}
              </span>

              <label className="gyro-panel__toggle" htmlFor="debug-vertical-toggle">
                <input
                  id="debug-vertical-toggle"
                  type="checkbox"
                  checked={debugVerticalEnabled}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setDebugVerticalEnabled(next);
                    if (!next) {
                      setVerticalAxis(0);
                    }
                  }}
                />
                Enable debug up/down
              </label>

              {debugVerticalEnabled && (
                <div className="gyro-panel__vertical-controls" aria-label="Vertical movement controls">
                  <button
                    type="button"
                    className="gyro-panel__btn gyro-panel__btn--secondary"
                    onPointerDown={() => setVerticalAxis(1)}
                    onPointerUp={() => setVerticalAxis(0)}
                    onPointerLeave={() => setVerticalAxis(0)}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    className="gyro-panel__btn gyro-panel__btn--secondary"
                    onPointerDown={() => setVerticalAxis(-1)}
                    onPointerUp={() => setVerticalAxis(0)}
                    onPointerLeave={() => setVerticalAxis(0)}
                  >
                    Down
                  </button>
                </div>
              )}
            </div>
          )}

          <p className="gyro-panel__status" data-state={gyroState}>
            {gyroState === 'idle' && 'Gyroscope not active.'}
            {gyroState === 'requesting' && 'Waiting for permission…'}
            {gyroState === 'granted' && 'Gyroscope active.'}
            {gyroState === 'denied' && 'Permission denied. Allow motion/orientation sensors in browser settings.'}
            {gyroState === 'insecure' && 'Gyroscope requires HTTPS or localhost. Open the app from a secure origin.'}
            {gyroState === 'unsupported' && 'DeviceOrientationEvent not supported on this device.'}
          </p>
          <p className="gyro-panel__status" data-state={compassState}>
            {compassState === 'idle' && 'Compass not active.'}
            {compassState === 'requesting' && 'Compass permission pending…'}
            {compassState === 'granted' && 'Compass active (north from real compass data when available).'}
            {compassState === 'denied' && 'Compass denied. Browser may allow only relative gyro data.'}
            {compassState === 'insecure' && 'Compass requires HTTPS or localhost.'}
            {compassState === 'unsupported' && 'Compass data unavailable in this browser/device.'}
          </p>
        </div>
      )}

      {openPanel === 'accel' && (
      <div className="accel-panel">
        <h2 className="accel-panel__title">Acceleration Sensor</h2>
        <button
          type="button"
          className="panel-close-btn"
          onClick={() => setOpenPanel(null)}
          aria-label="Close acceleration panel"
        >
          Close
        </button>

        <div className="accel-panel__actions">
          <button
            type="button"
            className="accel-panel__btn"
            onClick={requestAccelPermission}
            disabled={accelState === 'requesting' || accelState === 'granted'}
          >
            {accelState === 'requesting' ? 'Requesting…' : 'Enable Acceleration'}
          </button>

          <button
            type="button"
            className="accel-panel__btn accel-panel__btn--secondary"
            onClick={stopAcceleration}
            disabled={accelState !== 'granted'}
          >
            Stop
          </button>

          <button
            type="button"
            className="accel-panel__btn accel-panel__btn--secondary"
            onClick={resetAcceleration}
          >
            Reset XYZ
          </button>
        </div>

        <div className="accel-readout" aria-live="polite">
          <div className="accel-readout__row">
            <span>Raw m/s²</span>
            <span>X {format(accelSample.raw.x)}</span>
            <span>Y {format(accelSample.raw.y)}</span>
            <span>Z {format(accelSample.raw.z)}</span>
          </div>
          <div className="accel-readout__row">
            <span>Velocity</span>
            <span>X {format(accelSample.velocity.x)}</span>
            <span>Y {format(accelSample.velocity.y)}</span>
            <span>Z {format(accelSample.velocity.z)}</span>
          </div>
          <div className="accel-readout__row">
            <span>Position</span>
            <span>X {format(accelSample.position.x)}</span>
            <span>Y {format(accelSample.position.y)}</span>
            <span>Z {format(accelSample.position.z)}</span>
          </div>
          <div className="accel-readout__row">
            <span>PDR</span>
            <span>Vert {format(accelSample.verticalAcceleration)}</span>
            <span>Steps {stepCount}</span>
              <span>Debounce {stepDebounceMs}ms</span>
          </div>
        </div>

        <p className="accel-panel__status" data-state={accelState}>
          {accelState === 'idle' && 'Acceleration sensor is not active.'}
          {accelState === 'requesting' && 'Waiting for permission…'}
          {accelState === 'granted' && 'Sensor active. Logging devicemotion and updating XYZ coordinates.'}
          {accelState === 'denied' && 'Permission denied. Allow motion sensors in browser settings.'}
          {accelState === 'insecure' && 'Motion sensors require HTTPS or localhost.'}
          {accelState === 'unsupported' && 'DeviceMotionEvent not supported on this device.'}
        </p>
      </div>
      )}

      {openPanel === 'calibration' && (
      <div className="calibration-panel">
        <h2 className="calibration-panel__title">Movement Calibration</h2>
        <button
          type="button"
          className="panel-close-btn"
          onClick={() => setOpenPanel(null)}
          aria-label="Close calibration panel"
        >
          Close
        </button>
        <p className="calibration-panel__text">
          Tune sensitivity while walking. Lower threshold means easier step detection.
        </p>

        <label className="calibration-control" htmlFor="step-threshold">
          <span>Step threshold: {stepThreshold.toFixed(2)}</span>
          <input
            id="step-threshold"
            type="range"
            min={0.2}
            max={2.5}
            step={0.01}
            value={stepThreshold}
            onChange={(event) => setStepThreshold(Number(event.target.value))}
          />
        </label>

        <label className="calibration-control" htmlFor="step-debounce">
          <span>Step debounce (ms): {stepDebounceMs}</span>
          <input
            id="step-debounce"
            type="range"
            min={120}
            max={800}
            step={10}
            value={stepDebounceMs}
            onChange={(event) => setStepDebounceMs(Number(event.target.value))}
          />
        </label>

        <label className="calibration-control" htmlFor="raw-deadband">
          <span>Raw deadband: {rawDeadband.toFixed(2)}</span>
          <input
            id="raw-deadband"
            type="range"
            min={0}
            max={0.5}
            step={0.01}
            value={rawDeadband}
            onChange={(event) => setRawDeadband(Number(event.target.value))}
          />
        </label>

        <label className="calibration-control" htmlFor="step-stride">
          <span>Step stride (m): {stepStrideMeters.toFixed(2)}</span>
          <input
            id="step-stride"
            type="range"
            min={0.2}
            max={1.4}
            step={0.01}
            value={stepStrideMeters}
            onChange={(event) => setStepStrideMeters(Number(event.target.value))}
          />
        </label>

        <button
          type="button"
          className="calibration-panel__btn"
          onClick={() => {
            setStepThreshold(DEFAULT_STEP_THRESHOLD);
            setStepDebounceMs(DEFAULT_STEP_DEBOUNCE_MS);
            setRawDeadband(DEFAULT_RAW_DEADBAND);
            setStepStrideMeters(DEFAULT_STEP_STRIDE_METERS);
          }}
        >
          Reset Calibration
        </button>
      </div>
      )}

      {/* ── 3-D Scene ── */}
      <Canvas
        className="ar-canvas"
        gl={{ alpha: true }}
        camera={{ position: [INITIAL_NAV_POSITION.x, INITIAL_NAV_POSITION.y, INITIAL_NAV_POSITION.z], fov: 60 }}
        shadows
      >
        <ambientLight intensity={0.6} />
        <directionalLight castShadow position={[8, 12, 8]} intensity={1.2} />

        <ModelScene
          modelPath={MODEL_PATH}
          enableModel
          graphVisible={graphVisible}
          position={BUILDING_MODEL_POSITION}
          onModelFrame={setModelFrame}
          visible={modelVisible}
        />

        <NavigationTracker
          initialPosition={navigation.initialPosition}
          points={navigation.worldPoints}
          onPlayerPosition={navigation.observePlayerPosition}
          onPlayerHeading={setHeadingDegrees}
          poseRef={voicePoseRef}
        />

        {graphVisible && <NavigationRouteLine route={navigation.activeRoute} points={navigation.worldPoints} />}

        <NavigationArrow
          route={navigation.activeRoute}
          currentPointId={navigation.currentPointId}
          points={navigation.worldPoints}
          headingDegrees={headingDegrees}
          debugEnabled={navigation.debugEnabled}
        />

        {/* Gyro rotation applied inside the Canvas each frame */}
        <GyroCamera
          orientationRef={orientationRef}
          headingRef={headingRef}
          motionRef={motionRef}
          active={cameraActive}
          moveMode={moveMode}
          joystick={joystick}
          stepCount={stepCount}
          stepStrideMeters={stepStrideMeters}
          verticalAxis={verticalAxis}
          debugVerticalEnabled={debugVerticalEnabled}
          horizonOffsetDeg={horizonOffsetDeg}
          snapPosition={snapPosition}
          snapFacingTarget={snapFacingTarget}
          onSnapApplied={(camera) => {
            if (!pendingLocalizationSnapRef.current) return;
            pendingLocalizationSnapRef.current = false;
            const controls = orbitControlsRef.current;
            if (controls) {
              const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
              controls.target.copy(camera.position).add(forward);
              controls.update();
            }
          }}
          sensitivity={1}
          onPoseChange={(pose) => { cameraPoseRef.current = pose; }}
        />

        {/* OrbitControls only when gyro is off (mouse/touch drag on desktop) */}
        {!cameraActive && <OrbitControls ref={orbitControlsRef} target={[0, 1.2, 0]} />}
      </Canvas>
    </div>
  );
}
