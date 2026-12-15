"""Run 20-scenario quantitative smoothness, deadzone, corridor-clearance & watchdog benchmark."""

from __future__ import annotations

import json
import statistics
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from benchmarks.faults import fault_matrix
from benchmarks.scenarios import SCENARIOS_20
from rollcam_director.ablation import run_ablation
from rollcam_director.closed_loop_mc import run_monte_carlo
from rollcam_director.dsl import compile_director_prompt
from rollcam_director.isolation_model import isolation_report
from rollcam_director.ros2_bridge import DryRunTransport, RollCamBridge
from rollcam_director.ros2_node import self_check
from rollcam_director.trajectory import (
    StudioEnvironment,
    generate_naive_baseline_metrics,
    generate_trajectory,
)


def run_all_benchmarks() -> dict[str, Any]:
    env = StudioEnvironment()
    rows: list[dict[str, Any]] = []

    # Warm up regex & bytecode paths once before timing so cold import jitter does not skew scenario 1
    _warm = compile_director_prompt(
        SCENARIOS_20[0].prompt, robot_model=SCENARIOS_20[0].robot_model
    )
    generate_trajectory(_warm, env=env)

    plans = []
    core = []
    for sc in SCENARIOS_20:
        t0 = time.perf_counter()
        plan = compile_director_prompt(
            sc.prompt,
            robot_model=sc.robot_model,
            gimbal_enabled=sc.gimbal_enabled,
            plan_id=sc.scenario_id,
            scene=sc.scene,
        )
        plans.append(plan)
        traj = generate_trajectory(plan)
        if sc.scenario_id[:3] in ("S01", "S03", "S04", "S09"):
            core.append(traj)
        compile_ms = (time.perf_counter() - t0) * 1000.0

        transport = DryRunTransport()
        bridge = RollCamBridge(robot_model=sc.robot_model, transport=transport)
        exec_report = bridge.execute_trajectory(traj)
        naive = generate_naive_baseline_metrics(plan)

        m = traj.metrics
        rows.append(
            {
                **m.to_dict(),
                "scene": sc.scene,
                "measured_dry_run_max_gap_ms": exec_report.max_watchdog_gap_ms,
                "scenario_id": sc.scenario_id,
                "category": sc.category,
                "prompt": sc.prompt,
                "robot_model": sc.robot_model.value,
                "gimbal_enabled": sc.gimbal_enabled,
                "dsl_source": plan.dsl_source,
                "compile_ms": round(compile_ms, 3),
                "duration_s": m.duration_s,
                "sample_count": m.sample_count,
                "max_watchdog_gap_ms": m.max_watchdog_gap_ms,
                "deadzone_violation_count": m.deadzone_violation_count,
                "deadzone_violation_rate": m.deadzone_violation_rate,
                "collision_violation_count": m.collision_violation_count,
                "clearance_margin_violations": m.clearance_margin_violations,
                "min_clearance_m": m.min_clearance_m,
                "max_frame_step_m": m.max_frame_step_m,
                "tracking_rmse_m": m.tracking_rmse_m,
                "cmd_integration_rmse_m": m.cmd_integration_rmse_m,
                "cruise_linear_jerk_rms": m.cruise_linear_jerk_rms,
                "cruise_peak_linear_jerk": m.cruise_peak_linear_jerk,
                "full_frame_linear_jerk_rms": m.full_frame_linear_jerk_rms,
                "full_frame_peak_linear_jerk": m.full_frame_peak_linear_jerk,
                "linear_jerk_rms": m.cruise_linear_jerk_rms,
                "peak_linear_jerk": m.cruise_peak_linear_jerk,
                "vertical_jerk_rms": m.vertical_jerk_rms,
                "raw_imu_rms_mean": m.raw_imu_rms_mean,
                "gimbal_residual_rms_mean": m.gimbal_residual_rms_mean,
                "gimbal_isolation_db": m.gimbal_isolation_db,
                "min_action_switch_gap_ms": m.min_action_switch_gap_ms,
                "degraded_mode": m.degraded_mode,
                "exec_completed": exec_report.completed,
                "naive_deadzone_rate": naive["naive_deadzone_rate"],
                "naive_cruise_linear_jerk_rms": naive["naive_cruise_linear_jerk_rms"],
                "naive_full_frame_linear_jerk_rms": naive[
                    "naive_full_frame_linear_jerk_rms"
                ],
                "naive_linear_jerk_rms": naive["naive_cruise_linear_jerk_rms"],
                "naive_peak_linear_jerk": naive["naive_cruise_peak_linear_jerk"],
            }
        )

    gimbal_on_rows = [r for r in rows if r["gimbal_enabled"]]
    summary = {
        "scenario_count": len(rows),
        "all_completed": all(r["exec_completed"] for r in rows),
        "total_deadzone_violations": sum(r["deadzone_violation_count"] for r in rows),
        "rollcam_deadzone_violation_rate_pct": round(
            100.0 * sum(r["deadzone_violation_rate"] for r in rows) / len(rows), 4
        ),
        "naive_deadzone_violation_rate_pct": round(
            100.0 * sum(r["naive_deadzone_rate"] for r in rows) / len(rows), 2
        ),
        "total_collision_violations": sum(r["collision_violation_count"] for r in rows),
        "total_clearance_margin_violations": sum(
            r["clearance_margin_violations"] for r in rows
        ),
        "safety_corridor_threshold_m": env.safety_margin_m,
        "min_clearance_across_all_m": round(min(r["min_clearance_m"] for r in rows), 4),
        "max_frame_step_across_all_m": round(
            max(r["max_frame_step_m"] for r in rows), 5
        ),
        "mean_tracking_rmse_m": round(
            statistics.mean(r["tracking_rmse_m"] for r in rows), 5
        ),
        "max_tracking_rmse_m": round(max(r["tracking_rmse_m"] for r in rows), 5),
        "max_cmd_integration_rmse_m": round(
            max(r["cmd_integration_rmse_m"] for r in rows), 6
        ),
        "mean_compile_ms": round(statistics.mean(r["compile_ms"] for r in rows), 3),
        "max_compile_ms": round(max(r["compile_ms"] for r in rows), 3),
        "max_watchdog_gap_ms": round(max(r["max_watchdog_gap_ms"] for r in rows), 2),
        "mean_cruise_linear_jerk_rms": round(
            statistics.mean(r["cruise_linear_jerk_rms"] for r in rows), 3
        ),
        "naive_mean_cruise_linear_jerk_rms": round(
            statistics.mean(r["naive_cruise_linear_jerk_rms"] for r in rows), 3
        ),
        "mean_full_frame_linear_jerk_rms": round(
            statistics.mean(r["full_frame_linear_jerk_rms"] for r in rows), 3
        ),
        "naive_mean_full_frame_linear_jerk_rms": round(
            statistics.mean(r["naive_full_frame_linear_jerk_rms"] for r in rows), 3
        ),
        "mean_linear_jerk_rms": round(
            statistics.mean(r["cruise_linear_jerk_rms"] for r in rows), 3
        ),
        "naive_mean_linear_jerk_rms": round(
            statistics.mean(r["naive_cruise_linear_jerk_rms"] for r in rows), 3
        ),
        "mean_vertical_jerk_rms": round(
            statistics.mean(r["vertical_jerk_rms"] for r in rows), 4
        ),
        "simulated_gimbal_isolation_db": round(
            statistics.mean(r["gimbal_isolation_db"] for r in gimbal_on_rows), 2
        ),
        "mean_gimbal_isolation_db": round(
            statistics.mean(r["gimbal_isolation_db"] for r in gimbal_on_rows), 2
        ),
        "q1_degraded_scenarios_verified": sum(1 for r in rows if r["degraded_mode"]),
    }

    evidence = self_check()
    return {
        "version": evidence["config_version"],
        **evidence,
        "summary": summary,
        "scenarios": rows,
        "ablation": run_ablation(plans),
        "monte_carlo": run_monte_carlo(core),
        "isolation_2dof": isolation_report(),
        "fault_matrix": fault_matrix(),
    }


def main() -> None:
    report = run_all_benchmarks()
    out_path = Path(__file__).resolve().parent / "report.json"
    out_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    s = report["summary"]
    print("ROLLCAM 20-SCENARIO BENCHMARK SUMMARY")
    print("=====================================")
    for k, v in s.items():
        print(f"  {k}: {v}")
    print(f"Saved report -> {out_path}")


if __name__ == "__main__":
    main()
