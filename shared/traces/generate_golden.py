"""Export lossless tick-level reference rails in compact column order."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ros2_mcp"))
from benchmarks.scenarios import SCENARIOS_20
from rollcam_director import compile_director_prompt, generate_trajectory
from rollcam_director.shared_config import CONFIG, CONFIG_SHA256, MANIFEST_SHA256

COLUMNS = [
    "t",
    "x",
    "y",
    "z",
    "yaw",
    "forward_velocity",
    "lateral_velocity",
    "angular_velocity",
    "level",
    "action",
    "phase",
    "clearance_m",
    "neck_light_brightness",
    "imu_raw_rms",
    "gimbal_residual_rms",
]


def generate():
    cases = [
        (f"B{i}", p, "t1_pro", "desk_62", True)
        for i, p in enumerate(
            [
                "46厘米拉远",
                "推进4.25秒定格",
                "手冲壶0.60米缓升至95厘米环绕90°",
                "46厘米推进",
                "四足46厘米桌底至54厘米抬升",
                "咖啡杯0.85米推进环绕90°",
            ],
            1,
        )
    ]
    cases.extend(
        (s.scenario_id, s.prompt, s.robot_model, s.scene, s.gimbal_enabled)
        for s in SCENARIOS_20
        if s.scenario_id[:3] in ("S01", "S03", "S04", "S09", "S10", "S16", "S18", "S19")
    )
    traces = []
    for name, prompt, model, scene, gimbal in cases:
        plan = compile_director_prompt(prompt, model, gimbal, name, scene)
        for hz in CONFIG["offline_regression_hz"]:
            t = generate_trajectory(plan, control_hz=hz)
            m = t.metrics
            if (
                m.deadzone_violation_count
                or m.clearance_margin_violations
                or m.cmd_integration_rmse_m > 1e-6
            ):
                raise ValueError(name)
            traces.append(
                {
                    "id": name,
                    "prompt": prompt,
                    "scene": scene,
                    "robot_model": model,
                    "gimbal_enabled": gimbal,
                    "control_hz": hz,
                    "metrics": m.to_dict(),
                    "actions": [[ts, int(req.action)] for ts, req in t.action_events],
                    "points": [[getattr(p, k) for k in COLUMNS] for p in t.points],
                }
            )
    return {
        "config_sha256": CONFIG_SHA256,
        "manifest_sha256": MANIFEST_SHA256,
        "columns": COLUMNS,
        "tolerance": 1e-6,
        "traces": traces,
    }


if __name__ == "__main__":
    out = generate()
    path = Path(__file__).with_name("golden_traces.json")
    path.write_text(
        json.dumps(out, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        + "\n",
        encoding="utf-8",
    )
    print(path.name, len(out["traces"]), out["config_sha256"])
