import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { resolveCvLocalizationSnap } from './cvSnap';
import {
  detectNavigationPoint,
  formatNavigationLocation,
  navigationPointToThreePosition,
  parseBuildingNavigation,
  type ModelSceneFrame,
  type WorldNavigationPoint,
} from './navigationData';

const navigationFixture = {
  building: 'Test Building',
  grid: {
    cell_size: 1,
    margin: 5,
    wall_clearance: 0.2,
    movement: { diagonal: true },
    coordinate_system: {
      type: 'building_local',
      reference_object: 'Plane',
      x: 'Building local X',
      y: 'Building local Y',
    },
  },
  points: [{ id: 'test-node', row: 0, column: 0, x: 1.25, y: -2 }],
  branches: [],
};

const modelFrame: ModelSceneFrame = {
  center: { x: -83.336, y: 3.005, z: 14.008 },
  floorHeight: 0.9225,
  position: { x: 0, y: -0.5, z: -4 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  bounds: {
    min: { x: -20.741, y: -2.003, z: -23.636 },
    max: { x: 20.741, y: 2.003, z: 15.636 },
  },
};

describe('navigation data', () => {
  it('parses the documented structure and grid configuration', () => {
    const navigation = parseBuildingNavigation(JSON.stringify({
      ...navigationFixture,
      namedLocations: { Entrance: 'test-node' },
    }));

    expect(navigation.building).toBe('Test Building');
    expect(navigation.namedLocations).toEqual({ Entrance: 'test-node' });
    expect(navigation.grid.cell_size).toBe(1);
    expect(navigation.grid.coordinate_system).toEqual({
      type: 'building_local',
      reference_object: 'Plane',
      x: 'Building local X',
      y: 'Building local Y',
    });

    expect(navigation.points).toHaveLength(1);
  });

  it('rejects named locations that do not reference an existing point', () => {
    expect(() => parseBuildingNavigation(JSON.stringify({
      ...navigationFixture,
      namedLocations: { Library: 'missing-node' },
    }))).toThrow('references nonexistent point "missing-node"');
  });

  it('ignores a leading exporter note without accepting malformed JSON', () => {
    const navigation = parseBuildingNavigation(`// export note\n${JSON.stringify(navigationFixture)}`);
    expect(navigation.building).toBe('Test Building');
  });

  it('rejects malformed JSON and duplicate point IDs', () => {
    expect(() => parseBuildingNavigation('{')).toThrow('could not be parsed');

    const duplicateFixture = {
      ...navigationFixture,
      points: [...navigationFixture.points, { ...navigationFixture.points[0] }],
    };
    expect(() => parseBuildingNavigation(JSON.stringify(duplicateFixture))).toThrow('Duplicate navigation point ID');
  });

  it('requires branches and reports invalid branch references and duplicate branch IDs', () => {
    expect(() => parseBuildingNavigation(JSON.stringify({
      building: 'Test Building',
      grid: navigationFixture.grid,
      points: navigationFixture.points,
    }))).toThrow('missing the branches array');

    expect(() => parseBuildingNavigation(JSON.stringify({
      ...navigationFixture,
      branches: [
        { id: 'B0', from: 'missing', to: 'test-node', distance: 1 },
      ],
    }))).toThrow('B0) references nonexistent point "missing"');

    expect(() => parseBuildingNavigation(JSON.stringify({
      ...navigationFixture,
      branches: [
        { id: 'B0', from: 'test-node', to: 'test-node', distance: 1 },
        { id: 'B0', from: 'test-node', to: 'test-node', distance: 1 },
      ],
    }))).toThrow('Duplicate navigation branch ID: B0');
  });

  it('maps JSON X/Y to Three.js X/-Z before applying the model centering', () => {
    const position = navigationPointToThreePosition(
      navigationFixture.points[0],
      modelFrame,
      1.6,
    );

    expect(position.x).toBeCloseTo(84.586);
    expect(position.y).toBe(1.1);
    expect(position.z).toBeCloseTo(-16.008);
  });

  it('resolves confirmed CV positions and optional facing targets', () => {
    const points: WorldNavigationPoint[] = [
      { id: 'reference', position: new THREE.Vector3(2, 1.6, -3) },
      { id: 'facing', position: new THREE.Vector3(3, 1.6, -3) },
    ];
    expect(resolveCvLocalizationSnap(
      { id: 'photo', pointId: 'reference', facingTarget: 'facing' },
      points,
    )).toEqual({ position: points[0].position, facingTarget: points[1].position });
    expect(resolveCvLocalizationSnap(
      { id: 'photo', pointId: 'reference', facingTarget: null },
      points,
    )).toEqual({ position: points[0].position, facingTarget: null });
  });

  it('rejects missing CV positions and invalid facing targets', () => {
    const points: WorldNavigationPoint[] = [
      { id: 'reference', position: new THREE.Vector3(2, 1.6, -3) },
    ];
    expect(() => resolveCvLocalizationSnap(
      { id: 'photo', pointId: 'missing', facingTarget: null },
      points,
    )).toThrow('graph point missing is unavailable');
    expect(() => resolveCvLocalizationSnap(
      { id: 'photo', pointId: 'reference', facingTarget: 'missing' },
      points,
    )).toThrow('facing point missing is unavailable');
    expect(() => resolveCvLocalizationSnap(
      { id: 'photo', pointId: 'reference', facingTarget: 'reference' },
      points,
    )).toThrow('facing point must differ from its position');
  });

  it('uses horizontal distance and retains the current point while it remains in range', () => {
    const points: WorldNavigationPoint[] = [
      { id: 'west-door', position: new THREE.Vector3(0, 1.6, 0) },
      { id: 'east-door', position: new THREE.Vector3(1, 1.6, 0) },
    ];

    const detection = detectNavigationPoint({ x: 0.6, z: 0 }, points, 'west-door');
    expect(detection.nearestPoint?.id).toBe('east-door');
    expect(detection.distanceMeters).toBeCloseTo(0.4);
    expect(detection.currentPointId).toBe('west-door');

    expect(detectNavigationPoint({ x: 2, z: 0 }, points, 'west-door').currentPointId).toBeNull();
  });

  it('formats current and outside-radius locations with explicit world-coordinate labels', () => {
    const points: WorldNavigationPoint[] = [
      { id: 'Entrance', position: new THREE.Vector3(-5.143, 1.2, -29.5637) },
    ];
    const atEntrance = detectNavigationPoint({ x: -5.143, z: -29.5637 }, points, null);
    const atEntranceLog = formatNavigationLocation(
      { x: -5.143, y: 1.2, z: -29.5637 },
      atEntrance,
      points,
    );
    expect(atEntranceLog).toContain('Current Point: Entrance');
    expect(atEntranceLog).toContain('Status: AT POINT');
    expect(atEntranceLog).toContain('Player Position (THREE.js world): X=-5.14m Y=1.20m Z=-29.56m');

    const away = detectNavigationPoint({ x: -3.21, z: -27.84 }, points, null);
    const awayLog = formatNavigationLocation(
      { x: -3.21, y: 1.2, z: -27.84 },
      away,
      points,
    );
    expect(awayLog).toContain('Current Point: NONE');
    expect(awayLog).toContain('Nearest Point: Entrance');
    expect(awayLog).toContain('Status: OUTSIDE RADIUS');
  });

  it('detects entering, switching between, and leaving navigation points', () => {
    const points: WorldNavigationPoint[] = [
      { id: 'Entrance', position: new THREE.Vector3(0, 1.2, 0) },
      { id: 'P1', position: new THREE.Vector3(1, 1.2, 0) },
    ];

    const atEntrance = detectNavigationPoint({ x: 0, z: 0 }, points, null);
    const atP1 = detectNavigationPoint({ x: 1, z: 0 }, points, atEntrance.currentPointId);
    const outside = detectNavigationPoint({ x: 3, z: 0 }, points, atP1.currentPointId);

    expect(atEntrance.currentPointId).toBe('Entrance');
    expect(atP1.currentPointId).toBe('P1');
    expect(outside.currentPointId).toBeNull();
    expect(outside.distanceMeters).toBe(2);
  });
});