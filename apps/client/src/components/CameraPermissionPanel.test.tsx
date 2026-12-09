import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraPermissionPanel } from './CameraPermissionPanel';
import type { ModelSceneFrame } from '../navigation/navigationData';
import type {
  CameraPoseSnapshot,
  WallReference,
} from '../utils/wallReferences';

const modelFrame: ModelSceneFrame = {
  center: { x: 0, y: 0, z: 0 },
  floorHeight: 0,
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  bounds: {
    min: { x: -10, y: 0, z: -10 },
    max: { x: 10, y: 4, z: 10 },
  },
};

const cameraPoseRef = {
  current: {
    position: { x: 0, y: 1.6, z: 0 },
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
  },
} satisfies { current: CameraPoseSnapshot };

const wallReferences: WallReference[] = [{
  id: 'wall-front',
  axis: 'z',
  coordinate: -5,
  bounds: {
    min: { x: -2, y: 0, z: -5 },
    max: { x: 2, y: 3, z: -5 },
  },
  width: 4,
  height: 3,
  surface_area: 12,
}];

describe('CameraPermissionPanel', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      lineTo: vi.fn(),
      moveTo: vi.fn(),
      beginPath: vi.fn(),
      restore: vi.fn(),
      save: vi.fn(),
      setTransform: vi.fn(),
      stroke: vi.fn(),
      set fillStyle(_value: string) {},
      set font(_value: string) {},
      set globalAlpha(_value: number) {},
      set lineCap(_value: CanvasLineCap) {},
      set lineWidth(_value: number) {},
      set shadowBlur(_value: number) {},
      set shadowColor(_value: string) {},
      set strokeStyle(_value: string) {},
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function prepareCamera() {
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }], getVideoTracks: () => [] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,frame');
    const video = document.querySelector('video');
    if (!video) throw new Error('Camera video element is missing');
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 640 },
      videoHeight: { configurable: true, value: 480 },
      srcObject: { configurable: true, writable: true, value: null },
    });
    vi.spyOn(video, 'play').mockResolvedValue();
    return { getUserMedia, stop };
  }

  it('starts the camera without analysis requests when no navigation graph is available', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    const camera = prepareCamera();
    expect(screen.getByRole('switch', { name: 'Floor and wall analysis: Off' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'Object analysis: Off' }).getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(camera.getUserMedia).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('.structural-line-overlay')).toBeNull();
    expect(document.querySelector('.scene-analysis-overlay')).toBeNull();
  });

  it('requests camera permission once on startup and respects a manual stop', async () => {
    const { rerender } = render(<StrictMode><CameraPermissionPanel isOpen onClose={vi.fn()} /></StrictMode>);
    const camera = prepareCamera();
    await act(async () => {
      rerender(<StrictMode><CameraPermissionPanel autoStart isOpen onClose={vi.fn()} /></StrictMode>);
    });
    expect(camera.getUserMedia).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stop Camera' }));
    expect(camera.stop).toHaveBeenCalledOnce();
    expect(camera.getUserMedia).toHaveBeenCalledOnce();
  });

  it('stops a stream granted after the app has unmounted', async () => {
    const stop = vi.fn();
    let grant!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => { grant = resolve; }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { unmount } = render(<StrictMode><CameraPermissionPanel autoStart isOpen={false} onClose={vi.fn()} /></StrictMode>);
    expect(getUserMedia).toHaveBeenCalledOnce();
    unmount();
    await act(async () => grant({ getTracks: () => [{ stop }] } as unknown as MediaStream));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('starts CV matching by default and shows rejected candidates without snapping', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(JSON.stringify(
      String(url).endsWith('/references') ? {
        revision: 'v1', searchRadiusMeters: 15, updateThresholdMeters: 1,
        references: [{ id: 'entrance', pointId: 'entry', facingTarget: null, image: 'images/entrance.jpg' }],
      } : {
        status: 'no_match', reason: 'ambiguous', reference_id: null, point_id: null, confidence: 0,
        query_features: 485, processing_time_ms: 132, margin: 0.03,
        candidates: [
          { reference_id: 'entrance', point_id: 'entry', image: 'images/entrance.jpg', score: 0.85, inliers: 24, matches: 29, coverage: 0.3,
            outline: [[0.1, 0.2], [0.8, 0.2], [0.5, 0.8]] },
          { reference_id: 'lobby', point_id: 'lobby', image: 'images/lobby.jpg', score: 0.82, inliers: 25, matches: 30, coverage: 0.4 },
        ],
        attempts: [{ reference_id: 'side', point_id: 'side', image: 'images/side.jpg', inliers: 0, matches: 3, reason: 'insufficient_matches' }],
      },
    )));
    const onLocalizationConfirmed = vi.fn();
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} diagnosticsOpen
      localizationGraph={new Map([['entry', { point: { id: 'entry', x: 0, y: 0 }, edges: [] }]])}
      activeRoute={{ start: 'entry', destination: 'lobby', points: ['entry', 'lobby'], distanceMeters: 2, directions: [], instructions: [] }}
      localizationPointId="entry" onLocalizationConfirmed={onLocalizationConfirmed} />);
    prepareCamera();
    fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' }));
    expect(await screen.findByText('The leading candidates were too close to each other.', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getAllByText('85%')).toHaveLength(2);
    expect(screen.getByText('82%')).toBeTruthy();
    expect(screen.getByAltText('Last frame submitted for CV matching')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Snap confirmations' }).getAttribute('value')).toBe('0');
    expect(screen.getByRole('progressbar', { name: 'Route progress' }).getAttribute('value')).toBe('1');
    expect(screen.getByRole('meter', { name: 'Match score for entrance.jpg' }).getAttribute('value')).toBe('0.85');
    expect(document.querySelector('.cv-diagnostics polygon')?.getAttribute('points')).toBe('0.1,0.2 0.8,0.2 0.5,0.8');
    expect(screen.getByText('Unverified photos (1)')).toBeTruthy();
    fireEvent.click(screen.getByText('Frame diagnostics'));
    expect(screen.getByText('132 ms')).toBeTruthy();
    expect(screen.getByText('3.0 pp')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/cv/localization/match')).toBe(true);
    expect(onLocalizationConfirmed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch', { name: 'Auto snap on' }));
    expect(screen.getByText('Snapping is off.')).toBeTruthy();
    expect(screen.queryByText('82%')).toBeNull();
  });

  it('sets neutral zoom when supported and allows switching to another camera', async () => {
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    const camera = prepareCamera();
    const firstTrack = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'wide' }),
      getCapabilities: () => ({ zoom: { min: 0.5, max: 4 } }),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    };
    const secondTrack = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'normal' }),
      getCapabilities: () => ({}),
    };
    camera.getUserMedia
      .mockResolvedValueOnce({ getTracks: () => [firstTrack], getVideoTracks: () => [firstTrack] })
      .mockResolvedValueOnce({ getTracks: () => [secondTrack], getVideoTracks: () => [secondTrack] });
    const enumerateDevices = vi.fn().mockResolvedValue([
      { kind: 'videoinput', deviceId: 'wide', label: 'Back wide' },
      { kind: 'videoinput', deviceId: 'normal', label: 'Back camera' },
    ]);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: camera.getUserMedia, enumerateDevices },
    });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    expect(firstTrack.applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 1 }] });
    const selector = screen.getByRole('combobox', { name: /Camera lens/ });
    await act(async () => { fireEvent.change(selector, { target: { value: 'normal' } }); });
    expect(firstTrack.stop).toHaveBeenCalledOnce();
    expect(camera.getUserMedia).toHaveBeenLastCalledWith({
      video: { deviceId: { exact: 'normal' }, width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    expect((screen.getByRole('combobox', { name: /Camera lens/ }) as HTMLSelectElement).value).toBe('normal');
  });

  it('keeps the camera available and reports a rejected zoom adjustment', async () => {
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    const camera = prepareCamera();
    const track = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'rear' }),
      getCapabilities: () => ({ zoom: { min: 1, max: 3 } }),
      applyConstraints: vi.fn().mockRejectedValue(new Error('zoom unavailable')),
    };
    camera.getUserMedia.mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    expect(screen.getByText('Could not set camera zoom to 1x. Select another rear camera if available.')).toBeTruthy();
    expect(screen.getByText('Camera active. Floor and wall analysis is off.')).toBeTruthy();
    expect(track.stop).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledOnce();
  });

  it('starts normally when the browser does not expose zoom controls', async () => {
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    const camera = prepareCamera();
    const track = { stop: vi.fn(), getSettings: () => ({ deviceId: 'rear' }) };
    camera.getUserMedia.mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    expect(screen.getByText('Camera active. Floor and wall analysis is off.')).toBeTruthy();
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('aborts a floor request and discards late results when floor analysis is disabled', async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    const camera = prepareCamera();
    fireEvent.click(screen.getByRole('switch', { name: 'Floor and wall analysis: Off' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    expect(fetchMock).toHaveBeenCalledOnce();
    const signal = fetchMock.mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByRole('switch', { name: 'Floor and wall analysis: On' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => { finish(new Response(JSON.stringify({ structuralLines: { detected: true } }))); });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(document.querySelector('.structural-line-overlay')).toBeNull();
    expect(camera.stop).not.toHaveBeenCalled();
  });

  it('enables object detection independently and stops requests and overlays on disable', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      sceneAnalysis: {
        status: 'ready', detector_status: 'ready', text_status: 'disabled', model_name: 'test',
        vocabulary_size: 2, detections: [], messages: [], image_width: 640, image_height: 480,
        object_time_ms: 50, text_time_ms: 0, processing_time_ms: 50, diagnostic_only: true,
      },
    })));
    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    prepareCamera();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' })); });
    fireEvent.click(screen.getByRole('switch', { name: 'Object analysis: Off' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/cv/scene-analysis');
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).include_text).toBe(false);
    expect(document.querySelector('.scene-analysis-overlay')).not.toBeNull();
    expect(document.querySelector('.structural-line-overlay')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Object analysis: On' }));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(document.querySelector('.scene-analysis-overlay')).toBeNull();
  });

  it('toggles model visibility from the camera controls', () => {
    const onModelVisibilityChange = vi.fn();
    const { rerender } = render(
      <CameraPermissionPanel
        isOpen
        onClose={vi.fn()}
        modelVisible
        onModelVisibilityChange={onModelVisibilityChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide Model' }));
    expect(onModelVisibilityChange).toHaveBeenLastCalledWith(false);

    rerender(
      <CameraPermissionPanel
        isOpen
        onClose={vi.fn()}
        modelVisible={false}
        onModelVisibilityChange={onModelVisibilityChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Show Model' }));
    expect(onModelVisibilityChange).toHaveBeenLastCalledWith(true);
  });

  it('toggles graph visibility independently from the model', () => {
    const onGraphVisibilityChange = vi.fn();
    const onModelVisibilityChange = vi.fn();
    const { rerender } = render(
      <CameraPermissionPanel
        isOpen
        onClose={vi.fn()}
        modelVisible={false}
        onModelVisibilityChange={onModelVisibilityChange}
        graphVisible
        onGraphVisibilityChange={onGraphVisibilityChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide Graph' }));
    expect(onGraphVisibilityChange).toHaveBeenLastCalledWith(false);
    expect(onModelVisibilityChange).not.toHaveBeenCalled();

    rerender(
      <CameraPermissionPanel
        isOpen
        onClose={vi.fn()}
        modelVisible={false}
        onModelVisibilityChange={onModelVisibilityChange}
        graphVisible={false}
        onGraphVisibilityChange={onGraphVisibilityChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show Graph' }));
    expect(onGraphVisibilityChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: 'Show Model' })).toBeTruthy();
  });

  it('explains when no camera device is available', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi
          .fn()
          .mockRejectedValue(
            new DOMException('Device missing', 'NotFoundError'),
          ),
      },
    });

    render(<CameraPermissionPanel isOpen onClose={vi.fn()} />);
    expect(
      screen.queryByRole('button', { name: 'Upload Image' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Use Demo Image' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Clear Image' }),
    ).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' }));

    expect(
      await screen.findByText(
        'No camera device is available.',
      ),
    ).toBeTruthy();
  });

  it('uses the lightweight structural endpoint for live camera frames', async () => {
    const stopTrack = vi.fn();
    const stream = {
      getTracks: () => [{ stop: stopTrack }],
      getVideoTracks: () => [],
    } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/jpeg;base64,live-frame',
    );
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'accepted',
          source: 'cv-structural-lines',
          receivedAt: '2026-10-01T12:00:00.000Z',
          frameId: 'structural-1',
          sequenceNumber: 1,
          structuralLines: {
            detected: true,
            floor_boundaries: [
              {
                line: { x1: 0.1, y1: 0.68, x2: 0.5, y2: 0.58 },
                angle_deg: -10.6,
                confidence: 0.88,
              },
              {
                line: { x1: 0.5, y1: 0.58, x2: 0.9, y2: 0.7 },
                angle_deg: 12.7,
                confidence: 0.81,
              },
            ],
            floor_boundary: {
              x1: 0.1,
              y1: 0.68,
              x2: 0.9,
              y2: 0.7,
            },
            boundary_angle_deg: 1.4,
            boundary_confidence: 0.88,
            camera_roll_deg: -0.7,
            roll_confidence: 0.91,
            candidate_count: 6,
            vertical_candidate_count: 4,
            image_width: 640,
            image_height: 480,
            processing_time_ms: 3.2,
            wall_outline: {
              top_left: { x: 0.2, y: 0.2 },
              top_right: { x: 0.8, y: 0.2 },
              bottom_right: { x: 0.9, y: 0.7 },
              bottom_left: { x: 0.1, y: 0.68 },
            },
            wall_confidence: 0.84,
            wall_outlines: [{
              outline: {
                top_left: { x: 0.2, y: 0.2 },
                top_right: { x: 0.8, y: 0.2 },
                bottom_right: { x: 0.9, y: 0.7 },
                bottom_left: { x: 0.1, y: 0.68 },
              },
              confidence: 0.84,
              floor_boundary_index: 0,
            }],
            wall_candidate_count: 2,
            wall_detection_skipped: false,
            wall_detection_reason: null,
            device_pitch_deg: 45,
            selected_wall_id: 'wall-front',
            pose_estimate: {
              position: { x: 0.3, y: 1.55, z: -0.3 },
              delta: {
                x: 0.3,
                y: -0.05,
                z: -0.3,
                horizontal_m: 0.424,
                distance_m: 0.427,
              },
              confidence: 0.79,
              reprojection_error_px: 1.2,
              distance_to_wall_m: 4.71,
              method: 'solvepnp_ippe_planar',
              diagnostic_only: true,
            },
            pose_failure_reason: null,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(
      <CameraPermissionPanel
        isOpen
        onClose={vi.fn()}
        orientationRef={{ current: { beta: 45, gamma: 2.5 } }}
        orientationActive
        modelFrame={modelFrame}
        cameraPoseRef={cameraPoseRef}
        wallReferences={wallReferences}
      />,
    );
    const video = document.querySelector('video');
    if (!video) throw new Error('Camera video element is missing');
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
      srcObject: { configurable: true, writable: true, value: null },
    });
    vi.spyOn(video, 'play').mockResolvedValue();

    fireEvent.click(screen.getByRole('switch', { name: 'Floor and wall analysis: Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enable Camera' }));

    expect(
      await screen.findByText('2 floor boundaries detected (88%).'),
    ).toBeTruthy();
    expect(screen.getByText('3.2 ms')).toBeTruthy();
    expect(screen.getByText('CV position estimate')).toBeTruthy();
    expect(screen.getByText('0.42 m')).toBeTruthy();
    expect(
      screen.getByText(
        'Diagnostic only. The navigation position is not being corrected.',
      ),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/cv/structural-lines');
    const requestBody = JSON.parse(options?.body as string);
    expect(requestBody).toMatchObject({
      image_payload: 'data:image/jpeg;base64,live-frame',
      sequence_number: 1,
      device_roll_deg: 2.5,
      device_pitch_deg: 45,
      estimated_position: { x: 0, y: 1.6, z: 0 },
      wall_reference: {
        id: 'wall-front',
        corners: [
          { x: -2, y: 3, z: -5 },
          { x: 2, y: 3, z: -5 },
          { x: 2, y: 0, z: -5 },
          { x: -2, y: 0, z: -5 },
        ],
      },
      camera_intrinsics: {
        cx: 320,
        cy: 240,
      },
      intrinsics_confidence: 0.35,
    });
    expect(requestBody.camera_intrinsics.fx).toBeCloseTo(554.256, 2);
    expect(requestBody.reference_confidence).toBeGreaterThan(0.7);
  });

});
