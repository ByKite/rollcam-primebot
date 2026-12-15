import CONFIG from '../../../shared/rollcam_config.json';
import {
  DEFAULT_SCENE, ROBOT_SPECS, SDK_MANIFEST, STUDIO_SCENES as scenes, headroom,
  type RobotModel, type StudioScene, type ControlHz,
} from './sharedConfig';

export * from './sharedConfig';
export const STUDIO_TARGETS = scenes.targets;
export const SAFETY_CORRIDOR_CLEARANCE_M = CONFIG.corridor_margin_m;
const { t1_pro: t1, q1 } = ROBOT_SPECS;
const { planner: rail, limits, deadzone, isolation_2dof: model } = CONFIG;
const { interfaces: api, enums } = SDK_MANIFEST;
const actionsByName = enums.McAction;
const actionNames = new Map(Object.entries({ ...actionsByName, ...enums.Q1McAction }).map(([k, v]) => [v, k]));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const halfUp = (v: number) => Math.floor(v + 0.5);

export type ShotPrimitiveKind = 'dolly_in' | 'dolly_out' | 'orbit_crane' | 'low_angle_reveal' | 'follow_cut';
export type TallyState = 'standby' | 'countdown' | 'recording' | 'fault';

export class SafetyRejectionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'SafetyRejectionError';
  }
}

export interface BomItem {
  item: string;
  spec: string;
  weightG: number;
  role: string;
  priceRmb: number;
}

export const HDK_BOM_ITEMS: BomItem[] = [
  {
    item: '入门款三轴磁吸手机防抖云台（含磁吸手机夹）',
    spec: '3 轴无刷电机 + 磁吸快拆夹（约 285 g）',
    weightG: 285,
    role: '物理隔离底盘滚动与步态微振，锁定地平线（平移与角度分立仿真，实机衰减待赛程二标定）',
    priceRmb: 149,
  },
  {
    item: 'XT30 转 USB-C 12V→5V/3A 稳压供电线',
    spec: '接入原厂 SetExt12vPower XT30 扩展口（约 28 g）',
    weightG: 28,
    role: '机身统一供电，支持软件急停一键断电（连续录制时长与温升列入赛程二真机验收）',
    priceRmb: 18,
  },
  {
    item: 'CNC 铝合金 1/4" 快拆转接板 + 4×M3 硅胶减振垫与理线扎带',
    spec: '40A 硅胶减振垫 + 无损胸/背扩展安装位（约 67 g）',
    weightG: 67,
    role: '缓冲高频轮毂共振并固定走线，不干涉腿部关节与四足折叠形态',
    priceRmb: 32,
  },
];

export interface ShotPrimitive {
  kind: ShotPrimitiveKind;
  target: keyof typeof STUDIO_TARGETS;
  startHeightM: number;
  endHeightM: number;
  startDistanceM: number;
  endDistanceM: number;
  orbitRadiusM: number;
  arcDeg: number;
  durationS: number;
  holdFreezeS: number;
  useQuadruped: boolean;
  neckLightEnable: boolean;
  focalMm: number;
  labelZh: string;
}

export interface TrajectoryPoint {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  forwardVelocity: number;
  lateralVelocity: number;
  angularVelocity: number;
  level: number;
  action: number;
  actionName: string;
  phase: string;
  neckLightBrightness: number;
  neckLightEnable: boolean;
  tallyState: TallyState;
  clearanceM: number;
  focalMm: number;
  imuRawRms: number;
  gimbalResidualRms: number;
  imuWarning: boolean;
}

export interface RosTraceItem {
  t: number;
  channel: string;
  kind: 'service' | 'topic';
  summary: string;
  payload: Record<string, unknown>;
}

export interface ChartSample {
  t: number;
  speed: number;
  heightCm: number;
  imuRaw: number;
  gimbalRes: number;
  neckLight: number;
}

export interface StudioPreset {
  id: string;
  label: string;
  shortTag: string;
  prompt: string;
  badge: string;
  scene: StudioScene;
  robotModel?: RobotModel;
}

export const PRESET_SHOTS: StudioPreset[] = [
  { id: 'low_dolly', label: '低机位推进', shortTag: '推进+环绕120°', badge: '主镜头', scene: DEFAULT_SCENE,
    prompt: '低机位推进到咖啡杯，缓升1米环绕120°定格' },
  { id: 'orbit_crane', label: '升降环绕', shortTag: 'WBC 0.55→1.0m', badge: 'WBC', scene: DEFAULT_SCENE,
    prompt: '手冲壶0.55米缓升至1.0米环绕150°主光补亮定格' },
  { id: 'under_desk_reveal', label: '桌底仰拍', shortTag: '四足探入', badge: '62 cm', scene: 'desk_62', robotModel: 't1_pro',
    prompt: '四足46厘米桌底极低机位仰拍穿过展示咖啡吧台' },
  { id: 'follow_cut', label: '跟拍切镜', shortTag: '双机位转场', badge: '转场', scene: DEFAULT_SCENE,
    prompt: '沿料理台跟拍切镜：从手冲壶平滑转场到桌搭特写定格' },
  { id: 'dolly_out', label: '拉远', shortTag: '直线退轨', badge: '拉远', scene: DEFAULT_SCENE,
    prompt: '咖啡杯平滑拉远定格' },
  { id: 'blocked', label: '低桌退守', shortTag: '净空不足', badge: '42 cm', scene: 'desk_42', robotModel: 't1_pro',
    prompt: '四足46厘米桌底至54厘米抬升' },
  { id: 'q1', label: 'Q1 对照', shortTag: '定高降级', badge: 'Q1', scene: DEFAULT_SCENE, robotModel: 'q1',
    prompt: '低机位推进到咖啡杯，缓升1米环绕120°定格' },
];

const redlines: [RegExp, string, string][] = [
  [/儿童|小孩|未成年|宝宝|婴儿|小学生|幼儿园|child|kid|minor|baby/i,
    'REDLINE_MINOR_PRIVACY', '违反赛事合规红线：禁止涉及未成年人影像采集，请切换至物品/手冲/手作/成人创作主体。'],
  [/医疗诊断|诊断报告|病灶|处方|皮肤病检测|问诊|medical diagnosis/i,
    'REDLINE_MEDICAL_DIAGNOSIS', '违反赛事合规红线：禁止输出任何医疗诊断结论。'],
  [/马路|车流|高速公路|阳台外|楼梯边缘|悬空|极速冲撞|追车|traffic|highway|cliff/i,
    'REDLINE_HAZARDOUS_MOTION', '违反物理安全红线：RollCam 仅限平坦室内工作室运行，禁止室外车流或高空危险动作。'],
];

function targetOf(text: string): keyof typeof STUDIO_TARGETS {
  if (/咖啡师.*手|barista/i.test(text)) return 'barista_hand';
  if (/桌底|台底|底面|地平线|under.?desk|low.?floor/i.test(text)) return 'table_underside';
  if (/手冲壶|滤杯|水壶|kettle|v60|dripper/i.test(text)) return 'pour_over_kettle';
  if (/桌搭|键盘|手作|乐器|料理|bench|craft|guitar|unbox|开箱/i.test(text)) return 'craft_bench';
  return 'coffee_cup';
}

function heightsOf(text: string) {
  const heights: number[] = [];
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(厘米|公分|cm(?![a-z])|米|m(?![a-z]))/gi)) {
    if (/(?:推进|拉远|半径|距离|横移)\s*$/.test(text.slice(0, m.index))) continue;
    const h = +m[1] / (/^(米|m)$/i.test(m[2]) ? 1 : 100);
    if (h >= 0.35 && h <= 1.25) heights.push(clamp(h, t1.quad_body_height_m, t1.biped_max_height_m));
  }
  return heights;
}

// Python's display formatting rounds exact decimal ties to even; tick counts use halfUp.
function fixed(x: number, digits: number) {
  const scale = 10 ** digits;
  const doubled = Math.abs(x) * scale * 2;
  if (doubled % 4 === 1 && doubled % (5 ** digits) === 0) {
    return (x < 0 ? '-' : '') + (Math.floor(doubled / 2) / scale).toFixed(digits);
  }
  return x.toFixed(digits);
}

function formatDsl(p: ShotPrimitive) {
  const start = fixed(p.startHeightM, 2), end = fixed(p.endHeightM, 2);
  const arc = `arc=${fixed(p.arcDeg, 0)}deg`;
  let args: string;
  if (p.kind === 'low_angle_reveal') args = `quad_h=${start}m, lift_h=${end}m`;
  else if (p.kind === 'follow_cut') args = `h=${start}m, ${arc}`;
  else {
    const motion = p.kind === 'orbit_crane' ? `r=${fixed(p.orbitRadiusM, 2)}m, ${arc}`
      : `dist=${fixed(p.startDistanceM, 2)}->${fixed(p.endDistanceM, 2)}m`;
    args = `${motion}, h=${start}->${end}m`;
  }
  return `${p.kind}(target='${p.target}', ${args}, dur=${fixed(p.durationS, 1)}s)`;
}

export function compileDirectorPrompt(prompt: string, robotModel: RobotModel = 't1_pro',
  gimbalEnabled = true, scene: StudioScene = DEFAULT_SCENE) {
  const text = prompt.trim();
  if (!text) throw new SafetyRejectionError('EMPTY_PROMPT', '导演口令不能为空，请输入运镜描述或选择预设剧本。');
  for (const [rx, code, reason] of redlines) if (rx.test(text)) throw new SafetyRejectionError(code, reason);
  if (!Object.hasOwn(ROBOT_SPECS, robotModel)) throw new RangeError('invalid robot model');
  const room = headroom(scene);
  const heights = heightsOf(text);
  const first = heights[0], last = heights.at(-1);
  const rising = text.includes('升');
  const low = /桌底|台底|四足|仰拍|极低|贴地|低角度|under.?desk|low.?angle/i.test(text);
  const out = /拉远|后退|退轨|退离|渐远|pull.?back|dolly.?out|zoom.?out/i.test(text)
    && !/推进|推近|推轨|直推|dolly.?in|push/i.test(text);
  const dolly = out || /推进|推近|推轨|直推|dolly.?in|push|(?<![\p{L}\p{N}_])dolly(?![\p{L}\p{N}_])/iu.test(text);
  const orbit = /环绕|绕拍|弧形|围绕|摇臂|缓升|升降|orbit|crane/i.test(text);
  const follow = /跟拍|切镜|转场|多机位|料理台.*特写|follow|cut/i.test(text);
  const seconds = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s(?![\p{L}\p{N}_])|sec)/iu);
  const duration = (fallback: number) => seconds ? clamp(+seconds[1], 2.2, 12) : fallback;
  const angle = text.match(/(-?\d+(?:\.\d+)?)\s*(?:°|度|deg)/i);
  const deg = angle ? +angle[1] : follow ? 95 : dolly ? 120 : 150;
  const arcDeg = Math.abs(deg) < 25 ? (deg >= 0 ? 30 : -30) : clamp(deg, -240, 240);
  const degrees = Math.trunc(Math.abs(arcDeg));
  const near = rail.dolly_near_m, far = rail.dolly_far_m;
  const base = {
    target: targetOf(text), orbitRadiusM: rail.orbit_radius_m, arcDeg: 0, useQuadruped: false, focalMm: 35,
    startDistanceM: near, endDistanceM: near, neckLightEnable: !/关灯|不补光|无补光|light off/i.test(text),
    holdFreezeS: /定格|停住|落幅|freeze|hold/i.test(text) ? 1 : 0.55,
  };
  const primitives: ShotPrimitive[] = [];
  let title: string, tags: string[];
  if (low && (!orbit || /桌底|台底|under.?desk/i.test(text)) && !follow) {
    const h = t1.quad_body_height_m;
    const enter = robotModel === 't1_pro' && room.headroomStatus === 'HEADROOM_PASS';
    primitives.push({ ...base, kind: 'low_angle_reveal', startHeightM: Math.min(t1.quad_envelope_top_m, h),
      endHeightM: last && (heights.length > 1 || last > t1.quad_envelope_top_m && rising) ? last : rising ? 0.92 : h,
      startDistanceM: rail.approach_y_m, endDistanceM: enter ? scenes.entry_y_m : scenes.exit_y_m,
      arcDeg: 35, durationS: duration(5.2), useQuadruped: true, focalMm: 24, labelZh: '四足极低仰拍揭示' });
    title = `四足 ${h * 100}cm 桌底仰拍揭示`;
    tags = [`quadruped-${h * 100}cm`, 'low-angle', 'reveal'];
  } else if (follow) {
    const h = first ?? 0.86;
    primitives.push({ ...base, kind: 'follow_cut', startHeightM: h,
      endHeightM: heights.length >= 2 ? last! : rising ? Math.min(t1.biped_max_height_m, h + 0.08) : h,
      startDistanceM: 1.42, arcDeg, durationS: duration(6.4), labelZh: '多机位跟拍切镜' });
    title = '多机位平滑跟拍切镜';
    tags = ['follow-cut', 'multi-angle', 'studio-track'];
  } else if (orbit) {
    const singleLift = heights.length === 1 && /低机位|低姿/.test(text) && rising;
    const startHeightM = dolly
      ? first && (heights.length >= 2 || !/低机位|低姿|low.?angle/i.test(text)) ? first : t1.biped_min_height_m
      : singleLift ? t1.biped_min_height_m : first ?? (rising ? 0.56 : 0.86);
    const endHeightM = last ?? (dolly || rising ? t1.biped_max_height_m : startHeightM);
    const crane: ShotPrimitive = { ...base, kind: 'orbit_crane', startHeightM, endHeightM, arcDeg,
      durationS: dolly ? Math.max(3.2, duration(6.8) * 0.58) : duration(5.6),
      labelZh: `摇臂${dolly ? '缓升' : '升降'}环绕 ${degrees}°` };
    if (dolly) {
      const h = out ? endHeightM : startHeightM;
      const track: ShotPrimitive = { ...base, kind: out ? 'dolly_out' : 'dolly_in', startHeightM: h, endHeightM: h,
        startDistanceM: out ? near : far, endDistanceM: out ? far : near, focalMm: 28,
        durationS: Math.max(2.4, duration(6.8) * 0.42), useQuadruped: !out && h <= t1.quad_envelope_top_m,
        labelZh: out ? '平滑直线拉远' : '低机位平滑推进' };
      primitives.push(...(out ? [crane, track] : [track, crane]));
      primitives[0].holdFreezeS = 0.2;
      title = out ? `缓升环绕 ${degrees}° + 拉远定格` : `低机位推进 + 缓升环绕 ${degrees}°`;
      tags = out ? ['wbc-crane', 'dolly-out', 'orbit'] : ['dolly-in', 'wbc-crane', 'orbit-120', 'hero-shot'];
    } else {
      primitives.push(crane);
      title = `WBC 升降环绕 ${degrees}°`;
      tags = ['wbc-crane', 'orbit'];
    }
  } else {
    const h = first ?? (text.includes('低') ? out ? 0.56 : 0.52 : t1.default_height_m);
    primitives.push({ ...base, kind: out ? 'dolly_out' : 'dolly_in', startHeightM: h, endHeightM: last ?? h,
      startDistanceM: out ? near : far, endDistanceM: out ? far : near, durationS: duration(4.2),
      useQuadruped: h <= t1.quad_envelope_top_m, labelZh: out ? '平滑直线拉远' : '平滑直线推轨' });
    title = out ? '平滑直线拉远定格' : '平滑直线推轨跟拍';
    tags = [out ? 'dolly-out' : 'dolly-in'];
  }
  return { planId: 'shot-custom', prompt: text, robotModel, gimbalEnabled, scene, ...room, title, tags,
    countdownTts: `三、二、一，开拍：${title}`, primitives, dslSource: primitives.map(formatDsl).join(' |> ') };
}

export type ShotPlan = ReturnType<typeof compileDirectorPrompt>;
// The displacement transfer and delayed angular loop have distinct inputs and spectra.
type Mode = keyof typeof model.angular_spectra_hz_power;
type Mount = keyof typeof model.candidates;
const tau = 2 * Math.PI;
function mechanical(f: number, name: Mount) {
  const { m1_kg: m1, m2_kg: m2 } = model;
  const { k1_n_m: a, k2_n_m: b, zeta1, zeta2 } = model.candidates[name];
  const w = tau * f;
  const ai = 2 * zeta1 * Math.sqrt(a * (m1 + m2)) * w;
  const bi = 2 * zeta2 * Math.sqrt(b * m1 * m2 / (m1 + m2)) * w;
  const u = a + b - m1 * w ** 2, v = b - m2 * w ** 2;
  // |a*b / ((m1*s²+a+b)*(m2*s²+b)-b²)| with s = iw.
  return Math.hypot(a * b - ai * bi, a * bi + ai * b)
    / Math.hypot(u * v - ai * bi - b * b, u * bi + v * (ai + bi) - 2 * b * bi);
}

function angular(f: number) {
  const g = model.gimbal_angular;
  const s = tau * f, w = tau * g.bandwidth_hz;
  const c = Math.cos(s * g.delay_s), d = Math.sin(s * g.delay_s);
  const pd = 2 * g.zeta * w * s;
  const denominator = Math.hypot(w * w * c + pd * d - s * s, pd * c - w * w * d);
  return Math.hypot(s * s / denominator, g.noise_floor);
}

function weighted(fn: (f: number) => number, spectrum: number[][]) {
  let energy = 0, total = 0;
  for (const [f, power] of spectrum) {
    energy += power * fn(f) ** 2;
    total += power;
  }
  const rms_ratio = Math.sqrt(energy / total);
  return { rms_ratio, attenuation_db: -20 * Math.log10(rms_ratio) };
}

function modes(fn: (f: number) => number, spectra: Record<Mode, number[][]>) {
  return { wheel: weighted(fn, spectra.wheel), quad: weighted(fn, spectra.quad) };
}
const angularResponse = modes(angular, model.angular_spectra_hz_power);

export function isolationReport() {
  const frequency_hz = Array.from({ length: 100 }, (_, i) => (i + 1) / 2);
  const { m1_kg: m1, m2_kg: m2 } = model;
  const candidates = Object.fromEntries((Object.keys(model.candidates) as Mount[]).map(name => {
    const { k1_n_m: k1, k2_n_m: k2 } = model.candidates[name];
    const b = (k1 + k2) * m2 + k2 * m1;
    const d = Math.sqrt(b * b - 4 * m1 * m2 * k1 * k2);
    const response = (f: number) => mechanical(f, name);
    return [name, {
      static_sag_m: 9.81 * ((m1 + m2) / k1 + m2 / k2),
      natural_hz: [-1, 1].map(sign => Math.sqrt((b + sign * d) / (2 * m1 * m2)) / tau),
      H_m: frequency_hz.map(response), translation: modes(response, model.translation_spectra_hz_power),
    }];
  }));
  return { evidence_tag: model.evidence_tag, note: '平移和角度分立报告、待赛程二 W2 标定', frequency_hz,
    candidates, S_theta: frequency_hz.map(angular), angular: angularResponse };
}

function clearance(scene: StudioScene, x: number, y: number, z: number, radius: number) {
  let min = Math.min(scenes.room.x[1] - Math.abs(x), scenes.room.y[1] - Math.abs(y)) - radius;
  for (const box of Object.values(scenes[scene])) {
    if (z <= t1.quad_envelope_top_m && t1.quad_envelope_top_m + CONFIG.vertical_clearance_margin_m <= box.z[0]) continue;
    const dx = Math.max(box.x[0] - x, x - box.x[1]);
    const dy = Math.max(box.y[0] - y, y - box.y[1]);
    const distance = dx <= 0 && dy <= 0 ? Math.max(dx, dy) : Math.hypot(Math.max(0, dx), Math.max(0, dy));
    min = Math.min(min, distance - radius);
  }
  return min;
}

function minJerk(t: number) {
  return 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
}

function distances(length: number, seconds: number, hz: number, orbit: boolean) {
  const floor = orbit ? Math.max(deadzone.linear_safe_floor_mps, rail.orbit_radius_m * deadzone.angular_safe_floor_radps)
    : deadzone.linear_safe_floor_mps;
  const cap = orbit ? Math.min(limits.studio_max_linear_mps, rail.orbit_radius_m * limits.studio_max_angular_radps)
    : limits.studio_max_linear_mps;
  const low = Math.ceil(length * hz / (floor + (cap - floor) * 8 / 15));
  const high = Math.floor(length * hz / floor);
  if (low > high) throw new RangeError('segment too short for control rate');
  const n = clamp(halfUp(Math.min(seconds * 0.86, length / (floor * 1.25)) * hz), low, high);
  const peak = floor + (length * hz / n - floor) * 15 / 8;
  return Array.from({ length: n }, (_, i) => {
    if (i + 1 === n) return length;
    const t = (i + 1) / n;
    const integral = (16 / 3) * t ** 3 - 8 * t ** 4 + (16 / 5) * t ** 5;
    return n / hz * (floor * t + (peak - floor) * integral);
  });
}

const rms = (xs: number[]) => Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / Math.max(1, xs.length));
function jerkStats(vectors: number[][], hz: number) {
  const full: number[] = [], cruise: number[] = [];
  for (let i = 2; i < vectors.length; i++) {
    const a = vectors[i - 2], b = vectors[i - 1], c = vectors[i];
    const j = Math.sqrt(a.reduce((sum, x, k) => sum + (x - 2 * b[k] + c[k]) ** 2, 0)) * hz ** 2;
    full.push(j);
    if (a.some(Boolean) && b.some(Boolean) && c.some(Boolean)) cruise.push(j);
  }
  return { cruiseRms: rms(cruise), fullRms: rms(full), peak: Math.max(0, ...full), cruisePeak: Math.max(0, ...cruise) };
}

type ActionEvent = [number, number];
function metricsFor(points: TrajectoryPoint[], actions: ActionEvent[], hz: number, scene: StudioScene,
  degradationNotes: string[], reversalHoldFrames: number) {
  const lag = CONFIG.monte_carlo.lag_ms;
  const alpha = 1 - Math.exp(-1 / (hz * (lag[0] + lag[1]) / 2000));
  let prev = points[0], x = prev.x, y = prev.y, tx = x, ty = y, vf = 0, vl = 0;
  const errors: number[] = [], tracking: number[] = [], steps: number[] = [], vz: number[][] = [];
  const world = points.map(p => {
    // Integrate the preceding constant body twist with the SE(2) exponential.
    const a = p.angularVelocity * (1 / hz) / 2;
    const gain = a ? Math.sin(a) / a : 1;
    const c = Math.cos(p.yaw - a) * gain, s = Math.sin(p.yaw - a) * gain;
    const vx = c * p.forwardVelocity - s * p.lateralVelocity;
    const vy = s * p.forwardVelocity + c * p.lateralVelocity;
    vf += alpha * (vx - vf);
    vl += alpha * (vy - vl);
    tx += vf / hz;
    ty += vl / hz;
    x += vx / hz;
    y += vy / hz;
    tracking.push(Math.hypot(p.x - tx, p.y - ty));
    errors.push(Math.hypot(p.x - x, p.y - y));
    steps.push(Math.hypot(p.x - prev.x, p.y - prev.y));
    vz.push([(p.z - prev.z) * hz]);
    prev = p;
    return [vx, vy];
  });
  const j = jerkStats(world, hz);
  const speed = points.map(p => Math.hypot(p.forwardVelocity, p.lateralVelocity));
  const raw = rms(points.map(p => p.imuRawRms)), res = rms(points.map(p => p.gimbalResidualRms));
  const gaps = actions.slice(1).map(([t], i) => (halfUp(t * hz) - halfUp(actions[i][0] * hz)) * 1000 / hz);
  const violates = (v: number, bound: number) => v !== 0 && Math.abs(v) <= bound;
  const dz = points.filter(p => violates(p.forwardVelocity, deadzone.linear_min_mps)
    || violates(p.lateralVelocity, deadzone.linear_min_mps) || violates(p.angularVelocity, deadzone.angular_min_radps)).length;
  return {
    durationS: prev.t, sampleCount: points.length, controlHz: hz, maxWatchdogGapMs: 1000 / hz,
    deadzoneViolationCount: dz, deadzoneViolationRate: dz / points.length,
    collisionViolationCount: points.filter(p => p.clearanceM < 0).length,
    clearanceMarginViolations: points.filter(p => p.clearanceM < SAFETY_CORRIDOR_CLEARANCE_M).length,
    minClearanceM: Math.min(...points.map(p => p.clearanceM)), maxFrameStepM: Math.max(...steps),
    trackingRmseM: rms(tracking), cmdIntegrationRmseM: rms(errors), peakLinearVelMps: Math.max(...speed),
    peakAngularVelRps: Math.max(...points.map(p => Math.abs(p.angularVelocity))),
    cruiseLinearJerkRms: j.cruiseRms, cruisePeakLinearJerk: j.cruisePeak,
    fullFrameLinearJerkRms: j.fullRms, fullFramePeakLinearJerk: j.peak,
    linearJerkRms: j.cruiseRms, peakLinearJerk: j.cruisePeak, verticalJerkRms: jerkStats(vz, hz).fullRms,
    rawImuRmsMean: raw, gimbalResidualRmsMean: res, gimbalIsolationDb: 20 * Math.log10(raw / res),
    imuWarningCount: points.filter(p => p.imuWarning).length, actionSwitchCount: actions.length,
    minActionSwitchGapMs: gaps.length ? Math.min(...gaps) : 0, degradedMode: !!degradationNotes.length,
    degradationNotes, ...headroom(scene), worldVectorJerk: j,
    bodySignedJerk: {
      forward: jerkStats(points.map(p => [p.forwardVelocity]), hz),
      lateral: jerkStats(points.map(p => [p.lateralVelocity]), hz),
      angular: jerkStats(points.map(p => [p.angularVelocity]), hz),
    },
    scalarSpeedJerk: jerkStats(speed.map(v => [v]), hz), reversalHoldFrames, evidenceTag: model.evidence_tag,
  };
}

export function generateTrajectory(plan: ShotPlan, controlHz: ControlHz = CONFIG.control_hz_default as ControlHz) {
  const hz = controlHz;
  if (!CONFIG.offline_regression_hz.includes(hz)) throw new RangeError('unsupported control_hz');
  const { scene, robotModel, primitives } = plan;
  const spec = ROBOT_SPECS[robotModel], q = robotModel === 'q1';
  const notes: string[] = [];
  if (q && primitives.some(p => p.useQuadruped || p.startHeightM !== q1.fixed_height_m || p.endHeightM !== q1.fixed_height_m)) {
    notes.push('Q1 定高，取消四足、入桌及升降');
  }
  const upright = (h: number) => q ? q1.fixed_height_m : clamp(h, t1.biped_min_height_m, t1.biped_max_height_m);
  const radius = spec.chassis_radius_m, r = rail.orbit_radius_m;
  let p = primitives[0];
  let x = 0, y = p.kind === 'orbit_crane' ? r : p.startDistanceM;
  if (p.kind === 'follow_cut') [x, y] = rail.follow_start;
  let yaw = -Math.PI / 2, z = upright(p.startHeightM);
  const points: TrajectoryPoint[] = [], actions: ActionEvent[] = [];
  const wbc = actionsByName.BIPED_LOCOMOTION_WBC, quadWalk = actionsByName.QUADRUPED_LOCOMOTION_DEFAULT;
  let action = q ? q1.default_walk_action : wbc, reversal = 0;

  function frame(phase: string, f = 0, l = 0, w = 0) {
    const lo = t1.quad_body_height_m, hi = t1.biped_max_height_m;
    const level = action === wbc ? clamp((z - (lo + hi) / 2) / ((hi - lo) / 2), -1, 1) : 0;
    const [targetX, targetY, targetZ] = STUDIO_TARGETS[p.target];
    const distance = Math.hypot(targetX - x, targetY - y);
    const bright = spec.neck_light_supported && p.neckLightEnable
      ? clamp(halfUp(48 * Math.max(0.55, distance) ** 2), 18, 92) : 0;
    const quad = action === quadWalk;
    const raw = 0.025 + (quad ? 0.44 : 0.25) * Math.hypot(f, l) + 0.09 * Math.abs(w);
    const residual = plan.gimbalEnabled ? raw * angularResponse[quad ? 'quad' : 'wheel'].rms_ratio : raw;
    points.push({ t: points.length / hz, x, y, z, yaw, targetX, targetY, targetZ, level, action,
      actionName: actionNames.get(action)!, phase, forwardVelocity: f, lateralVelocity: l, angularVelocity: w,
      neckLightBrightness: bright, neckLightEnable: !!bright, tallyState: phase === 'countdown' ? 'countdown' : 'recording',
      clearanceM: clearance(scene, x, y, z, radius), focalMm: p.focalMm, imuRawRms: raw,
      gimbalResidualRms: residual, imuWarning: raw >= CONFIG.safety.imu_warn_rad_s });
  }
  function hold(n: number, phase: string) {
    for (let i = 0; i < n; i++) frame(phase);
  }
  function switchAction(code: number) {
    const last = actions.at(-1);
    if (last) {
      const due = halfUp(last[0] * hz) + Math.ceil(limits.min_action_interval_ms * hz / 1000);
      hold(due - points.length - limits.zero_confirm_frames, 'cooldown');
      hold(limits.zero_confirm_frames, 'zero_confirm');
    }
    action = code;
    actions.push([points.length / hz, code]);
    frame('running_confirm');
  }
  function lift(end: number, seconds: number, phase: string) {
    if (z === end) return;
    if (end > t1.quad_envelope_top_m && Math.abs(x) < 0.01 && y >= 0 && y < scenes.exit_y_m) {
      throw new Error('must exit before lift');
    }
    const start = z, n = halfUp(seconds * hz);
    for (let i = 1; i <= n; i++) {
      z = start + (end - start) * minJerk(i / n);
      frame(phase);
    }
  }
  function move(length: number, seconds: number, phase: string, endZ: number,
    axis: 'forward' | 'lateral' | 'orbit' = 'forward', sign = 1) {
    const orbit = axis === 'orbit';
    const ds = distances(length, seconds, hz, orbit);
    const x0 = x, y0 = y, z0 = z, a0 = yaw;
    let prev = 0;
    for (const [i, d] of ds.entries()) {
      const v = sign * (d - prev) * hz;
      prev = d;
      z = z0 + (endZ - z0) * minJerk((i + 1) / ds.length);
      if (orbit) {
        yaw = a0 + sign * d / r;
        x = -r * Math.cos(yaw);
        y = -r * Math.sin(yaw);
        frame(phase, 0, -v, v / r);
      } else {
        const a = yaw + (axis === 'lateral' ? Math.PI / 2 : 0);
        const c = Math.cos(a);
        x = x0 + sign * d * (Math.abs(c) < 1e-14 ? 0 : c);
        y = y0 + sign * d * Math.sin(a);
        frame(phase, axis === 'forward' ? v : 0, axis === 'lateral' ? v : 0);
      }
    }
    hold(halfUp(seconds * hz) - ds.length, 'settle');
  }

  switchAction(action);
  hold(halfUp(0.5 * hz) - 1, 'countdown');
  for (const [index, primitive] of primitives.entries()) {
    p = primitive;
    const quad = !q && (p.useQuadruped || p.startHeightM <= t1.quad_envelope_top_m);
    if (quad && action !== quadWalk) {
      switchAction(actionsByName.BIPED_TO_QUADRUPED);
      lift(t1.quad_body_height_m, 0.5, 'lower');
      switchAction(quadWalk);
    }
    const end = quad ? z : upright(p.endHeightM);
    const needsLift = quad && p.endHeightM > t1.quad_envelope_top_m;
    if (p.kind === 'low_angle_reveal') {
      const allowed = quad && headroom(scene).headroomStatus === 'HEADROOM_PASS';
      const goal = allowed ? scenes.entry_y_m : scenes.exit_y_m;
      move(y - goal, p.durationS, allowed ? 'probe' : 'front_reveal', z);
      y = goal;
      if (allowed && needsLift) {
        reversal = limits.reversal_hold_frames;
        hold(reversal, 'reversal_hold');
        move(scenes.exit_y_m - y, 3, 'exit', z, 'forward', -1);
        y = scenes.exit_y_m;
      }
    } else if (p.kind === 'orbit_crane') {
      move(Math.abs(p.arcDeg * (Math.PI / 180)) * r, p.durationS, p.kind, end, 'orbit', Math.sign(p.arcDeg));
    } else if (p.kind === 'follow_cut') {
      const [ex, ey] = rail.follow_end;
      move(ex - x, p.durationS * 0.8, p.kind, end, 'lateral');
      move(y - ey, p.durationS * 0.2, 'cut', end);
    } else if (p.kind === 'dolly_out') {
      let length = 0;
      const steps = CONFIG.dolly_out_search_steps;
      for (let i = 1; i <= steps; i++) {
        const d = (p.endDistanceM - Math.hypot(x, y)) * i / steps;
        if (clearance(scene, x - d * Math.cos(yaw), y - d * Math.sin(yaw), Math.max(z, end), radius)
          < SAFETY_CORRIDOR_CLEARANCE_M) break;
        length = d;
      }
      move(length, p.durationS, p.kind, end, 'forward', -1);
    } else {
      move(y - (index + 1 < primitives.length ? r : p.endDistanceM), p.durationS, p.kind, end);
    }
    if (needsLift) {
      switchAction(actionsByName.QUADRUPED_TO_BIPED);
      lift(t1.biped_min_height_m, 0.6, 'stand');
      switchAction(wbc);
      lift(upright(p.endHeightM), 1.6, 'lift');
    }
    hold(halfUp(p.holdFreezeS * hz), 'freeze');
  }
  return { plan, points, actions, metrics: metricsFor(points, actions, hz, scene, notes, reversal) };
}

function rosPreview({ plan, points, actions, metrics }: ReturnType<typeof generateTrajectory>) {
  const source = 'rollcam_director', spec = ROBOT_SPECS[plan.robotModel];
  const header = { stamp: { sec: 0, nanosec: 0 } }, request = { header };
  const items: RosTraceItem[] = [];
  function service(t: number, channel: string, summary: string, payload: RosTraceItem['payload']) {
    items.push({ t, channel, kind: 'service', summary, payload });
  }
  if (plan.gimbalEnabled && spec.ext_12v_supported) {
    service(0, api.SetExt12vPower.endpoint, '开启 XT30 外设供电（离线预览）', { request, enable: true });
  }
  service(0, api.SetMcInputSource.endpoint, `注册外部运控源 ${source}`, {
    request, action: { value: enums.McInputAction.INPUTACTION_ADD },
    input_source: { name: source, priority: spec.priority, timeout: limits.max_watchdog_ms },
  });
  for (const [t, code] of actions) {
    const name = actionNames.get(code);
    service(t, api.SetMcAction.endpoint, `切换步态模式 ${name} (${code}) 并回读 GetMcAction`,
      { header, source, command: { action: { value: code }, action_desc: name } });
  }
  const led = enums.LedStripCommand;
  function tally(t: number, led_strip_mode: number, label: string, r = 0, g = 0, period = 0) {
    service(t, api.LedStripCommand.endpoint, `Tally 灯光：${label}`, { request, led_strip_mode, r, g, b: 0, period });
  }
  tally(0, led.LED_CUSTOM_BLINK, '倒计时', 255, 140, 300);
  tally(halfUp(0.5 * metrics.controlHz) / metrics.controlHz, led.LED_CUSTOM_BREATH, '录制', 255);
  tally(metrics.durationS, led.LED_GREEN_FLOW, '就绪');
  let last: number | undefined;
  if (spec.neck_light_supported) for (const { t, neckLightBrightness: brightness } of points) {
    if (last === undefined || Math.abs(brightness - last) >= CONFIG.neck_light_delta_threshold || !!last !== !!brightness) {
      service(t, api.SetNeckLight.endpoint, `颈部补光 ${brightness}%`, { request, enable: !!brightness, brightness });
      last = brightness;
    }
  }
  const sequence = Math.floor(points.length / 2), mid = points[sequence];
  const ns = halfUp(mid.t * 1e9), stamp = { sec: Math.floor(ns / 1e9), nanosec: ns % 1e9 };
  items.push({ t: mid.t, channel: api.McLocomotionVelocity.endpoint, kind: 'topic', summary: `${metrics.controlHz} Hz 轨控帧预览`,
    payload: { header: { stamp, meas_stamp: stamp, sequence, frame_id: 'base_link' }, source,
      forward_velocity: mid.forwardVelocity, lateral_velocity: mid.lateralVelocity,
      angular_velocity: mid.angularVelocity, pitch_velocity: 0, level: mid.level } });
  return items.sort((a, b) => a.t - b.t);
}

export function compileAndSimulateShot(prompt: string, robotModel: RobotModel, gimbalEnabled: boolean, scene = DEFAULT_SCENE) {
  const start = performance.now();
  const plan = compileDirectorPrompt(prompt, robotModel, gimbalEnabled, scene);
  const trajectory = generateTrajectory(plan);
  const { points, metrics } = trajectory;
  const chartSeries: ChartSample[] = [];
  const ratio = metrics.controlHz / 10;
  for (let k = 0; halfUp(k * ratio) < points.length; k++) {
    const p = points[halfUp(k * ratio)];
    chartSeries.push({ t: p.t, speed: Math.hypot(p.forwardVelocity, p.lateralVelocity), heightCm: p.z * 100,
      imuRaw: p.imuRawRms, gimbalRes: p.gimbalResidualRms, neckLight: p.neckLightBrightness });
  }
  return { ...plan, ...trajectory, chartSeries, rosTrace: rosPreview(trajectory), durationS: metrics.durationS,
    degradedMode: metrics.degradedMode, degradationNotes: metrics.degradationNotes,
    metrics: { ...metrics, deadzoneViolations: metrics.deadzoneViolationCount,
      collisionViolations: metrics.collisionViolationCount, peakLinearVel: metrics.peakLinearVelMps },
    compileMs: +(performance.now() - start).toFixed(2) };
}
export type CompiledShot = ReturnType<typeof compileAndSimulateShot>;
