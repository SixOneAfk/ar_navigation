import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  cameraPitchFromDeviceOrientation,
  captureJpegFrame,
  CV_FRAME_HEIGHT,
  STRUCTURAL_FRAME_INTERVAL_MS,
  CV_FRAME_WIDTH,
  type StructuralLinesResult,
  sendStructuralLineFrame,
} from '../utils/cvFrame';
import { StructuralLineOverlay } from './StructuralLineOverlay';
import { SceneAnalysisOverlay } from './SceneAnalysisOverlay';
import { CvAnalysisControls } from './CvAnalysisControls';
import { CvDiagnostics } from './CvDiagnostics';
import { useSceneAnalysis } from '../hooks/useSceneAnalysis';
import { useCvLocalization } from '../hooks/useCvLocalization';
import type { NavigationGraph, NavigationPath } from '../navigation/graph';
import type { ModelSceneFrame } from '../navigation/navigationData';
import {
  selectWallReference,
  type CameraPoseSnapshot,
  type WallReference,
} from '../utils/wallReferences';

type CameraState =
  | 'idle'
  | 'requesting'
  | 'granted'
  | 'denied'
  | 'unsupported'
  | 'insecure'
  | 'unavailable'
  | 'error';
type ScanState = 'idle' | 'sending' | 'success' | 'error';
export type CameraControls = {
  state: CameraState;
  message: string;
  start: () => void;
  snapState: 'off' | 'waiting' | 'searching' | 'localized' | 'error';
};
const MIN_ROLL_CONFIDENCE = 0.65;
type ZoomCapability = MediaTrackCapabilities & { zoom?: { min: number; max: number } };
type ZoomConstraints = MediaTrackConstraintSet & { zoom: number };

function poseFailureMessage(reason: string | null | undefined): string {
  switch (reason) {
    case 'wall_outline_not_detected':
      return 'Keep the complete wall visible, including its top and both sides.';
    case 'wall_detection_skipped_phone_tilt':
      return 'Wall pose paused while the camera points more than 30 degrees down.';
    case 'wall_reference_not_selected':
      return 'No model wall matches the current navigation view.';
    case 'camera_intrinsics_not_available':
      return 'Camera calibration is unavailable.';
    case 'estimated_position_not_available':
      return 'The navigation position is unavailable.';
    case 'wall_reference_requires_four_corners':
      return 'The selected model wall has incomplete geometry.';
    case 'wall_reference_is_not_planar':
      return 'The selected model wall is not planar.';
    case 'pose_solution_behind_camera':
    case 'pose_solution_not_found':
    case 'pose_solver_failed':
      return 'No physically valid camera position was found.';
    default:
      return reason
        ? reason.split('_').join(' ')
        : 'Waiting for a complete wall outline.';
  }
}

type CameraPermissionPanelProps = {
  isOpen: boolean;
  onClose: () => void;
  autoStart?: boolean;
  orientationRef?: RefObject<{ beta: number; gamma: number }>;
  orientationActive?: boolean;
  onHorizonCorrectionResolved?: (payload: {
    cameraRollDeg: number;
    confidence: number;
  }) => void;
  modelFrame?: ModelSceneFrame | null;
  cameraPoseRef?: RefObject<CameraPoseSnapshot>;
  wallReferences?: WallReference[];
  wallReferenceError?: string | null;
  modelVisible?: boolean;
  onModelVisibilityChange?: (visible: boolean) => void;
  graphVisible?: boolean;
  onGraphVisibilityChange?: (visible: boolean) => void;
  localizationGraph?: NavigationGraph | null;
  localizationPointId?: string | null;
  onLocalizationConfirmed?: (reference: { id: string; pointId: string; facingTarget: string | null }) => void;
  diagnosticsOpen?: boolean;
  activeRoute?: NavigationPath | null;
  renderControls?: (camera: CameraControls) => ReactNode;
};

export function CameraPermissionPanel({
  isOpen,
  onClose,
  autoStart = false,
  orientationRef,
  orientationActive = false,
  onHorizonCorrectionResolved,
  modelFrame,
  cameraPoseRef,
  wallReferences = [],
  wallReferenceError = null,
  modelVisible = true,
  onModelVisibilityChange,
  graphVisible = true,
  onGraphVisibilityChange,
  localizationGraph = null,
  localizationPointId = null,
  onLocalizationConfirmed = () => {},
  diagnosticsOpen = false,
  activeRoute = null,
  renderControls,
}: CameraPermissionPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestingRef = useRef(false);
  const mountedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const captureTimerRef = useRef<number | null>(null);
  const scanInFlightRef = useRef(false);
  const structuralEnabledRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef(`camera-${Date.now()}`);
  const sequenceNumberRef = useRef(0);
  const rollSamplesRef = useRef<
    Array<{ value: number; confidence: number; timestamp: number }>
  >([]);

  const [cameraState, setCameraState] = useState<CameraState>('idle');
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraDeviceId, setCameraDeviceId] = useState('');
  const [cameraNotice, setCameraNotice] = useState('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [scanState, setScanState] = useState<ScanState>('idle');
  const [structuralResult, setStructuralResult] =
    useState<StructuralLinesResult | null>(null);
  const [framesProcessed, setFramesProcessed] = useState(0);
  const [processingTimeMs, setProcessingTimeMs] = useState<number | null>(null);
  const [horizontalFovDeg, setHorizontalFovDeg] = useState(60);
  const [structuralEnabled, setStructuralEnabled] = useState(false);
  const [sceneEnabled, setSceneEnabled] = useState(false);
  const [sceneConfidence, setSceneConfidence] = useState(0.25);
  const [sceneTextEnabled, setSceneTextEnabled] = useState(false);
  const [localizationEnabled, setLocalizationEnabled] = useState(true);
  const localization = useCvLocalization(
    videoRef, localizationEnabled && cameraState === 'granted' && Boolean(localizationGraph),
    localizationGraph, localizationPointId, onLocalizationConfirmed,
  );
  const scene = useSceneAnalysis(
    videoRef, canvasRef, sceneEnabled && cameraState === 'granted',
    sceneConfidence, sceneTextEnabled,
  );
  const setFloorAnalysis = (enabled: boolean) => {
    structuralEnabledRef.current = enabled;
    setStructuralEnabled(enabled);
  };
  const structuralFrameRef = useRef(captureAndSendFrame);
  structuralFrameRef.current = captureAndSendFrame;

  const diagnosticPose = structuralResult?.pose_estimate ?? null;
  const navigationPosition = diagnosticPose
    ? {
        x: diagnosticPose.position.x - diagnosticPose.delta.x,
        y: diagnosticPose.position.y - diagnosticPose.delta.y,
        z: diagnosticPose.position.z - diagnosticPose.delta.z,
      }
    : null;
  const floorBoundaryCount = structuralResult?.floor_boundaries?.length
    ?? (structuralResult?.floor_boundary ? 1 : 0);
  const wallOutlineCount = structuralResult?.wall_outlines?.length
    ?? (structuralResult?.wall_outline ? 1 : 0);

  const stopMediaStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopFrameCapture = useCallback(() => {
    if (captureTimerRef.current !== null) {
      window.clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
    }

    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    scanInFlightRef.current = false;
    rollSamplesRef.current = [];
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopFrameCapture();
      stopMediaStream();
    };
  }, [stopFrameCapture, stopMediaStream]);

  useEffect(() => {
    if (cameraState === 'granted' && structuralEnabled) {
      startFrameCapture();
    } else {
      stopFrameCapture();
      setStructuralResult(null);
      setScanState('idle');
      setFramesProcessed(0);
      setProcessingTimeMs(null);
    }
    return stopFrameCapture;
    // Camera capture reads live refs; settings must not restart it every render.
  }, [cameraState, structuralEnabled, stopFrameCapture]);

  function resolveStableRoll(result: StructuralLinesResult) {
    const value = result.camera_roll_deg;
    const confidence = result.roll_confidence;
    const now = performance.now();
    rollSamplesRef.current = rollSamplesRef.current.filter(
      (sample) => now - sample.timestamp <= 1200,
    );

    if (
      typeof value !== 'number'
      || !Number.isFinite(value)
      || confidence < MIN_ROLL_CONFIDENCE
    ) {
      rollSamplesRef.current = [];
      return;
    }

    rollSamplesRef.current.push({ value, confidence, timestamp: now });
    rollSamplesRef.current = rollSamplesRef.current.slice(-5);
    if (rollSamplesRef.current.length < 3) {
      return;
    }

    const values = rollSamplesRef.current.map((sample) => sample.value);
    if (Math.max(...values) - Math.min(...values) > 3) {
      rollSamplesRef.current = rollSamplesRef.current.slice(-1);
      return;
    }

    const totalWeight = rollSamplesRef.current.reduce(
      (sum, sample) => sum + sample.confidence,
      0,
    );
    const cameraRollDeg = rollSamplesRef.current.reduce(
      (sum, sample) => sum + (sample.value * sample.confidence),
      0,
    ) / totalWeight;
    const stableConfidence = totalWeight / rollSamplesRef.current.length;
    onHorizonCorrectionResolved?.({
      cameraRollDeg,
      confidence: stableConfidence,
    });
  }

  async function submitStructuralFrame(imagePayload: string) {
    if (scanInFlightRef.current || !structuralEnabledRef.current) {
      return;
    }

    scanInFlightRef.current = true;
    const sequenceNumber = sequenceNumberRef.current + 1;
    sequenceNumberRef.current = sequenceNumber;
    if (sequenceNumber === 1) {
      setScanState('sending');
    }
    const startedAt = performance.now();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    try {
      const cameraPose = cameraPoseRef?.current;
      const orientation = orientationActive ? orientationRef?.current : undefined;
      const devicePitchDeg = orientation
        ? cameraPitchFromDeviceOrientation(
          orientation.beta,
          window.screen.orientation?.angle ?? 0,
        )
        : undefined;
      const selectedWall = modelFrame && cameraPose
        ? selectWallReference(wallReferences, modelFrame, cameraPose)
        : null;
      const response = await sendStructuralLineFrame(
        imagePayload,
        sessionIdRef.current,
        sequenceNumber,
        {
          deviceRollDeg: orientation?.gamma,
          devicePitchDeg,
          estimatedPosition: cameraPose?.position,
          wallReference: selectedWall
            ? {
              id: selectedWall.id,
              corners: selectedWall.corners,
            }
            : undefined,
          referenceConfidence: selectedWall?.confidence,
          horizontalFovDeg,
          intrinsicsConfidence: 0.35,
        },
        abortController.signal,
      );
      if (abortController.signal.aborted || !structuralEnabledRef.current) return;
      setStructuralResult(response.structuralLines);
      resolveStableRoll(response.structuralLines);
      setFramesProcessed((current) => current + 1);
      setProcessingTimeMs(Math.round(performance.now() - startedAt));
      setScanState('success');
      setErrorMessage('');
    } catch (error) {
      if (abortController.signal.aborted) return;
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      setScanState('error');
      setErrorMessage(
        error instanceof Error ? error.message : 'Structural line scan failed',
      );
    } finally {
      if (abortControllerRef.current === abortController) {
        abortControllerRef.current = null;
      }
      if (abortControllerRef.current === null) scanInFlightRef.current = false;
    }
  }

  async function captureAndSendFrame() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || scanInFlightRef.current || !structuralEnabledRef.current) {
      return;
    }

    let imagePayload: string | null;
    try {
      imagePayload = captureJpegFrame(video, canvas);
    } catch (error) {
      setScanState('error');
      setErrorMessage(
        error instanceof Error ? error.message : 'Frame capture failed',
      );
      return;
    }

    if (!imagePayload) {
      return;
    }

    await submitStructuralFrame(imagePayload);
  }

  function startFrameCapture() {
    stopFrameCapture();
    void structuralFrameRef.current();
    captureTimerRef.current = window.setInterval(() => {
      void structuralFrameRef.current();
    }, STRUCTURAL_FRAME_INTERVAL_MS);
  }

  const requestCamera = useCallback(async (deviceId?: string) => {
    if (requestingRef.current || (streamRef.current && !deviceId)) return;
    if (!window.isSecureContext) {
      setCameraState('insecure');
      setErrorMessage('');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraState('unsupported');
      return;
    }

    requestingRef.current = true;
    setCameraState('requesting');
    setStructuralResult(null);
    sequenceNumberRef.current = 0;
    rollSamplesRef.current = [];
    setFramesProcessed(0);
    setProcessingTimeMs(null);
    setErrorMessage('');
    setCameraNotice('');

    if (deviceId) {
      stopFrameCapture();
      stopMediaStream();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
          width: { ideal: CV_FRAME_WIDTH },
          height: { ideal: CV_FRAME_HEIGHT },
        },
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const actualDeviceId = track?.getSettings().deviceId;
      setCameraDeviceId(actualDeviceId ?? deviceId ?? '');
      const zoom = (track?.getCapabilities?.() as ZoomCapability | undefined)?.zoom;
      if (track && zoom && zoom.min <= 1 && zoom.max >= 1) {
        try {
          await track.applyConstraints({ advanced: [{ zoom: 1 } as ZoomConstraints] });
        } catch (error) {
          console.warn('Could not set camera zoom to 1x:', error);
          setCameraNotice('Could not set camera zoom to 1x. Select another rear camera if available.');
        }
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if (!mountedRef.current) return;
      setCameraState('granted');
      if (navigator.mediaDevices.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          setCameraDevices(devices.filter((device) => device.kind === 'videoinput'));
        } catch (error) {
          console.warn('Could not list camera devices:', error);
          setCameraNotice('Camera selection is unavailable in this browser.');
        }
      }
    } catch (error) {
      if (!mountedRef.current) return;
      stopFrameCapture();
      stopMediaStream();
      if (
        error instanceof DOMException &&
        (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      ) {
        setCameraState('denied');
        return;
      }

      if (
        error instanceof DOMException &&
        (error.name === 'NotFoundError' ||
          error.name === 'DevicesNotFoundError')
      ) {
        setCameraState('unavailable');
        setErrorMessage('');
        return;
      }

      setCameraState('error');
      setErrorMessage(
        error instanceof Error ? error.message : 'Unknown camera error',
      );
    } finally {
      requestingRef.current = false;
    }
  }, [stopFrameCapture, stopMediaStream]);

  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void requestCamera();
  }, [autoStart, requestCamera]);

  function stopCamera() {
    stopFrameCapture();
    stopMediaStream();
    setCameraState('idle');
    setScanState('idle');
    setStructuralResult(null);
    setFramesProcessed(0);
    setProcessingTimeMs(null);
    setErrorMessage('');
  }

  const analysisControls = <CvAnalysisControls
    floorEnabled={structuralEnabled} objectsEnabled={sceneEnabled}
    onFloorChange={setFloorAnalysis} onObjectsChange={setSceneEnabled}
  />;
  const cameraMessage = {
    idle: 'Enable the rear camera and motion sensors to navigate.',
    requesting: 'Waiting for camera permission…',
    granted: '',
    denied: 'Allow camera access in your browser settings, then try again.',
    unsupported: 'Camera capture is unavailable in this browser.',
    insecure: 'Open the app over HTTPS to use the camera.',
    unavailable: 'No camera was found.',
    error: errorMessage || 'Could not start the camera.',
  }[cameraState];
  const snapDecision = localization.frame?.decision;
  const snapState = !localizationEnabled ? 'off'
    : localization.error ? 'error'
    : cameraState !== 'granted' || !localization.activeReferences.length ? 'waiting'
    : snapDecision === 'applied' || snapDecision === 'already_applied' ? 'localized'
    : 'searching';

  return (
    <>
      <video ref={videoRef} className="camera-bg" autoPlay muted playsInline />
      <canvas ref={canvasRef} className="camera-capture" aria-hidden="true" />
      {structuralEnabled && cameraState === 'granted' && <StructuralLineOverlay
        videoRef={videoRef}
        result={structuralResult}
        active={structuralEnabled && cameraState === 'granted'}
      />}
      <SceneAnalysisOverlay
        videoRef={videoRef} result={scene.snapshot?.result ?? null}
        capturedAt={scene.snapshot?.capturedAt ?? 0}
        active={sceneEnabled && cameraState === 'granted'}
      />

      {renderControls?.({ state: cameraState, message: cameraMessage, start: () => void requestCamera(), snapState })}
      {diagnosticsOpen && <CvDiagnostics localization={localization}
        pointId={localizationPointId} enabled={localizationEnabled} cameraState={cameraState}
        cameraMessage={cameraMessage} onStartCamera={requestCamera} route={activeRoute}
        onToggle={() => setLocalizationEnabled((enabled) => !enabled)} onClose={onClose} />}

      {isOpen && (
        <section className="camera-panel">
          <h2 className="camera-panel__title">Camera and CV</h2>
          <button
            type="button"
            className="panel-close-btn"
            onClick={onClose}
            aria-label="Close camera panel"
          >
            Close
          </button>
          <p className="camera-panel__text">
            Enable optional floor, wall, or object analysis when needed.
          </p>

          <div className="camera-panel__actions">
            <button
              type="button"
              className="camera-panel__btn"
              onClick={() => void requestCamera()}
              disabled={
                cameraState === 'requesting' || cameraState === 'granted'
              }
            >
              {cameraState === 'requesting' ? 'Requesting...' : 'Enable Camera'}
            </button>

            <button
              type="button"
              className="camera-panel__btn camera-panel__btn--secondary"
              onClick={stopCamera}
              disabled={cameraState !== 'granted'}
            >
              Stop Camera
            </button>

            {onModelVisibilityChange && (
              <button
                type="button"
                className="camera-panel__btn camera-panel__btn--secondary"
                onClick={() => onModelVisibilityChange(!modelVisible)}
              >
                {modelVisible ? 'Hide Model' : 'Show Model'}
              </button>
            )}
            {onGraphVisibilityChange && (
              <button
                type="button"
                className="camera-panel__btn camera-panel__btn--secondary"
                onClick={() => onGraphVisibilityChange(!graphVisible)}
              >
                {graphVisible ? 'Hide Graph' : 'Show Graph'}
              </button>
            )}
          </div>

          {cameraState === 'granted' && cameraDevices.length > 1 && (
            <label className="camera-panel__calibration-control">
              <span>Camera lens (select the normal rear camera if the view is too wide)</span>
              <select
                value={cameraDeviceId}
                onChange={(event) => void requestCamera(event.target.value)}
              >
                {!cameraDevices.some((device) => device.deviceId === cameraDeviceId) && (
                  <option value="" disabled>Current camera</option>
                )}
                {cameraDevices.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {cameraNotice && <p className="camera-panel__diagnostic-note" role="status">{cameraNotice}</p>}

          {analysisControls}
          <div className="camera-panel__actions">
            <button type="button" role="switch" aria-checked={localizationEnabled}
              className="camera-panel__btn camera-panel__btn--secondary"
              onClick={() => setLocalizationEnabled((enabled) => !enabled)}>
              CV localization: {localizationEnabled ? 'On' : 'Off'}
            </button>
          </div>
          {localizationEnabled && localization.error && <p role="alert">{localization.error}</p>}
          {localizationEnabled && !localization.error && localization.catalog?.references.length === 0
            && <p className="camera-panel__diagnostic-note">No CV localization references are configured yet.</p>}

          {sceneEnabled && (
            <div className="camera-panel__scene">
              <p className="camera-panel__diagnostic-note">
                Objects: cyan. Text: pink. Diagnostic only; navigation is unchanged.
                Scores are model confidence, not verified accuracy.
              </p>
              <label className="camera-panel__calibration-control" htmlFor="scene-confidence">
                <span>Minimum confidence: {Math.round(sceneConfidence * 100)}%</span>
                <input id="scene-confidence" type="range" min={5} max={95} step={5}
                  value={Math.round(sceneConfidence * 100)}
                  onChange={(event) => setSceneConfidence(Number(event.target.value) / 100)} />
              </label>
              <label className="camera-panel__scene-text">
                <input type="checkbox" checked={sceneTextEnabled}
                  onChange={(event) => setSceneTextEnabled(event.target.checked)} />
                Read text (extra CPU work)
              </label>
              <p className="camera-panel__diagnostic-note" role="status">
                {cameraState !== 'granted' ? 'Enable Camera to explore the scene.'
                  : scene.error ? scene.error
                  : scene.processing && !scene.snapshot ? 'Preparing and analyzing the first frame...'
                  : scene.snapshot?.result.status === 'busy' ? 'Analyzer busy; frame skipped.'
                  : scene.snapshot ? `${scene.snapshot.result.detections.length} detections. ${scene.processing ? 'Analyzing next frame...' : 'Waiting for next frame.'}`
                  : 'Waiting for a camera frame.'}
              </p>
              {scene.snapshot && <>
                <dl className="camera-panel__result-grid">
                  <div><dt>Objects</dt><dd>{scene.snapshot.result.detector_status}</dd></div>
                  <div><dt>Text</dt><dd>{scene.snapshot.result.text_status}</dd></div>
                  <div><dt>Vocabulary</dt><dd>{scene.snapshot.result.vocabulary_size}</dd></div>
                  <div><dt>Object processing</dt><dd>{scene.snapshot.result.object_time_ms} ms</dd></div>
                  <div><dt>Text processing</dt><dd>{scene.snapshot.result.text_time_ms} ms</dd></div>
                  <div><dt>Scene round trip</dt><dd>{scene.snapshot.roundTripMs} ms</dd></div>
                </dl>
                {scene.snapshot.result.messages.map((message) => <p className="camera-panel__diagnostic-note" data-state="error" key={message}>{message}</p>)}
                <details className="camera-panel__diagnostics">
                  <summary>Detected items ({scene.snapshot.result.detections.length})</summary>
                  <ul className="camera-panel__scene-items">
                    {scene.snapshot.result.detections.map((item, index) => <li key={`${item.kind}-${index}`}>
                      {item.kind === 'text' ? 'Text: ' : ''}{item.label} — {Math.round(item.confidence * 100)}%
                    </li>)}
                  </ul>
                </details>
              </>}
            </div>
          )}

          <p className="camera-panel__status" data-state={cameraState}>
            {cameraState === 'idle' && 'Camera is not active.'}
            {cameraState === 'requesting' &&
              'Waiting for browser permission...'}
            {cameraState === 'granted' &&
              (structuralEnabled ? 'Camera active. Tracking structural lines at up to 5 FPS.'
                : 'Camera active. Floor and wall analysis is off.')}
            {cameraState === 'denied' &&
              'Camera permission denied. Allow access in browser site settings.'}
            {cameraState === 'unsupported' &&
              'This browser does not support camera capture APIs.'}
            {cameraState === 'insecure' &&
              'Camera requires HTTPS or localhost. Open the app from a secure origin.'}
            {cameraState === 'unavailable' &&
              'No camera device is available.'}
            {cameraState === 'error' && `Camera error: ${errorMessage}`}
          </p>

          {structuralEnabled && (cameraState === 'granted' || scanState === 'error') && (
            <div className="camera-panel__scan" aria-live="polite">
              <p className="camera-panel__scan-status" data-state={scanState}>
                {scanState === 'idle' && 'Waiting for the first video frame.'}
                {scanState === 'sending' && 'Processing frame...'}
                {scanState === 'success' &&
                  cameraState === 'granted' &&
                  structuralResult?.detected &&
                  `${floorBoundaryCount === 1 ? 'Floor boundary' : `${floorBoundaryCount} floor boundaries`} detected (${Math.round(structuralResult.boundary_confidence * 100)}%).`}
                {scanState === 'success' &&
                  cameraState === 'granted' &&
                  !structuralResult?.detected &&
                  'No stable floor boundary detected.'}
                {scanState === 'error' && `Scan error: ${errorMessage}`}
              </p>
              {structuralResult && cameraState === 'granted' && (
                <>
                  <div className="camera-panel__result camera-panel__result--pose">
                    <div className="camera-panel__confidence-label">
                      <span>CV position estimate</span>
                      <strong>
                        {diagnosticPose
                          ? `${Math.round(diagnosticPose.confidence * 100)}%`
                          : 'Pending'}
                      </strong>
                    </div>
                    {diagnosticPose && navigationPosition ? (
                      <>
                        <div
                          className="camera-panel__confidence-track"
                          role="progressbar"
                          aria-label="CV position confidence"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(
                            diagnosticPose.confidence * 100,
                          )}
                        >
                          <span
                            style={{
                              width: `${Math.round(diagnosticPose.confidence * 100)}%`,
                            }}
                          />
                        </div>
                        <dl className="camera-panel__result-grid">
                          <div>
                            <dt>CV position</dt>
                            <dd>
                              X {diagnosticPose.position.x.toFixed(2)} / Y{' '}
                              {diagnosticPose.position.y.toFixed(2)} / Z{' '}
                              {diagnosticPose.position.z.toFixed(2)} m
                            </dd>
                          </div>
                          <div>
                            <dt>Navigation/PDR</dt>
                            <dd>
                              X {navigationPosition.x.toFixed(2)} / Y{' '}
                              {navigationPosition.y.toFixed(2)} / Z{' '}
                              {navigationPosition.z.toFixed(2)} m
                            </dd>
                          </div>
                          <div>
                            <dt>Horizontal deviation</dt>
                            <dd>
                              {diagnosticPose.delta.horizontal_m.toFixed(2)} m
                            </dd>
                          </div>
                          <div>
                            <dt>3D deviation</dt>
                            <dd>{diagnosticPose.delta.distance_m.toFixed(2)} m</dd>
                          </div>
                          <div>
                            <dt>Selected wall</dt>
                            <dd>{structuralResult.selected_wall_id ?? 'None'}</dd>
                          </div>
                          <div>
                            <dt>Wall distance</dt>
                            <dd>{diagnosticPose.distance_to_wall_m.toFixed(2)} m</dd>
                          </div>
                          <div>
                            <dt>Reprojection error</dt>
                            <dd>
                              {diagnosticPose.reprojection_error_px.toFixed(2)} px
                            </dd>
                          </div>
                          <div>
                            <dt>Method</dt>
                            <dd>{diagnosticPose.method}</dd>
                          </div>
                        </dl>
                        <p className="camera-panel__diagnostic-note">
                          Diagnostic only. The navigation position is not being
                          corrected.
                        </p>
                      </>
                    ) : (
                      <p
                        className="camera-panel__diagnostic-note"
                        data-state="pending"
                      >
                        {poseFailureMessage(structuralResult.pose_failure_reason)}
                      </p>
                    )}
                    {wallReferenceError && (
                      <p
                        className="camera-panel__diagnostic-note"
                        data-state="error"
                      >
                        {wallReferenceError}
                      </p>
                    )}
                  </div>

                  <details className="camera-panel__diagnostics">
                    <summary>Structural diagnostics</summary>
                    <div className="camera-panel__result">
                  <div className="camera-panel__confidence-label">
                    <span>Floor boundary confidence</span>
                    <strong>
                      {Math.round(structuralResult.boundary_confidence * 100)}%
                    </strong>
                  </div>
                  <div
                    className="camera-panel__confidence-track"
                    role="progressbar"
                    aria-label="Floor boundary confidence"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(
                      structuralResult.boundary_confidence * 100,
                    )}
                  >
                    <span
                      style={{
                        width: `${Math.round(structuralResult.boundary_confidence * 100)}%`,
                      }}
                    />
                  </div>
                  <dl className="camera-panel__result-grid">
                    <div>
                      <dt>Floor boundaries</dt>
                      <dd>{floorBoundaryCount}</dd>
                    </div>
                    <div>
                      <dt>Boundary angle</dt>
                      <dd>
                        {structuralResult.boundary_angle_deg === null
                          ? 'N/A'
                          : `${structuralResult.boundary_angle_deg.toFixed(1)} deg`}
                      </dd>
                    </div>
                    <div>
                      <dt>Camera roll</dt>
                      <dd>
                        {structuralResult.camera_roll_deg === null
                          ? 'N/A'
                          : `${structuralResult.camera_roll_deg.toFixed(1)} deg`}
                      </dd>
                    </div>
                    <div>
                      <dt>Roll confidence</dt>
                      <dd>
                        {Math.round(structuralResult.roll_confidence * 100)}%
                      </dd>
                    </div>
                    <div>
                      <dt>Wall outlines</dt>
                      <dd>
                        {structuralResult.wall_detection_skipped
                          ? 'Paused by pitch'
                          : wallOutlineCount}
                      </dd>
                    </div>
                    <div>
                      <dt>Wall outline confidence</dt>
                      <dd>
                        {Math.round(
                          (structuralResult.wall_confidence ?? 0) * 100,
                        )}
                        %
                      </dd>
                    </div>
                    <div>
                      <dt>Camera pitch</dt>
                      <dd>
                        {typeof structuralResult.device_pitch_deg === 'number'
                          ? `${structuralResult.device_pitch_deg.toFixed(1)} deg`
                          : 'N/A'}
                      </dd>
                    </div>
                    <div>
                      <dt>Wall candidates</dt>
                      <dd>{structuralResult.wall_candidate_count ?? 0}</dd>
                    </div>
                    <div>
                      <dt>Line candidates</dt>
                      <dd>{structuralResult.candidate_count}</dd>
                    </div>
                    <div>
                      <dt>Vertical candidates</dt>
                      <dd>{structuralResult.vertical_candidate_count}</dd>
                    </div>
                    <div>
                      <dt>CV processing</dt>
                      <dd>{structuralResult.processing_time_ms.toFixed(1)} ms</dd>
                    </div>
                    <div>
                      <dt>Round trip</dt>
                      <dd>
                        {processingTimeMs === null
                          ? 'N/A'
                          : `${processingTimeMs} ms`}
                      </dd>
                    </div>
                  </dl>
                  <label
                    className="camera-panel__calibration-control"
                    htmlFor="camera-horizontal-fov"
                  >
                    <span>Camera horizontal FOV: {horizontalFovDeg} deg</span>
                    <input
                      id="camera-horizontal-fov"
                      type="range"
                      min={40}
                      max={90}
                      step={1}
                      value={horizontalFovDeg}
                      onChange={(event) =>
                        setHorizontalFovDeg(Number(event.target.value))
                      }
                    />
                  </label>
                  <p className="camera-panel__diagnostic-note">
                    Set the calibrated horizontal FOV for metric distance
                    accuracy.
                  </p>
                </div>
              </details>
            </>
              )}
              <p className="camera-panel__scan-count">
                Frames processed: {framesProcessed}
              </p>
            </div>
          )}
        </section>
      )}
    </>
  );
}
