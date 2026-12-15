import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const read = path => readFileSync(new URL(path, import.meta.url));
const shared = name => read(`../../shared/${name}`);
const digest = name => createHash('sha256').update(shared(name)).digest('hex');
const camel = key => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const pose = ['t', 'x', 'y', 'z', 'yaw'];
const velocity = ['forward_velocity', 'lateral_velocity', 'angular_velocity'];
const discrete = ['action', 'phase', 'neck_light_brightness'];
const columns = [...pose, ...velocity, 'level', ...discrete, 'clearance_m', 'imu_raw_rms', 'gimbal_residual_rms'];
const stats = { max_pose_err: 0, max_vel_err: 0, max_frame_err: 0, max_metric_err: 0 };
let trace = 'header', frame = '-';

function check(field, actual, expected, tolerance = 0) {
  const numeric = Number.isFinite(actual) && Number.isFinite(expected);
  const delta = numeric ? Math.abs(actual - expected) : actual === expected ? 0 : Infinity;
  if (delta > tolerance) {
    throw new Error(`field=${field} actual=${actual} expected=${expected} diff=${delta} tolerance=${tolerance}`);
  }
  return delta;
}

function compare(actual, expected, field, convertKeys = true) {
  if (expected !== null && typeof expected === 'object') {
    const keys = Object.keys(expected);
    check(`${field}.array`, Array.isArray(actual), Array.isArray(expected));
    check(`${field}.size`, Object.keys(actual ?? {}).length, keys.length);
    for (const key of keys) compare(actual[convertKeys ? camel(key) : key], expected[key], `${field}.${key}`, convertKeys);
  } else {
    const err = check(field, actual, expected, 1e-5);
    stats.max_metric_err = Math.max(stats.max_metric_err, err);
  }
}

async function run() {
  const golden = JSON.parse(shared('traces/golden_traces.json'));
  check('config_sha256', digest('rollcam_config.json'), golden.config_sha256);
  check('manifest_sha256', digest('sdk_contract_manifest.json'), golden.manifest_sha256);
  check('columns', JSON.stringify([...golden.columns].sort()), JSON.stringify(columns.sort()));
  check('trace_count', golden.traces.length, 42);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/engine/rollcamCompiler.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  });
  const engine = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
  const cases = new Map();
  let frames = 0;
  for (const ref of golden.traces) {
    const { id, control_hz: hz, prompt, robot_model, gimbal_enabled, scene } = ref;
    trace = `${id}@${hz}Hz`;
    frame = '-';
    const signature = JSON.stringify([prompt, robot_model, gimbal_enabled, scene]);
    if (!cases.has(id)) cases.set(id, { signature, rates: new Set() });
    const entry = cases.get(id);
    check('script', entry.signature === signature, true);
    check('control_hz', [25, 50, 100].includes(hz) && !entry.rates.has(hz), true);
    entry.rates.add(hz);
    const plan = engine.compileDirectorPrompt(prompt, robot_model, gimbal_enabled, scene);
    const actual = engine.generateTrajectory(plan, hz);
    const count = ref.frame_count ?? ref.metrics.sample_count;
    check('frame_count', actual.points.length, count);
    check('reference.frame_count', ref.points.length, count);
    for (const [i, row] of ref.points.entries()) {
      frame = i;
      const point = actual.points[i];
      check('column_count', row.length, columns.length);
      for (const [j, name] of golden.columns.entries()) {
        const err = check(name, point[camel(name)], row[j], discrete.includes(name) ? 0 : 1e-6);
        stats.max_frame_err = Math.max(stats.max_frame_err, err);
        if (pose.includes(name)) stats.max_pose_err = Math.max(stats.max_pose_err, err);
        if (velocity.includes(name)) stats.max_vel_err = Math.max(stats.max_vel_err, err);
      }
    }
    frames += count;
    frame = 'summary';
    check('actions.length', actual.actions.length, ref.actions.length);
    for (const [i, event] of ref.actions.entries()) {
      frame = Math.floor(event[0] * hz + 0.5);
      compare(actual.actions[i], event, `actions[${i}]`);
    }
    frame = 'summary';
    compare(actual.metrics, ref.metrics, 'metrics');
    compare(plan.headroomDetail, ref.metrics.headroom_detail, 'plan.headroomDetail');
    check('plan.headroomStatus', plan.headroomStatus, ref.metrics.headroom_status);
  }
  check('scripts', cases.size, 14);
  trace = 'isolation_2dof';
  compare(engine.isolationReport(), JSON.parse(read('../src/data/benchmarkReport.json')).isolation_2dof, trace, false);
  console.log(JSON.stringify({ status: 'PASS', passed: golden.traces.length, total: golden.traces.length,
    frames, config_sha256: golden.config_sha256, ...stats }));
}

run().catch(error => {
  console.error(`FAIL trace=${trace} frame=${frame} ${error.message}`);
  process.exitCode = 1;
});
