import { describe, expect, it } from 'vitest';
import {
  VoiceGuide,
  buildGuidancePath,
  describeTurn,
  locateOnPath,
  relativeBearingDeg,
  simplifyPath,
  type FloorPoint,
  type GuidanceCue,
  type GuidancePose,
} from './voiceGuidance';

// Facing -z is bearing 0 ("north"); +x is to the right (bearing 90).
const NORTH = 0;
const EAST = 90;

/** Straight 10 m north, then a right turn and 6 m east. */
const L_ROUTE: FloorPoint[] = [
  { x: 0, z: 0 },
  { x: 0, z: -10 },
  { x: 6, z: -10 },
];

/** Same L-shape as the A* grid produces it: 0.5 m steps. */
function gridSteps(points: FloorPoint[], step = 0.5): FloorPoint[] {
  const result: FloorPoint[] = [points[0]];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const count = Math.round(Math.hypot(to.x - from.x, to.z - from.z) / step);
    for (let s = 1; s <= count; s += 1) {
      result.push({ x: from.x + (to.x - from.x) * s / count, z: from.z + (to.z - from.z) * s / count });
    }
  }
  return result;
}

function pose(x: number, z: number, headingDeg: number): GuidancePose {
  return { x, z, headingDeg };
}

/** Runs the guide like the hook does and returns every cue text. */
function walk(guide: VoiceGuide, poses: GuidancePose[], stepMs = 500): GuidanceCue[] {
  const cues: GuidanceCue[] = [];
  poses.forEach((p, index) => {
    const cue = guide.next(p, index * stepMs);
    if (cue) cues.push(cue);
  });
  return cues;
}

describe('geometry', () => {
  it('measures relative bearing positive to the right', () => {
    expect(relativeBearingDeg(pose(0, 0, NORTH), { x: 5, z: 0 })).toBeCloseTo(90);
    expect(relativeBearingDeg(pose(0, 0, NORTH), { x: -5, z: 0 })).toBeCloseTo(-90);
    expect(relativeBearingDeg(pose(0, 0, EAST), { x: 0, z: -5 })).toBeCloseTo(-90);
    expect(Math.abs(relativeBearingDeg(pose(0, 0, NORTH), { x: 0, z: 5 }))).toBeCloseTo(180);
  });

  it('straightens grid zigzags but keeps real corners', () => {
    // A diagonal corridor walked as a 0.5 m staircase.
    const staircase: FloorPoint[] = [];
    for (let i = 0; i <= 10; i += 1) {
      staircase.push({ x: i * 0.5, z: -i * 0.5 });
      staircase.push({ x: i * 0.5, z: -(i + 1) * 0.5 });
    }
    expect(simplifyPath(staircase)).toHaveLength(2);
    expect(buildGuidancePath(staircase).turns).toHaveLength(0);

    const path = buildGuidancePath(gridSteps(L_ROUTE));
    expect(path.points).toEqual(L_ROUTE);
    expect(path.length).toBeCloseTo(16);
    expect(path.turns).toHaveLength(1);
    expect(path.turns[0].along).toBeCloseTo(10);
    expect(path.turns[0].angleDeg).toBeCloseTo(90);
  });

  it('announces a short sideways step as one shift, not two turns', () => {
    // North 6 m, step 2 m right, continue north. (A 1 m step over 12 m is
    // within the straightening tolerance and is simply "straight".)
    const jog: FloorPoint[] = [{ x: 0, z: 0 }, { x: 0, z: -6 }, { x: 2, z: -6 }, { x: 2, z: -12 }];
    const path = buildGuidancePath(gridSteps(jog));
    expect(path.turns).toEqual([{ along: 6, angleDeg: 90, kind: 'shift' }]);

    const guide = new VoiceGuide(path, 'Room 101', false);
    const texts = walk(guide, [2, 3, 4, 5].map((z) => pose(0, -z, NORTH))).map((cue) => cue.text);
    expect(texts).toEqual(['In 4 meters, the path shifts right.', 'Now step right and continue straight.']);
  });

  it('adds up two close turns in the same direction', () => {
    // Right, then right again 1 m later: effectively a U-turn.
    const uTurn: FloorPoint[] = [{ x: 0, z: 0 }, { x: 0, z: -6 }, { x: 1, z: -6 }, { x: 1, z: 0 }];
    const [turn] = buildGuidancePath(uTurn).turns;
    expect(turn.kind).toBe('turn');
    expect(Math.abs(turn.angleDeg)).toBeCloseTo(180);
    expect(describeTurn(turn.angleDeg)).toBe('make a U-turn');
  });

  it('reports which side of the route the walker is on', () => {
    const path = buildGuidancePath(L_ROUTE);
    expect(locateOnPath(path, { x: 1, z: -4 }).lateral).toBeCloseTo(1);
    expect(locateOnPath(path, { x: -1, z: -4 }).lateral).toBeCloseTo(-1);
    // On the eastbound leg, the right-hand side is +z.
    expect(locateOnPath(path, { x: 3, z: -9 }).lateral).toBeCloseTo(1);
    expect(locateOnPath(path, { x: 0.2, z: -4 }).along).toBeCloseTo(4);
  });

  it('names turns by size', () => {
    expect(describeTurn(90)).toBe('turn right');
    expect(describeTurn(-90)).toBe('turn left');
    expect(describeTurn(40)).toBe('bear right');
    expect(describeTurn(-130)).toBe('turn sharp left');
    expect(describeTurn(170)).toBe('make a U-turn');
  });
});

describe('VoiceGuide', () => {
  it('announces the route first, then stays quiet while walking straight on it', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101');
    const cues = walk(guide, [pose(0, 0, NORTH), pose(0, -1, NORTH), pose(0, -2, NORTH), pose(0, -3, NORTH)]);
    expect(cues.map((cue) => cue.text)).toEqual(['Starting navigation to Room 101. 16 meters.']);
  });

  it('tells the walker which way to turn when facing the wrong way', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    expect(guide.next(pose(0, -1, EAST), 0)?.text).toBe('Turn left.');
    expect(guide.next(pose(0, -1, 180), 100)?.text).toBe('Turn around.');
    expect(guide.next(pose(0, -1, -35), 200)?.text).toBe('Slightly right.');
    // Back on course: one confirmation, then silence.
    expect(guide.next(pose(0, -1, NORTH), 300)?.text).toBe('Straight ahead.');
    expect(guide.next(pose(0, -1.2, NORTH), 400)).toBeNull();
  });

  it('does not chatter on small heading wobble (hysteresis)', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    const wobble = [15, -15, 18, -18, 10].map((heading, index) => pose(0, -1 - index * 0.2, heading));
    expect(walk(guide, wobble)).toEqual([]);
  });

  it('repeats a correction while it is ignored, but not on every update', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    const cues = walk(guide, Array.from({ length: 10 }, () => pose(0, -1, EAST)), 500);
    // 0 ms, then every 3 s.
    expect(cues.map((cue) => cue.text)).toEqual(['Turn left.', 'Turn left.']);
  });

  it('pre-alerts and then calls the turn at the corner', () => {
    const guide = new VoiceGuide(buildGuidancePath(gridSteps(L_ROUTE)), 'Room 101', false);
    const poses = [5, 6, 7, 8, 9, 9.5].map((z) => pose(0, -z, NORTH));
    const texts = walk(guide, poses).map((cue) => cue.text);
    expect(texts).toEqual(['In 4 meters, turn right.', 'Turn right now.']);
  });

  it('warns about sideways drift with the side to correct to', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    // Facing along the route but 0.9 m to the right of it.
    expect(guide.next(pose(0.9, -3, -8), 0)?.text).toBe('Drifting right. Step left.');
    expect(guide.next(pose(0.9, -3.3, -8), 500)).toBeNull();
    const left = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    expect(left.next(pose(-0.9, -3, 8), 0)?.text).toBe('Drifting left. Step right.');
  });

  it('warns urgently when the walker is off the route', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    const cue = guide.next(pose(-1.5, -4, NORTH), 0);
    expect(cue).toMatchObject({ text: 'Off route. The path is to your right.', priority: 'urgent' });
  });

  it('only urgent cues interrupt while the speaker is busy', () => {
    const guide = new VoiceGuide(buildGuidancePath(L_ROUTE), 'Room 101', false);
    // Drift is "normal": dropped while busy, still spoken once the speaker is free.
    expect(guide.next(pose(0.9, -3, -8), 0, true)).toBeNull();
    expect(guide.next(pose(0.9, -3, -8), 100)?.text).toBe('Drifting right. Step left.');
    // Turning the wrong way is urgent and gets through.
    expect(guide.next(pose(0, -3, 180), 200, true)?.text).toBe('Turn around.');
  });

  it('calls out remaining distance and the approaching destination', () => {
    const route: FloorPoint[] = [{ x: 0, z: 0 }, { x: 0, z: -24 }];
    const guide = new VoiceGuide(buildGuidancePath(route), 'Room 101', false);
    const poses = Array.from({ length: 22 }, (_, index) => pose(0, -(index + 1), NORTH));
    const texts = walk(guide, poses).map((cue) => cue.text);
    expect(texts).toEqual(['19 meters to go.', '9 meters to go.', 'Room 101 is 5 meters ahead.']);
  });
});
