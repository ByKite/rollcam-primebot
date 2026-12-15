"""Fail-fast offline verification. Never rewrite the reference fixtures."""

import argparse
import ast
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
ROS = ROOT / 'ros2_mcp'
WEB = ROOT / 'web'
SHARED = ROOT / 'shared'
sys.path.insert(0, str(ROS))
BOUNDARIES = ('HARDWARE_ACCEPTANCE', 'LIVE_GRAPH_VERIFIED', 'VIBRATION_PSD_CALIBRATION')
FAULTS = {f'F{i:02d}' for i in range(1, 16)}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def command(*args, cwd=ROOT):
    result = subprocess.run(args, cwd=cwd, text=True, capture_output=True)
    if result.returncode:
        if args[0] == 'node' and result.stderr.startswith('FAIL trace='):
            print(result.stderr.strip(), file=sys.stderr)
        raise RuntimeError(f'{Path(args[0]).name} {args[1]}: exit {result.returncode}')
    return result.stdout


def contract():
    for name in ('rollcam_config.json', 'sdk_contract_manifest.json'):
        raw = (SHARED / name).read_bytes()
        require(hashlib.sha256(raw).hexdigest() == (SHARED / (name + '.sha256')).read_text().strip(),
                f'{name} digest mismatch')
        require(isinstance(json.loads(raw), dict), name)
    from rollcam_director.shared_config import validate
    from rollcam_director.ros2_node import self_check
    validate()
    evidence = self_check()
    require(evidence['interfaces_checked'] == 13 and evidence['StrictFakeAimdkMsgs'] == 'PASS', 'SDK types')
    require(all(evidence[k] == 'NOT_RUN' for k in BOUNDARIES), 'unexpected evidence')
    compiler = (WEB / 'src/engine/rollcamCompiler.ts').read_text()
    require(re.search(r'''(?m)^import\s+CONFIG\s+from\s+['"]\.\./\.\./\.\./shared/rollcam_config\.json['"]''', compiler),
            'missing direct config import')
    return evidence


def tests():
    output = command(sys.executable, '-B', '-m', 'pytest', '-q', '-rA', '-p', 'no:cacheprovider', cwd=ROS)
    passed = re.findall(r'^PASSED (.+)$', output, re.M)
    require(len(passed) >= 66 and not re.search(r'^(SKIPPED|XFAIL|XPASS|ERROR|FAILED) ', output, re.M),
            f'pytest: {len(passed)} passed, expected all tests (66+)')
    faults = re.findall(r'^PASSED tests/test_fault_injection_matrix\.py::test_injection\[(F\d+)\]$', output, re.M)
    require(set(faults) == FAULTS and len(faults) == 15, 'incomplete fault injection')
    return f'{len(passed)} passed, F01–F15 15/15'


def parity(evidence):
    result = json.loads(command('node', 'web/scripts/golden_trace_runner.mjs'))
    require(result['status'] == 'PASS' and result['passed'] == result['total'] == 42
            and result['config_sha256'] == evidence['config_sha256'], 'trace coverage')
    for k in ('max_pose_err', 'max_vel_err', 'max_frame_err', 'max_metric_err'):
        require(0 <= result[k] <= (1e-5 if k == 'max_metric_err' else 1e-6), k)
    return json.dumps(result, separators=(',', ':'))


def normalized(report):
    for obj, key in [(report['summary'], 'mean_compile_ms'), (report['summary'], 'max_compile_ms'),
                     *((row, 'compile_ms') for row in report['scenarios'])]:
        elapsed = obj.pop(key)
        require(math.isfinite(elapsed) and elapsed >= 0, key)
    # Dry-run dispatch uses the host clock, not the deterministic command ticks.
    from rollcam_director.shared_config import LIMITS
    for row in report['scenarios']:
        gap = row.pop('measured_dry_run_max_gap_ms')
        require(0 <= gap < LIMITS['max_watchdog_ms'], 'dry-run watchdog gap')
    return json.dumps(report, sort_keys=True, allow_nan=False)


def simulation():
    from benchmarks.run_benchmark import run_all_benchmarks
    report = run_all_benchmarks()
    summary = report['summary']
    require(summary['all_completed'] and len(report['scenarios']) == summary['scenario_count'] == 20, 'scenarios')
    for key in ('total_deadzone_violations', 'total_collision_violations', 'total_clearance_margin_violations'):
        require(summary[key] == 0, key)
    ablation = report['ablation']
    names = {name for group in ablation['groups'] for name in group}
    require(len(ablation['groups']) == 4 and names == ablation['planners'].keys()
            and all(len(p['scenarios']) == 20 for p in ablation['planners'].values()), 'ablation coverage')
    mc = report['monte_carlo']
    require(mc['pairs'] == 800 and len(mc['scenarios']) == 4 and all(
        row[mode]['trials'] == 200 for row in mc['scenarios'].values() for mode in ('open_loop', 'closed_loop')
    ), 'Monte Carlo coverage')
    dynamics = report['isolation_2dof']
    require(dynamics['evidence_tag'] == 'OFFLINE_DYNAMICS_MODEL' and len(dynamics['candidates']) == 2
            and len(dynamics['S_theta']) == 100, 'isolation model')
    require({case['id'] for case in report['fault_matrix']['cases'] if case['passed']} == FAULTS, 'fault matrix')
    reference = (ROS / 'benchmarks/report.json').read_bytes()
    require((WEB / 'src/data/benchmarkReport.json').read_bytes() == reference, 'report copies out of sync')
    require(normalized(report) == normalized(json.loads(reference)), 'report differs from simulation')
    return '20 scenarios, 4 planner groups, 800 pairs, 2-DOF'


def node_check(evidence):
    data = json.loads(command(sys.executable, '-B', '-m', 'rollcam_director.ros2_node', '--self-check', cwd=ROS))
    require(data == evidence, 'incorrect node self-check')
    tree = ast.parse((ROS / 'launch/rollcam.launch.py').read_text())
    require(any(isinstance(n, ast.FunctionDef) and n.name == 'generate_launch_description' for n in tree.body),
            'launch entry missing')
    return 'self-check + launch AST'


def frontend():
    command('pnpm', 'exec', 'tsc', '--noEmit', cwd=WEB)
    command('pnpm', 'build', cwd=WEB)
    return 'typecheck + production build'


# Only fingerprints of restricted name tokens are stored or compared.
RESTRICTED = set('''
053ea4804ef1bb33d4a3d6fb024a614b6d257cebc2bc7cd915da9c9522f37ffc
62f8e1ec095e1857446d403d1431007de8813aea9553a56ccd4552a131b1f297
693b286515bd1dd00865e7b60e4e53556537bbe4b1cc90ab608d94eb7c56fdc6
7d3194f79e645c42e4396dda38be04766810ec6a00d00aced3ffc2a0a1f1a9ef
99238b0be976bc12b020c0e218c4bb286a778026d7af106d33d8ebb4a079a6a4
'''.split())
RULES = {
    'sensitive': re.compile(r'''(?ix)-----BEGIN\s+(?:\w+\s+)*PRIVATE\s+KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}
        |\b(?:api[_-]?key|access[_-]?token|password|private[_-]?key|secret|token|client[_-]?secret)['"]?\s*[:=]\s*['"]?[\w./+=-]{6,}
        |\bbearer\s+[\w.-]{10,}|https?://[^/\s:@]+:[^/\s@]+@'''),
    'privacy': re.compile(r'(?i)[\w.+-]+@[a-z\d.-]+\.[a-z]{2,}\b|/(?:home|Users)/[\w.-]+/|[A-Z]:\\Users\\'
                          r'|(?<![\w.])(?:1[3-9]\d{9}|\d{17}[0-9X]|\d{16,19})(?![\w.])'),
    'internal metadata': re.compile(r'(?i)\b(?:agent|provider|model|relay)[_-]?(?:id|name)\s*[:=]|\b(?:agent|llm)\s*[:=]'
                                    r'|内部(?:工具|模型|中转商|代理)\s*[:：]|\b[a-z]{2,12}-\d+\.\d+-[a-z]{3,}'),
    'evidence': re.compile(r'(?i)(?:真机|实机|硬件)(?:实拍|实测|验收|验证|联调|测试)?(?:已|全部|均|成功)*通过'
                           r'|已(?:完成|通过)(?:真机|实机|硬件)(?:实拍|验收|验证|测试|标定)'
                           r'|(?:' + '|'.join(BOUNDARIES) + r''')['"\s]*[:=]\s*['"]?(?:PASS|TRUE|VERIFIED|DONE)'''),
}


def scan():
    paths = [ROOT / 'README.md', ROOT / 'verify_all.sh', WEB / 'scripts/golden_trace_runner.mjs']
    paths.extend((ROOT / 'submission').rglob('*.md'))
    for base in (SHARED, ROS, WEB / 'src', ROOT / 'verify'):
        for folder, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs if d not in ('.venv', '.pytest_cache', '__pycache__') and not d.endswith('.egg-info')]
            paths.extend(Path(folder) / f for f in files if not f.endswith('.pyc'))
    for path in paths:
        text = unicodedata.normalize('NFKC', path.read_text())
        for kind, regex in RULES.items():
            match = regex.search(text)
            if match:
                line = text.count('\n', 0, match.start()) + 1
                raise ValueError(f'{kind}: {path.relative_to(ROOT)}:{line}')
        for word in set(re.findall('[a-z]{3,}', text.lower())):
            if hashlib.sha256(word.encode()).hexdigest() in RESTRICTED:
                raise ValueError(f'restricted name in {path.relative_to(ROOT)}')
    return f'{len(paths)} files'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    if args.offline:
        os.environ.update(PYTHONDONTWRITEBYTECODE='1', PYTEST_DISABLE_PLUGIN_AUTOLOAD='1', npm_config_offline='true')
    stages = {}
    def passed(label, detail):
        stage = len(stages) + 1
        stages[str(stage)] = 'PASS'
        print(f'Stage {stage} · {label}: PASS · {detail}', flush=True)

    try:
        evidence = contract()
        passed('SDK_STATIC_CONTRACT', '2 digests, 13 interfaces')
        passed('SYNTHETIC_FAULT_INJECTION', tests())
        passed('CROSS_LANGUAGE_PARITY', parity(evidence))
        passed('OFFLINE_SIMULATION + OFFLINE_DYNAMICS_MODEL', simulation())
        passed('ROS2_READ_ONLY', node_check(evidence))
        passed('WEB_BUILD', frontend())
        passed('STATIC_SCAN', scan())
        require(len(stages) == 7, 'incomplete suite')
        passed('SUMMARY', '8/8')
        print(json.dumps({'stages': stages, 'status': 'PASS'}))
        for key in BOUNDARIES:
            print(f'{key}: {evidence[key]}')
    except Exception as exc:
        print(f'Stage {len(stages) + 1}: FAIL · {exc}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
