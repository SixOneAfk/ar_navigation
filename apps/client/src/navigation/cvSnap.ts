import type { WorldNavigationPoint } from './navigationData';

export type CvLocalizationReference = {
  id: string;
  pointId: string;
  facingTarget: string | null;
};

export function resolveCvLocalizationSnap(
  reference: CvLocalizationReference,
  worldPoints: WorldNavigationPoint[],
): { position: WorldNavigationPoint['position']; facingTarget: WorldNavigationPoint['position'] | null } {
  const position = worldPoints.find((point) => point.id === reference.pointId)?.position;
  if (!position) {
    throw new Error(`Localization reference ${reference.id}: graph point ${reference.pointId} is unavailable.`);
  }

  const facingTarget = reference.facingTarget
    ? worldPoints.find((point) => point.id === reference.facingTarget)?.position
    : undefined;
  if (reference.facingTarget && !facingTarget) {
    throw new Error(`Localization reference ${reference.id}: facing point ${reference.facingTarget} is unavailable.`);
  }
  if (facingTarget && facingTarget.x === position.x && facingTarget.z === position.z) {
    throw new Error(`Localization reference ${reference.id}: facing point must differ from its position.`);
  }

  return { position, facingTarget: facingTarget ?? null };
}
