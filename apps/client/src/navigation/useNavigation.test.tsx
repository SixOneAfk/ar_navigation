// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as THREE from 'three';
import { useNavigation } from './useNavigation';
import {
  navigationPointToThreePosition,
  parseBuildingNavigation,
  type ModelSceneFrame,
} from './navigationData';
import navigationJson from '../../public/building_navigation.json?raw';
import testNavigationJson from '../../public/T_navigation.json?raw';
import { NAVIGATION_ASSET_NAME, TEST_FACING_POINT_ID, TEST_START_POINT_ID } from '../utils/modelAssets';
import { resolveCvLocalizationSnap } from './cvSnap';

// Exercises the real hook end-to-end (JSON fetch -> parse -> graph -> A*)
// instead of re-implementing its logic, so wiring regressions are caught here.

const modelFrame: ModelSceneFrame = {
  center: { x: 0, y: 0, z: 0 },
  floorHeight: 0,
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  bounds: {
    min: { x: -1000, y: -1000, z: -1000 },
    max: { x: 1000, y: 1000, z: 1000 },
  },
};
const CAMERA_HEIGHT = 1.6;

function stubFetchWithRealNavigationJson() {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => navigationJson,
  })));
}

describe('useNavigation (real JSON wiring)', () => {
  it('starts navigation from a localized position without a prior destination or route', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, text: async () => testNavigationJson,
    })));
    const options = { startPointId: TEST_START_POINT_ID, facingPointId: TEST_FACING_POINT_ID, allowPointDestinations: true, detectionRadiusMeters: 0.25 };
    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT, options));
    await waitFor(() => expect(result.current.worldPoints.length).toBeGreaterThan(0));
    expect(result.current.destinationId).toBeNull();
    expect(result.current.activeRoute).toBeNull();
    const snap = resolveCvLocalizationSnap(
      { id: 'reference', pointId: TEST_FACING_POINT_ID, facingTarget: TEST_START_POINT_ID },
      result.current.worldPoints,
    );
    expect(snap.position).toEqual(result.current.initialFacingTarget);
    expect(snap.facingTarget).toEqual(result.current.initialPosition);
    act(() => result.current.observePlayerPosition(new THREE.Vector3(snap.position.x, snap.position.y, snap.position.z), true));
    expect(result.current.routingPointId).toBe(TEST_FACING_POINT_ID);
    act(() => result.current.navigateTo(TEST_START_POINT_ID));
    expect(result.current.activeRoute?.points).toEqual([TEST_FACING_POINT_ID, TEST_START_POINT_ID]);
  });

  it('loads the test graph, starts facing the configured point, and routes to graph points', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200, text: async () => testNavigationJson,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const options = { startPointId: TEST_START_POINT_ID, facingPointId: TEST_FACING_POINT_ID, allowPointDestinations: true, detectionRadiusMeters: 0.25 };
    const graph = parseBuildingNavigation(testNavigationJson);
    const start = graph.points.find((point) => point.id === TEST_START_POINT_ID)!;
    const target = graph.points.find((point) => point.id === TEST_FACING_POINT_ID)!;
    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT, options));

    await waitFor(() => expect(result.current.initialFacingTarget).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(NAVIGATION_ASSET_NAME));
    expect(result.current.initialPosition?.toArray()).toEqual(navigationPointToThreePosition(start, modelFrame, CAMERA_HEIGHT).toArray());
    expect(result.current.initialFacingTarget?.toArray()).toEqual(navigationPointToThreePosition(target, modelFrame, CAMERA_HEIGHT).toArray());
    expect(result.current.availableDestinations).toContainEqual({ id: TEST_FACING_POINT_ID, name: TEST_FACING_POINT_ID });
    act(() => result.current.observePlayerPosition(result.current.initialPosition!));
    expect(result.current.currentPointId).toBe(TEST_START_POINT_ID);
    act(() => result.current.navigateTo(TEST_FACING_POINT_ID));
    expect(result.current.activeRoute?.points).toEqual([TEST_START_POINT_ID, TEST_FACING_POINT_ID]);
    act(() => result.current.observePlayerPosition(result.current.initialFacingTarget!));
    expect(result.current.currentPointId).toBe(TEST_FACING_POINT_ID);
    expect(result.current.routeMessage).toBe(`You have arrived at ${TEST_FACING_POINT_ID}.`);
    expect(result.current.activeRoute).toBeNull();
  });

  it('reports a missing configured spawn point', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, text: async () => testNavigationJson,
    })));
    const options = { startPointId: 'missing', facingPointId: TEST_FACING_POINT_ID, allowPointDestinations: true, detectionRadiusMeters: 0.25 };
    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT, options));
    await waitFor(() => expect(result.current.loadError).toContain('Configured navigation point "missing" is missing'));
  });

  it('loads named locations and starts at the mapped Entrance point', async () => {
    stubFetchWithRealNavigationJson();
    const navigation = parseBuildingNavigation(navigationJson);
    const entranceId = navigation.namedLocations?.Entrance;
    const studentDepId = navigation.namedLocations?.['Student_Dep(Room 100.)'];
    const entrance = navigation.points.find((point) => point.id === entranceId);
    const studentDep = navigation.points.find((point) => point.id === studentDepId);
    expect(entrance).toBeDefined();
    expect(studentDep).toBeDefined();

    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT));

    await waitFor(() => expect(result.current.loadError).toBeNull());
    await waitFor(() => expect(result.current.initialPosition).not.toBeNull());
    act(() => result.current.observePlayerPosition(result.current.initialPosition!));
    expect(result.current.currentPointId).toBe('x5y52');

    expect(result.current.availableDestinations).toHaveLength(Object.keys(navigation.namedLocations ?? {}).length);
    expect(result.current.availableDestinations).toEqual(expect.arrayContaining([
      { id: 'x5y52', name: 'Entrance' },
      { id: 'x31y35', name: 'Student Department(Room 100.)' },
      { id: 'x35y67', name: 'Room 101' },
    ]));

    const expectedInitialPosition = navigationPointToThreePosition(entrance!, modelFrame, CAMERA_HEIGHT);
    expect(result.current.initialPosition?.x).toBeCloseTo(expectedInitialPosition.x);
    expect(result.current.initialPosition?.y).toBeCloseTo(expectedInitialPosition.y);
    expect(result.current.initialPosition?.z).toBeCloseTo(expectedInitialPosition.z);
  });

  it('routes the mapped Entrance to Student Department using branches[]', async () => {
    stubFetchWithRealNavigationJson();
    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT));
    await waitFor(() => expect(result.current.initialPosition).not.toBeNull());
    act(() => result.current.observePlayerPosition(result.current.initialPosition!));

    act(() => {
      result.current.navigateTo('x31y35');
    });

    expect(result.current.routeMessage).toBeNull();
    expect(result.current.activeRoute).not.toBeNull();
    expect(result.current.activeRoute?.start).toBe('x5y52');
    expect(result.current.activeRoute?.destination).toBe('x31y35');
    expect(result.current.activeRoute?.points[0]).toBe('x5y52');
    expect(result.current.activeRoute?.points[result.current.activeRoute.points.length - 1]).toBe('x31y35');
    expect(result.current.activeRoute!.points.length).toBeGreaterThan(2);
  });

  it('routes from the mapped Student Department back to Entrance', async () => {
    stubFetchWithRealNavigationJson();
    const navigation = parseBuildingNavigation(navigationJson);
    const studentDep = navigation.points.find((point) => point.id === 'x31y35')!;
    const studentDepWorldPosition = navigationPointToThreePosition(studentDep, modelFrame, CAMERA_HEIGHT);

    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT));
    await waitFor(() => expect(result.current.initialPosition).not.toBeNull());

    act(() => {
      result.current.observePlayerPosition(studentDepWorldPosition);
    });
    await waitFor(() => expect(result.current.currentPointId).toBe('x31y35'));

    act(() => {
      result.current.navigateTo('x5y52');
    });

    expect(result.current.routeMessage).toBeNull();
    expect(result.current.activeRoute?.start).toBe('x31y35');
    expect(result.current.activeRoute?.destination).toBe('x5y52');
    expect(result.current.activeRoute?.points[0]).toBe('x31y35');
    expect(result.current.activeRoute?.points[result.current.activeRoute.points.length - 1]).toBe('x5y52');
  });

  it('uses the nearest tracked node without an Entrance and exposes newly named locations', async () => {
    const data = {
      metadata: { building: 'Test', coordinate_system: 'XY' },
      namedLocations: { Library: 'B', Cafeteria: 'C', Isolated_Room: 'D' },
      points: [
        { id: 'A', x: 0, y: 0 }, { id: 'B', x: 10, y: 0 },
        { id: 'C', x: 20, y: 0 }, { id: 'D', x: 100, y: 0 },
        { id: 'E', x: 0.5, y: 0 },
      ],
      branches: [
        { id: 'AB', from: 'A', to: 'B', distance: 10 },
        { id: 'BC', from: 'B', to: 'C', distance: 10 },
        { id: 'AE', from: 'A', to: 'E', distance: 0.5 },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, text: async () => JSON.stringify(data),
    })));
    const { result } = renderHook(() => useNavigation(modelFrame, CAMERA_HEIGHT));
    await waitFor(() => expect(result.current.availableDestinations).toHaveLength(3));
    expect(result.current.loadError).toBeNull();
    expect(result.current.initialPosition).toBeNull();
    expect(result.current.availableDestinations).toEqual([
      { id: 'B', name: 'Library' }, { id: 'C', name: 'Cafeteria' },
      { id: 'D', name: 'Isolated Room' },
    ]);

    act(() => result.current.observePlayerPosition(new THREE.Vector3(7, CAMERA_HEIGHT, 0)));
    expect(result.current.currentPointId).toBeNull();
    expect(result.current.routingPointId).toBe('B');
    act(() => result.current.navigateTo('C'));
    expect(result.current.activeRoute?.points).toEqual(['B', 'C']);

    act(() => result.current.observePlayerPosition(new THREE.Vector3(0.5, CAMERA_HEIGHT, 0)));
    expect(result.current.currentPointId).toBe('E');
    expect(result.current.destinationId).toBe('C');
    expect(result.current.activeRoute?.points).toEqual(['E', 'A', 'B', 'C']);
    act(() => result.current.observePlayerPosition(new THREE.Vector3(0, CAMERA_HEIGHT, 0)));
    expect(result.current.currentPointId).toBe('E');
    expect(result.current.routingPointId).toBe('A');
    act(() => result.current.observePlayerPosition(new THREE.Vector3(0, CAMERA_HEIGHT, 0), true));
    expect(result.current.currentPointId).toBe('A');
    act(() => result.current.navigateTo('B'));
    expect(result.current.activeRoute?.points).toEqual(['A', 'B']);

    act(() => result.current.navigateTo('D'));
    expect(result.current.activeRoute).toBeNull();
    expect(result.current.routeMessage).toContain('No route exists between A and D');
  });
});
