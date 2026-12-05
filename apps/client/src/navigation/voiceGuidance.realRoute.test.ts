/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildNavigationGraph, findShortestPath } from './graph';
import { parseBuildingNavigation } from './navigationData';
import {
  LOOKAHEAD_M,
  TURN_NOW_M,
  VoiceGuide,
  bearingDeg,
  buildGuidancePath,
  locateOnPath,
  pointAlongPath,
  type FloorPoint,
} from './voiceGuidance';

// Blender XY maps onto the Three.js floor as (x, -y); see modelAssets.test.ts.
const toFloor = (point: { x: number; y: number }): FloorPoint => ({ x: point.x, z: -point.y });

describe('voice guidance on the real building graph', { timeout: 30_000 }, () => {
  const navigation = parseBuildingNavigation(readFileSync(resolve('public', 'building_navigation.json'), 'utf8'));
  const graph = buildNavigationGraph(navigation);
  const pointsById = new Map(navigation.points.map((point) => [point.id, point]));
  const entrance = navigation.namedLocations?.Entrance;

  function walkRoute(destination: string) {
    const route = findShortestPath(graph, entrance!, destination);
    const floorPoints = route.points.map((id) => toFloor(pointsById.get(id)!));
    const path = buildGuidancePath(floorPoints);
    const guide = new VoiceGuide(path, 'the destination');
    const texts: string[] = [];
    // A walker who follows the instructions: 0.25 m steps at walking pace,
    // straight on to each corner, turning there (not cutting it).
    for (let along = 0, time = 0; along <= path.length; along += 0.25, time += 200) {
      const position = pointAlongPath(path, along);
      const progress = locateOnPath(path, position).along;
      const corner = path.turns.find((turn) => turn.along - progress > TURN_NOW_M);
      const ahead = pointAlongPath(path, Math.min(path.length, corner?.along ?? Infinity, progress + LOOKAHEAD_M));
      const headingDeg = along >= path.length - 0.01 ? 0 : bearingDeg(position, ahead);
      const cue = guide.next({ ...position, headingDeg }, time);
      if (cue) texts.push(cue.text);
    }
    return { route, path, texts };
  }

  it('turns the zigzag grid route to Room 100 into a few clear instructions', () => {
    const { route, path, texts } = walkRoute('x31y35');
    // The raw A* route has 16 grid instructions; spoken guidance needs far fewer.
    expect(route.instructions.length).toBeGreaterThan(10);
    expect(path.turns.length).toBeLessThanOrEqual(4);
    expect(texts[0]).toMatch(/^Starting navigation to the destination\. \d+ meters\.$/);
    expect(texts.filter((text) => /^(.* now|Now .*)\.$/.test(text))).toHaveLength(path.turns.length);
    // Walking the route correctly should not trigger corrections.
    expect(texts.filter((text) => /^(Turn left\.|Turn right\.|Turn around\.|Slightly|Drifting|Off route)/.test(text))).toEqual([]);
    expect(texts.length).toBeLessThan(15);
  });

  it('keeps long routes calm too', () => {
    const { path, texts } = walkRoute('x133y19');
    expect(path.length).toBeGreaterThan(60);
    expect(texts.filter((text) => /^(Slightly|Drifting|Off route)/.test(text))).toEqual([]);
    expect(texts.some((text) => / to go\.$/.test(text))).toBe(true);
  });
});
