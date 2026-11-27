/// <reference types="node" />

import { act, cleanup, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box3, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  buildNavigationGraph,
  graphPointsWithinDistance,
  type NavigationGraph,
} from './graph';
import {
  createWorldNavigationPoints,
  detectNavigationPoint,
  parseBuildingNavigation,
  type ModelSceneFrame,
  type WorldNavigationPoint,
} from './navigationData';
import { resolveCvLocalizationSnap } from './cvSnap';
import { useCvLocalization } from '../hooks/useCvLocalization';
import { BUILDING_MODEL_POSITION } from '../utils/modelAssets';
import navigationJson from '../test-assets/cv-snap/building_navigation.json?raw';
import photoCatalog from '../test-assets/cv-snap/catalog.json';

vi.mock('../utils/cvFrame', () => ({ captureJpegFrame: vi.fn(() => 'jpeg') }));

const navigation = parseBuildingNavigation(navigationJson);
const graph: NavigationGraph = buildNavigationGraph(navigation);
const branch = navigation.branches[0];
const reference = {
  id: 'test-reference',
  image: 'test-reference.jpg',
  pointId: branch.from,
  facingTarget: branch.to,
};
const catalog = {
  revision: 'cv-snap-test',
  searchRadiusMeters: 1,
  updateThresholdMeters: 0.5,
  references: [reference],
};
const videoRef = { current: document.createElement('video') };
let modelFrame: ModelSceneFrame;
let worldPoints: WorldNavigationPoint[];

async function loadTestModelBounds(): Promise<Box3> {
  const bytes = readFileSync(resolve(process.cwd(), 'src/test-assets/cv-snap/Home_graph.glb'));
  const data = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(data).set(bytes);
  const { scene } = await new Promise<{ scene: import('three').Group }>((resolve, reject) => {
    new GLTFLoader().parse(data, '', (gltf) => resolve(gltf), reject);
  });
  scene.updateMatrixWorld(true);
  return new Box3().setFromObject(scene);
}

beforeAll(async () => {
  const bounds = await loadTestModelBounds();
  const center = bounds.getCenter(new Vector3());
  const floorHeight = bounds.min.y;
  const position = new Vector3(...BUILDING_MODEL_POSITION);
  modelFrame = {
    center,
    floorHeight,
    position,
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    bounds: {
      min: {
        x: bounds.min.x - center.x + position.x,
        y: bounds.min.y - floorHeight + position.y,
        z: bounds.min.z - center.z + position.z,
      },
      max: {
        x: bounds.max.x - center.x + position.x,
        y: bounds.max.y - floorHeight + position.y,
        z: bounds.max.z - center.z + position.z,
      },
    },
  };
  worldPoints = createWorldNavigationPoints(navigation, modelFrame, 1.6);
});

describe('CV Snap test assets', () => {
  let matchResults: Array<'matched' | 'no_match'>;
  let requestedReferenceIds: string[][];

  beforeEach(() => {
    vi.useFakeTimers();
    matchResults = [];
    requestedReferenceIds = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/references')) return { ok: true, json: async () => catalog };
      requestedReferenceIds.push((JSON.parse(String(init?.body)) as { reference_ids: string[] }).reference_ids);
      const status = matchResults.shift() ?? 'matched';
      return {
        ok: true,
        json: async () => ({
          status,
          reference_id: status === 'matched' ? reference.id : null,
          point_id: status === 'matched' ? reference.pointId : null,
          confidence: 0.9,
        }),
      };
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each(photoCatalog.references)(
    'snaps $id to its test graph point and facing branch',
    async (photoReference) => {
      const snap = vi.fn((matchedReference: { id: string; pointId: string; facingTarget: string | null }) => (
        resolveCvLocalizationSnap(matchedReference, worldPoints)
      ));
      expect(graph.get(photoReference.pointId)?.edges.some(
        (edge) => edge.to === photoReference.facingTarget,
      )).toBe(true);

      vi.mocked(fetch).mockImplementation(async (url) => {
        if (String(url).endsWith('/references')) {
          return { ok: true, json: async () => ({ ...photoCatalog, revision: 'test-photos' }) } as Response;
        }
        return {
          ok: true,
          json: async () => ({
            status: 'matched',
            reference_id: photoReference.id,
            point_id: photoReference.pointId,
            confidence: 0.9,
          }),
        } as Response;
      });

      renderHook(() => useCvLocalization(videoRef, true, graph, photoReference.pointId, snap));
      await act(() => vi.advanceTimersByTimeAsync(0));
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(snap).toHaveBeenCalledTimes(1);
      const result = snap.mock.results[0].value;
      expect(result.position).toEqual(worldPoints.find((point) => point.id === photoReference.pointId)?.position);
      expect(result.facingTarget).toEqual(worldPoints.find((point) => point.id === photoReference.facingTarget)?.position);
      expect(detectNavigationPoint(result.position, worldPoints, null).currentPointId).toBe(photoReference.pointId);
    },
  );

  it('loads the supplied graph/model and snaps confirmed references onto the shared model coordinates', async () => {
    expect(navigation.points).toHaveLength(186);
    expect(navigation.branches).toHaveLength(319);
    expect(graph.size).toBe(navigation.points.length);
    expect(graph.get(branch.from)?.edges).toContainEqual({
      from: branch.from,
      to: branch.to,
      distanceMeters: branch.distance,
    });

    const modelBounds = new Box3(
      new Vector3(modelFrame.bounds.min.x, modelFrame.bounds.min.y, modelFrame.bounds.min.z),
      new Vector3(modelFrame.bounds.max.x, modelFrame.bounds.max.y, modelFrame.bounds.max.z),
    );
    expect(worldPoints).toHaveLength(navigation.points.length);
    for (const point of worldPoints) {
      expect(point.position.x).toBeGreaterThanOrEqual(modelBounds.min.x);
      expect(point.position.x).toBeLessThanOrEqual(modelBounds.max.x);
      expect(point.position.z).toBeGreaterThanOrEqual(modelBounds.min.z);
      expect(point.position.z).toBeLessThanOrEqual(modelBounds.max.z);
    }

    const snapped: ReturnType<typeof resolveCvLocalizationSnap>[] = [];
    renderHook(() => useCvLocalization(
      videoRef,
      true,
      graph,
      reference.pointId,
      (matchedReference) => snapped.push(resolveCvLocalizationSnap(matchedReference, worldPoints)),
    ));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(requestedReferenceIds).toContainEqual([reference.id]);
    expect(snapped).toHaveLength(1);
    expect(snapped[0].position).toEqual(worldPoints.find((point) => point.id === reference.pointId)?.position);
    expect(snapped[0].facingTarget).toEqual(worldPoints.find((point) => point.id === reference.facingTarget)?.position);
    expect(detectNavigationPoint(snapped[0].position, worldPoints, null).currentPointId).toBe(reference.pointId);
  });

  it('uses the supplied branch distances to select references at different ranges', () => {
    const edgeDistance = branch.distance;
    expect(graphPointsWithinDistance(graph, branch.from, edgeDistance - 0.01).has(branch.to)).toBe(false);
    expect(graphPointsWithinDistance(graph, branch.from, edgeDistance).has(branch.to)).toBe(true);
  });

  it('keeps player-between-points behavior consistent and still snaps to the matched reference', () => {
    const from = worldPoints.find((point) => point.id === branch.from)?.position;
    const to = worldPoints.find((point) => point.id === branch.to)?.position;
    expect(from).toBeDefined();
    expect(to).toBeDefined();
    const midpoint = {
      x: ((from?.x ?? 0) + (to?.x ?? 0)) / 2,
      z: ((from?.z ?? 0) + (to?.z ?? 0)) / 2,
    };
    const betweenDetection = detectNavigationPoint(midpoint, worldPoints, null);
    expect(betweenDetection.distanceMeters).toBeCloseTo(branch.distance / 2);
    expect([branch.from, branch.to]).toContain(betweenDetection.currentPointId);

    const snap = resolveCvLocalizationSnap(reference, worldPoints);
    expect(snap.position).toEqual(from);
    expect(snap.position).not.toEqual(midpoint);
  });

  it('does not reapply a continuously recognized reference image', async () => {
    const snapped = vi.fn();
    renderHook(() => useCvLocalization(videoRef, true, graph, reference.pointId, snapped));
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(7000));
    expect(snapped).toHaveBeenCalledTimes(1);
  });

  it('rejects missing reference graph points and facing points', () => {
    expect(() => resolveCvLocalizationSnap(
      { ...reference, pointId: 'missing-point' },
      worldPoints,
    )).toThrow('graph point missing-point is unavailable');
    expect(() => resolveCvLocalizationSnap(
      { ...reference, facingTarget: 'missing-facing-point' },
      worldPoints,
    )).toThrow('facing point missing-facing-point is unavailable');
  });

  it('surfaces invalid reference points from the localization catalog', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/references')) {
        return {
          ok: true,
          json: async () => ({
            ...catalog,
            references: [{ ...reference, pointId: 'missing-point' }],
          }),
        } as Response;
      }
      throw new Error('No match request should be sent for an invalid reference.');
    });

    const { result } = renderHook(() => useCvLocalization(
      videoRef,
      true,
      graph,
      reference.pointId,
      vi.fn(),
    ));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.error).toContain('Localization reference test-reference has a missing graph point: missing-point.');
  });
});
