export const BUILDING_MODEL_NAME = 'Floor 1__full_GRAPH_removed_fence.glb';
export const BUILDING_MODEL_URL = `${import.meta.env.BASE_URL}${encodeURIComponent(BUILDING_MODEL_NAME)}`;
export const BUILDING_MODEL_POSITION: [number, number, number] = [0, 0, -4];
export const WALL_POSE_ENABLED = false;
export const WALL_POSE_PAUSED_MESSAGE = 'Wall pose is paused: the legacy catalog does not match the active building model. Floor tracking is unaffected.';
