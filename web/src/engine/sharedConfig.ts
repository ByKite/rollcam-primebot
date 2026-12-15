import CONFIG from '../../../shared/rollcam_config.json';
import SDK_MANIFEST from '../../../shared/sdk_contract_manifest.json';

export { CONFIG, SDK_MANIFEST };
export const CONFIG_VERSION = CONFIG.config_version;
export const STUDIO_SCENES = CONFIG.studio_scenes;
export const ROBOT_SPECS = CONFIG.robots;
export type RobotModel = keyof typeof ROBOT_SPECS;
export type StudioScene = Extract<keyof typeof STUDIO_SCENES, `desk_${number}`>;
export type ControlHz = 25 | 50 | 100;
export const DEFAULT_SCENE = STUDIO_SCENES.default as StudioScene;

export function headroom(scene: StudioScene) {
  const table = STUDIO_SCENES[scene]?.table_top;
  if (!table) throw new RangeError('invalid scene');
  const actualM = table.z[0];
  const requiredM = +(ROBOT_SPECS.t1_pro.quad_envelope_top_m + CONFIG.vertical_clearance_margin_m).toFixed(8);
  const deficitM = Math.max(0, +(requiredM - actualM).toFixed(8));
  return {
    headroomStatus: deficitM ? 'HEADROOM_BLOCKED' as const : 'HEADROOM_PASS' as const,
    headroomDetail: { requiredM, actualM, deficitM },
  };
}
