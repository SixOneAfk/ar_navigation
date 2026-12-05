import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { NavigationPath } from '../navigation/graph';
import type { WorldNavigationPoint } from '../navigation/navigationData';
import { VoiceGuide, buildGuidancePath, type FloorPoint, type GuidancePose } from '../navigation/voiceGuidance';
import { createSpeaker, type Speaker } from '../utils/speech';

/** How often the walker's pose is checked against the route. */
export const VOICE_UPDATE_INTERVAL_MS = 250;

function routeFloorPoints(
  route: NavigationPath,
  pointPositions: ReadonlyMap<string, { x: number; z: number }>,
): FloorPoint[] {
  return route.points
    .map((id) => pointPositions.get(id))
    .filter((position) => position !== undefined)
    .map((position) => ({ x: position.x, z: position.z }));
}

type WakeLockSentinelLike = { release(): Promise<void> };

type UseVoiceGuidanceOptions = {
  route: NavigationPath | null;
  worldPoints: WorldNavigationPoint[];
  destinationName: string | null;
  /** Latest navigation message (arrival, recalculation), spoken when it changes. */
  routeMessage: string | null;
  /** Filled by NavigationTracker ~10 times per second. */
  poseRef: RefObject<GuidancePose | null>;
  /** Injectable for tests. */
  speaker?: Speaker;
};

export function useVoiceGuidance({
  route,
  worldPoints,
  destinationName,
  routeMessage,
  poseRef,
  speaker: providedSpeaker,
}: UseVoiceGuidanceOptions) {
  const speaker = useMemo(() => providedSpeaker ?? createSpeaker(), [providedSpeaker]);
  const [enabled, setEnabled] = useState(false);
  const [lastUtterance, setLastUtterance] = useState<string | null>(null);
  const guideRef = useRef<VoiceGuide | null>(null);
  const previousRouteRef = useRef<NavigationPath | null>(null);

  const say = useCallback((text: string, interrupt: boolean, vibrate?: number[]) => {
    speaker.speak(text, { interrupt });
    setLastUtterance(text);
    if (vibrate && typeof navigator !== 'undefined') navigator.vibrate?.(vibrate);
  }, [speaker]);

  // A new route object means a new destination or a recalculation.
  const pointPositions = useMemo(
    () => new Map(worldPoints.map((point) => [point.id, point.position])),
    [worldPoints],
  );
  useEffect(() => {
    const previous = previousRouteRef.current;
    previousRouteRef.current = route;
    if (!route) {
      guideRef.current = null;
      return;
    }
    const floorPoints = routeFloorPoints(route, pointPositions);
    if (floorPoints.length < 2) {
      guideRef.current = null;
      return;
    }
    // Same destination again = recalculated after leaving the route; the
    // "Recalculating" message is already spoken, so skip the intro.
    const isRecalculation = previous !== null && previous.destination === route.destination;
    guideRef.current = new VoiceGuide(
      buildGuidancePath(floorPoints),
      destinationName ?? 'your destination',
      !isRecalculation,
    );
  }, [destinationName, pointPositions, route]);

  // Speak navigation messages such as "You have arrived at Room 101."
  const lastMessageRef = useRef<string | null>(null);
  useEffect(() => {
    if (routeMessage === lastMessageRef.current) return;
    lastMessageRef.current = routeMessage;
    if (enabled && routeMessage) say(routeMessage, true, [300, 100, 300]);
  }, [enabled, routeMessage, say]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => {
      const guide = guideRef.current;
      const pose = poseRef.current;
      if (!guide || !pose) return;
      const cue = guide.next(pose, performance.now(), speaker.isSpeaking());
      if (cue) say(cue.text, cue.priority === 'urgent', cue.vibrate);
    }, VOICE_UPDATE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, poseRef, say, speaker]);

  // Keep the screen (and with it sensors and speech) awake while guiding.
  useEffect(() => {
    if (!enabled) return;
    const wakeLock = (navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
    }).wakeLock;
    if (!wakeLock) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let disposed = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      wakeLock.request('screen').then((next) => {
        if (disposed) void next.release();
        else sentinel = next;
      }).catch(() => undefined);
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', acquire);
      void sentinel?.release();
    };
  }, [enabled]);

  const toggle = useCallback(() => {
    if (enabled) {
      speaker.cancel();
      setEnabled(false);
      setLastUtterance(null);
      return;
    }
    // Must run inside the click handler for mobile browsers to allow speech.
    speaker.unlock();
    setLastUtterance('Voice guidance on.');
    // Start the current route from the beginning so the intro is spoken.
    if (guideRef.current && route) {
      guideRef.current = new VoiceGuide(
        buildGuidancePath(routeFloorPoints(route, pointPositions)),
        destinationName ?? 'your destination',
      );
    }
    setEnabled(true);
  }, [destinationName, enabled, pointPositions, route, speaker]);

  useEffect(() => () => speaker.cancel(), [speaker]);

  return { supported: speaker.supported, enabled, toggle, lastUtterance };
}
