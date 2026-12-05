/**
 * Voice guidance for walking a route without looking at the screen.
 *
 * The phone is held in front of the walker, so the camera forward direction is
 * the walker's facing. Each update compares that facing with the route and
 * produces at most one short English cue.
 *
 * Coordinates are the Three.js floor plane (x, z). Bearings follow the rest of
 * the app (NavigationArrow, NavigationTracker): degrees clockwise from -z, so a
 * positive relative angle means "to the right".
 */

export type FloorPoint = { x: number; z: number };

export type GuidancePose = FloorPoint & {
  /** Camera forward bearing in degrees, clockwise from -z. */
  headingDeg: number;
};

export type GuidanceTurn = {
  /** Distance along the path where the turn happens. */
  along: number;
  /** Signed turn angle, positive = right. For a shift, the side it moves to. */
  angleDeg: number;
  /** 'shift': two quick opposite turns, i.e. the path steps sideways and continues. */
  kind: 'turn' | 'shift';
};

export type GuidancePath = {
  points: FloorPoint[];
  /** cumulative[i] = path length from points[0] to points[i]. */
  cumulative: number[];
  length: number;
  turns: GuidanceTurn[];
};

export type PathLocation = {
  along: number;
  /** Signed sideways offset from the path, positive = walker is right of it. */
  lateral: number;
  distanceFromPath: number;
  /** Closest point on the path. */
  closest: FloorPoint;
};

export type CuePriority = 'urgent' | 'normal';

export type GuidanceCue = {
  key: string;
  text: string;
  priority: CuePriority;
  /** Optional haptic pattern for phones that support navigator.vibrate. */
  vibrate?: number[];
};

/** The A* grid route zigzags in 0.5 m steps; anything within this of a straight line is straight. */
export const PATH_SIMPLIFY_TOLERANCE_M = 0.6;
/** Direction changes smaller than this are not announced as turns. */
export const MIN_TURN_DEG = 25;
/** Turns closer together than this are announced as one. */
export const MERGE_TURNS_WITHIN_M = 2.5;
/** The walker is steered toward the route point this far ahead. */
export const LOOKAHEAD_M = 2;
export const TURN_PREALERT_M = 4;
export const TURN_NOW_M = 1.2;
/** Heading error that triggers a correction, and the error that counts as corrected again. */
export const HEADING_WARN_DEG = 20;
export const HEADING_OK_DEG = 12;
export const DRIFT_WARN_M = 0.7;
/** Stronger warning before useNavigation's 1.75 m deviation threshold recalculates the route. */
export const OFF_ROUTE_WARN_M = 1.3;
export const REMAINING_CALLOUT_STEP_M = 10;

const HEADING_REPEAT_MS = 3000;
const DRIFT_REPEAT_MS = 4000;
const OFF_ROUTE_REPEAT_MS = 4000;
const AFTER_TURN_QUIET_MS = 2000;

export function normalizeAngleDeg(angle: number): number {
  const wrapped = ((angle + 180) % 360 + 360) % 360 - 180;
  return wrapped === -180 ? 180 : wrapped;
}

export function bearingDeg(from: FloorPoint, to: FloorPoint): number {
  return (Math.atan2(to.x - from.x, -(to.z - from.z)) * 180 / Math.PI + 360) % 360;
}

/** Angle from the walker's facing to the target, positive = target is to the right. */
export function relativeBearingDeg(pose: GuidancePose, target: FloorPoint): number {
  return normalizeAngleDeg(bearingDeg(pose, target) - pose.headingDeg);
}

function distance(a: FloorPoint, b: FloorPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function distanceToSegment(point: FloorPoint, a: FloorPoint, b: FloorPoint): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz;
  if (lengthSq === 0) return distance(point, a);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSq));
  return Math.hypot(point.x - (a.x + t * dx), point.z - (a.z + t * dz));
}

/** Douglas-Peucker simplification that always keeps both end points. */
export function simplifyPath(points: FloorPoint[], tolerance = PATH_SIMPLIFY_TOLERANCE_M): FloorPoint[] {
  const deduped = points.filter((point, index) => index === 0 || distance(point, points[index - 1]) > 1e-6);
  if (deduped.length <= 2) return deduped;

  const keep = new Array<boolean>(deduped.length).fill(false);
  keep[0] = true;
  keep[deduped.length - 1] = true;
  const stack: Array<[number, number]> = [[0, deduped.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop()!;
    let farthest = -1;
    let farthestDistance = tolerance;
    for (let index = start + 1; index < end; index += 1) {
      const d = distanceToSegment(deduped[index], deduped[start], deduped[end]);
      if (d > farthestDistance) {
        farthest = index;
        farthestDistance = d;
      }
    }
    if (farthest !== -1) {
      keep[farthest] = true;
      stack.push([start, farthest], [farthest, end]);
    }
  }
  return deduped.filter((_, index) => keep[index]);
}

export function buildGuidancePath(routePoints: FloorPoint[], tolerance = PATH_SIMPLIFY_TOLERANCE_M): GuidancePath {
  const points = simplifyPath(routePoints, tolerance);
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1] + distance(points[index - 1], points[index]));
  }
  const rawTurns: GuidanceTurn[] = [];
  for (let index = 1; index < points.length - 1; index += 1) {
    const angleDeg = normalizeAngleDeg(
      bearingDeg(points[index], points[index + 1]) - bearingDeg(points[index - 1], points[index]),
    );
    if (Math.abs(angleDeg) >= MIN_TURN_DEG) rawTurns.push({ along: cumulative[index], angleDeg, kind: 'turn' });
  }
  return { points, cumulative, length: cumulative[cumulative.length - 1] ?? 0, turns: mergeCloseTurns(rawTurns) };
}

/**
 * "Turn right now... turn left now" one metre apart is confusing without sight.
 * Close turns become one cue: opposite turns that cancel out are a sideways
 * shift, otherwise the turns add up to one bigger turn.
 */
function mergeCloseTurns(turns: GuidanceTurn[]): GuidanceTurn[] {
  const merged: GuidanceTurn[] = [];
  for (const turn of turns) {
    const previous = merged[merged.length - 1];
    if (previous && turn.along - previous.along < MERGE_TURNS_WITHIN_M) {
      const net = normalizeAngleDeg(previous.angleDeg + turn.angleDeg);
      if (Math.abs(net) < MIN_TURN_DEG) {
        merged[merged.length - 1] = { along: previous.along, angleDeg: previous.angleDeg, kind: 'shift' };
      } else {
        merged[merged.length - 1] = { along: previous.along, angleDeg: net, kind: 'turn' };
      }
      continue;
    }
    merged.push(turn);
  }
  return merged;
}

/**
 * Projects the walker onto the path. `previousAlong` keeps progress from jumping
 * to an earlier or later part of the route where the path passes close by.
 */
export function locateOnPath(path: GuidancePath, position: FloorPoint, previousAlong?: number): PathLocation {
  const { points, cumulative } = path;
  if (points.length === 1) {
    return { along: 0, lateral: 0, distanceFromPath: distance(position, points[0]), closest: points[0] };
  }

  let best: (PathLocation & { score: number }) | null = null;
  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index];
    const b = points[index + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segmentLength = Math.hypot(dx, dz);
    if (segmentLength === 0) continue;
    const t = Math.max(0, Math.min(1, ((position.x - a.x) * dx + (position.z - a.z) * dz) / (segmentLength * segmentLength)));
    const closest = { x: a.x + t * dx, z: a.z + t * dz };
    const distanceFromPath = distance(position, closest);
    const along = cumulative[index] + t * segmentLength;
    // Cross product sign: with bearings measured clockwise from -z, a positive
    // value means the walker is on the right-hand side of the travel direction.
    const cross = dx * (position.z - a.z) - dz * (position.x - a.x);
    const side = cross === 0 ? 0 : cross > 0 ? 1 : -1;
    const jump = previousAlong === undefined ? 0 : Math.max(0, Math.abs(along - previousAlong) - 3);
    const score = distanceFromPath + 0.25 * jump;
    if (!best || score < best.score) {
      best = { along, lateral: side * distanceFromPath, distanceFromPath, closest, score };
    }
  }
  const { score: _score, ...location } = best!;
  void _score;
  return location;
}

export function pointAlongPath(path: GuidancePath, along: number): FloorPoint {
  const { points, cumulative } = path;
  if (along <= 0) return points[0];
  if (along >= path.length) return points[points.length - 1];
  for (let index = 1; index < points.length; index += 1) {
    if (cumulative[index] >= along) {
      const a = points[index - 1];
      const b = points[index];
      const span = cumulative[index] - cumulative[index - 1];
      const t = span === 0 ? 0 : (along - cumulative[index - 1]) / span;
      return { x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) };
    }
  }
  return points[points.length - 1];
}

function side(angleDeg: number): 'left' | 'right' {
  return angleDeg < 0 ? 'left' : 'right';
}

export function describeTurn(angleDeg: number, kind: GuidanceTurn['kind'] = 'turn'): string {
  if (kind === 'shift') return `step ${side(angleDeg)} and continue straight`;
  const abs = Math.abs(angleDeg);
  if (abs >= 150) return 'make a U-turn';
  if (abs < 60) return `bear ${side(angleDeg)}`;
  if (abs > 120) return `turn sharp ${side(angleDeg)}`;
  return `turn ${side(angleDeg)}`;
}

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function spokenMeters(meters: number): string {
  const rounded = Math.max(1, Math.round(meters));
  return rounded === 1 ? '1 meter' : `${rounded} meters`;
}

type HeadingState = 'ok' | 'slight-left' | 'slight-right' | 'left' | 'right' | 'around';

function classifyHeading(errorDeg: number, previous: HeadingState): HeadingState {
  const abs = Math.abs(errorDeg);
  const threshold = previous === 'ok' ? HEADING_WARN_DEG : HEADING_OK_DEG;
  if (abs < threshold) return 'ok';
  if (abs >= 150) return 'around';
  if (abs >= 55) return side(errorDeg);
  return errorDeg < 0 ? 'slight-left' : 'slight-right';
}

const HEADING_TEXT: Record<Exclude<HeadingState, 'ok'>, string> = {
  around: 'Turn around.',
  left: 'Turn left.',
  right: 'Turn right.',
  'slight-left': 'Slightly left.',
  'slight-right': 'Slightly right.',
};

/**
 * Stateful cue generator for one route. Time is passed in so it is testable.
 * Call `next` on every pose update; when the speaker is busy only urgent cues
 * are returned, and a cue counts as spoken only once it has been returned.
 */
export class VoiceGuide {
  private readonly path: GuidancePath;
  private readonly destinationName: string;
  private along = 0;
  private started = false;
  private readonly spokenAt = new Map<string, number>();
  private readonly prealerted = new Set<number>();
  private readonly turnAnnounced = new Set<number>();
  private headingState: HeadingState = 'ok';
  private headingCorrected = false;
  private quietUntil = 0;
  private lastRemainingBucket: number | null = null;

  constructor(path: GuidancePath, destinationName: string, private readonly announceStart = true) {
    this.path = path;
    this.destinationName = destinationName;
  }

  get pathLength(): number {
    return this.path.length;
  }

  next(pose: GuidancePose, now: number, speakerBusy = false): GuidanceCue | null {
    const location = locateOnPath(this.path, pose, this.started ? this.along : 0);
    this.along = Math.max(this.along - 1, location.along);
    const remaining = Math.max(0, this.path.length - this.along);

    const cue = this.pickCue(pose, location, remaining, now);
    if (!cue || (speakerBusy && cue.priority !== 'urgent')) return null;
    this.commit(cue, now);
    return cue;
  }

  private commit(cue: GuidanceCue, now: number) {
    this.spokenAt.set(cue.key, now);
    if (cue.key === 'start') this.started = true;
    const turnMatch = /^turn-(pre|now):(\d+)$/.exec(cue.key);
    if (turnMatch) {
      const index = Number(turnMatch[2]);
      if (turnMatch[1] === 'pre') this.prealerted.add(index);
      else {
        this.turnAnnounced.add(index);
        this.prealerted.add(index);
        this.quietUntil = now + AFTER_TURN_QUIET_MS;
        this.headingState = 'ok';
        this.headingCorrected = false;
      }
    }
    if (cue.key.startsWith('heading:')) {
      const state = cue.key.slice('heading:'.length) as HeadingState;
      this.headingCorrected = state !== 'ok';
    }
    if (cue.key.startsWith('remaining:')) this.lastRemainingBucket = Number(cue.key.slice('remaining:'.length));
  }

  private recentlySpoken(key: string, now: number, windowMs: number): boolean {
    const at = this.spokenAt.get(key);
    return at !== undefined && now - at < windowMs;
  }

  private pickCue(pose: GuidancePose, location: PathLocation, remaining: number, now: number): GuidanceCue | null {
    if (!this.started) {
      this.lastRemainingBucket = Math.floor(remaining / REMAINING_CALLOUT_STEP_M);
      if (!this.announceStart) {
        this.started = true;
      } else {
        return {
          key: 'start',
          text: `Starting navigation to ${this.destinationName}. ${spokenMeters(this.path.length)}.`,
          priority: 'urgent',
        };
      }
    }

    // 1. Far from the route: get back to it before anything else.
    if (location.distanceFromPath >= OFF_ROUTE_WARN_M) {
      if (this.recentlySpoken('off-route', now, OFF_ROUTE_REPEAT_MS)) return null;
      const toPath = relativeBearingDeg(pose, location.closest);
      const direction = Math.abs(toPath) >= 150
        ? 'behind you'
        : Math.abs(toPath) < 30 ? 'ahead' : `to your ${side(toPath)}`;
      return {
        key: 'off-route',
        text: `Off route. The path is ${direction}.`,
        priority: 'urgent',
        vibrate: [400],
      };
    }

    // 2. Turns: a pre-alert, then "now" when the walker reaches the corner.
    for (let index = 0; index < this.path.turns.length; index += 1) {
      const turn = this.path.turns[index];
      const distanceToTurn = turn.along - this.along;
      if (distanceToTurn < -TURN_NOW_M) continue;
      if (distanceToTurn <= TURN_NOW_M && !this.turnAnnounced.has(index)) {
        const text = turn.kind === 'shift'
          ? `Now ${describeTurn(turn.angleDeg, 'shift')}`
          : `${capitalize(describeTurn(turn.angleDeg))} now`;
        return {
          key: `turn-now:${index}`,
          text: `${text}.`,
          priority: 'urgent',
          vibrate: [150, 80, 150],
        };
      }
      if (distanceToTurn <= TURN_PREALERT_M && distanceToTurn > TURN_NOW_M + 1 && !this.prealerted.has(index)) {
        return {
          key: `turn-pre:${index}`,
          text: turn.kind === 'shift'
            ? `In ${spokenMeters(distanceToTurn)}, the path shifts ${side(turn.angleDeg)}.`
            : `In ${spokenMeters(distanceToTurn)}, ${describeTurn(turn.angleDeg)}.`,
          priority: 'normal',
        };
      }
      break;
    }

    // 3. Facing: steer toward the route point a short distance ahead.
    const nextTurn = this.path.turns.find((turn, index) => !this.turnAnnounced.has(index) && turn.along > this.along);
    const lookahead = nextTurn ? Math.min(this.along + LOOKAHEAD_M, nextTurn.along) : this.along + LOOKAHEAD_M;
    const target = pointAlongPath(this.path, Math.max(lookahead, this.along + 0.5));
    if (distance(pose, target) > 0.3 && now >= this.quietUntil) {
      const previous = this.headingState;
      this.headingState = classifyHeading(relativeBearingDeg(pose, target), previous);
      if (this.headingState !== 'ok') {
        const key = `heading:${this.headingState}`;
        if (this.headingState !== previous || !this.recentlySpoken(key, now, HEADING_REPEAT_MS)) {
          return { key, text: HEADING_TEXT[this.headingState], priority: previous === 'ok' ? 'urgent' : 'normal' };
        }
        return null;
      }
      if (this.headingCorrected) {
        return { key: 'heading:ok', text: 'Straight ahead.', priority: 'normal' };
      }
    }

    // 4. Sideways drift while walking roughly the right way.
    if (Math.abs(location.lateral) >= DRIFT_WARN_M) {
      const drift = location.lateral > 0 ? 'right' : 'left';
      const key = `drift:${drift}`;
      if (!this.recentlySpoken(key, now, DRIFT_REPEAT_MS)) {
        return {
          key,
          text: `Drifting ${drift}. Step ${drift === 'right' ? 'left' : 'right'}.`,
          priority: 'normal',
        };
      }
    }

    // 5. Progress. Skipped close to a turn, where the turn cue matters more.
    const bucket = Math.floor(remaining / REMAINING_CALLOUT_STEP_M);
    if (this.lastRemainingBucket !== null && bucket < this.lastRemainingBucket && remaining > 3) {
      const turnSoon = nextTurn !== undefined && nextTurn.along - this.along <= TURN_PREALERT_M + 2;
      if (turnSoon) {
        this.lastRemainingBucket = bucket;
      } else {
        return { key: `remaining:${bucket}`, text: `${spokenMeters(remaining)} to go.`, priority: 'normal' };
      }
    }
    if (remaining <= 5 && remaining > 1.5 && !this.spokenAt.has('near-destination')) {
      return {
        key: 'near-destination',
        text: capitalize(`${this.destinationName} is ${spokenMeters(remaining)} ahead.`),
        priority: 'normal',
      };
    }
    return null;
  }
}
