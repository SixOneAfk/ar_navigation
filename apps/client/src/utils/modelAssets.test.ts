/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILDING_MODEL_NAME, BUILDING_MODEL_URL, WALL_POSE_ENABLED } from './modelAssets';

describe('active model assets', () => {
  it('loads the current model with URL-safe spaces', () => {
    expect(BUILDING_MODEL_NAME).toBe('Floor 1__full_GRAPH_removed_fence.glb');
    expect(decodeURIComponent(BUILDING_MODEL_URL)).toContain(BUILDING_MODEL_NAME);
    expect(BUILDING_MODEL_URL).toContain('Floor%201__full_GRAPH_removed_fence.glb');
  });

  it('does not enable a legacy wall catalog for the new model', () => {
    expect(WALL_POSE_ENABLED).toBe(false);
  });

  it('aligns the exported model points with the active navigation graph', () => {
    const bytes = readFileSync(resolve('public', BUILDING_MODEL_NAME));
    const jsonLength = bytes.readUInt32LE(12);
    const model = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')) as {
      nodes: Array<{ name: string; translation?: [number, number, number] }>;
    };
    const graph = JSON.parse(readFileSync(resolve('public', 'building_navigation.json'), 'utf8')) as {
      points: Array<{ id: string; x: number; y: number }>;
    };
    const nodes = new Map(model.nodes.map((node) => [node.name, node]));
    const mismatches = graph.points.filter((point) => {
      const position = nodes.get(point.id)?.translation;
      return !position || Math.hypot(position[0] - point.x, position[2] + point.y) > 0.001;
    });

    expect(mismatches.map((point) => point.id)).toEqual([]);
  });
});
