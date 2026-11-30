import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { setEmbeddedGraphVisibility } from './ModelScene';
import { BUILDING_MODEL_URL } from '../utils/modelAssets';

describe('embedded graph visibility', () => {
  it('hides and restores graph branches without hiding building geometry', () => {
    const scene = new THREE.Group();
    const branch = new THREE.Mesh();
    branch.name = 'branch123';
    const building = new THREE.Mesh();
    building.name = 'Plane';
    scene.add(branch, building);

    setEmbeddedGraphVisibility(scene, BUILDING_MODEL_URL, false);
    expect(branch.visible).toBe(false);
    expect(building.visible).toBe(true);

    setEmbeddedGraphVisibility(scene, BUILDING_MODEL_URL, true);
    expect(branch.visible).toBe(true);
  });

  it('does not alter objects in another building model', () => {
    const scene = new THREE.Group();
    const object = new THREE.Mesh();
    object.name = 'branch123';
    scene.add(object);

    setEmbeddedGraphVisibility(scene, '/another-model.glb', false);
    expect(object.visible).toBe(true);
  });
});
