import { act, renderHook } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationPath } from '../navigation/graph';
import type { WorldNavigationPoint } from '../navigation/navigationData';
import type { GuidancePose } from '../navigation/voiceGuidance';
import type { Speaker } from '../utils/speech';
import { VOICE_UPDATE_INTERVAL_MS, useVoiceGuidance } from './useVoiceGuidance';

const worldPoints: WorldNavigationPoint[] = [
  { id: 'A', position: new THREE.Vector3(0, 1.6, 0) },
  { id: 'B', position: new THREE.Vector3(0, 1.6, -10) },
  { id: 'C', position: new THREE.Vector3(6, 1.6, -10) },
];

const route: NavigationPath = {
  start: 'A',
  destination: 'C',
  points: ['A', 'B', 'C'],
  distanceMeters: 16,
  directions: [],
  instructions: [],
};

function fakeSpeaker() {
  const spoken: Array<{ text: string; interrupt: boolean }> = [];
  const speaker: Speaker = {
    supported: true,
    speak: (text, options) => spoken.push({ text, interrupt: options?.interrupt ?? false }),
    isSpeaking: () => false,
    cancel: vi.fn(),
    unlock: vi.fn(),
  };
  return { speaker, spoken };
}

describe('useVoiceGuidance', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(initialRoute: NavigationPath | null = route) {
    const { speaker, spoken } = fakeSpeaker();
    const poseRef = { current: { x: 0, z: 0, headingDeg: 0 } as GuidancePose | null };
    const hook = renderHook(
      (props: { route: NavigationPath | null; routeMessage: string | null }) => useVoiceGuidance({
        route: props.route,
        worldPoints,
        destinationName: 'Room 101',
        routeMessage: props.routeMessage,
        poseRef,
        speaker,
      }),
      { initialProps: { route: initialRoute, routeMessage: null as string | null } },
    );
    return { hook, speaker, spoken, poseRef };
  }

  it('stays silent until enabled, then unlocks speech from the click and starts the route', () => {
    const { hook, speaker, spoken } = setup();
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS * 4));
    expect(spoken).toEqual([]);

    act(() => hook.result.current.toggle());
    expect(speaker.unlock).toHaveBeenCalledTimes(1);
    expect(hook.result.current.enabled).toBe(true);

    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS));
    expect(spoken).toEqual([{ text: 'Starting navigation to Room 101. 16 meters.', interrupt: true }]);
    expect(hook.result.current.lastUtterance).toBe('Starting navigation to Room 101. 16 meters.');
  });

  it('steers the walker from the live pose', () => {
    const { hook, spoken, poseRef } = setup();
    act(() => hook.result.current.toggle());
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS));
    poseRef.current = { x: 0, z: -1, headingDeg: 90 };
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS));
    expect(spoken.at(-1)?.text).toBe('Turn left.');
  });

  it('speaks arrival and recalculation messages, without restarting the intro on recalculation', () => {
    const { hook, spoken } = setup();
    act(() => hook.result.current.toggle());
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS));
    spoken.length = 0;

    hook.rerender({ route, routeMessage: 'You have left the route. Recalculating...' });
    hook.rerender({ route: { ...route }, routeMessage: 'You have left the route. Recalculating...' });
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS));
    expect(spoken.map((item) => item.text)).toEqual(['You have left the route. Recalculating...']);

    hook.rerender({ route: null, routeMessage: 'You have arrived at Room 101.' });
    expect(spoken.at(-1)).toEqual({ text: 'You have arrived at Room 101.', interrupt: true });
  });

  it('stops speaking when turned off', () => {
    const { hook, speaker, spoken } = setup();
    act(() => hook.result.current.toggle());
    act(() => hook.result.current.toggle());
    expect(speaker.cancel).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(VOICE_UPDATE_INTERVAL_MS * 4));
    expect(spoken).toEqual([]);
  });
});
