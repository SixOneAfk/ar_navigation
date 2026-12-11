export const BUILDING_MODEL_NAME = 'Test T_with_poles.glb';
export const BUILDING_MODEL_URL = `${import.meta.env.BASE_URL}${encodeURIComponent(BUILDING_MODEL_NAME)}`;
export const BUILDING_MODEL_POSITION: [number, number, number] = [0, 0, -4];
export const NAVIGATION_ASSET_NAME = 'T_navigation.json';
export const TEST_START_POINT_ID = 'x10y12';
export const TEST_FACING_POINT_ID = 'x10y13';
export const WALL_POSE_ENABLED = false;
export const WALL_POSE_PAUSED_MESSAGE = 'Wall pose is paused: the legacy catalog does not match the active building model. Floor tracking is unaffected.';
