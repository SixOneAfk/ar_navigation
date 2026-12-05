import { useEffect, useRef, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { WorldNavigationPoint } from '../navigation/navigationData';
import { createDebugLogger } from '../utils/debugLogger';
import type { GuidancePose } from '../navigation/voiceGuidance';

type NavigationTrackerProps = {
  initialPosition: THREE.Vector3 | null;
  points: WorldNavigationPoint[];
  onPlayerPosition: (position: THREE.Vector3) => void;
  onPlayerHeading?: (heading: number) => void;
  /** Receives the latest floor position and facing for voice guidance. */
  poseRef?: MutableRefObject<GuidancePose | null>;
};

const POSITION_SAMPLE_INTERVAL_SECONDS = 0.1;

export function NavigationTracker({
  initialPosition,
  points,
  onPlayerPosition,
  onPlayerHeading,
  poseRef,
}: NavigationTrackerProps) {
  const { camera } = useThree();
  const initializedRef = useRef(false);
  const sampleElapsedRef = useRef(0);
  const logger = useRef(createDebugLogger({ enabled: true }));
  const forward = useRef(new THREE.Vector3());

  useEffect(() => {
    if (initializedRef.current || !initialPosition) return;
    camera.position.copy(initialPosition);
    initializedRef.current = true;
    console.log('[SPAWN DEBUG] Player position after initialization:', camera.position.toArray());
    logger.current.info(
      'NavigationTracker',
      [
        '[NAVIGATION] Initial player position',
        `  THREE.js world: X=${camera.position.x.toFixed(3)}m Y=${camera.position.y.toFixed(3)}m Z=${camera.position.z.toFixed(3)}m`,
      ].join('\n'),
    );
  }, [camera, initialPosition]);

  useFrame((_, delta) => {
    if (points.length === 0) return;
    sampleElapsedRef.current += delta;
    if (sampleElapsedRef.current < POSITION_SAMPLE_INTERVAL_SECONDS) return;
    sampleElapsedRef.current %= POSITION_SAMPLE_INTERVAL_SECONDS;
    onPlayerPosition(camera.position);
    if (onPlayerHeading || poseRef) {
      forward.current.set(0, 0, -1).applyQuaternion(camera.quaternion);
      const headingDeg = (Math.atan2(forward.current.x, -forward.current.z) * 180 / Math.PI + 360) % 360;
      onPlayerHeading?.(headingDeg);
      if (poseRef) poseRef.current = { x: camera.position.x, z: camera.position.z, headingDeg };
    }
  });

  return null;
}