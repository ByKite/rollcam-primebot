"""End-to-end 20-scenario quantitative benchmark regression tests."""

from benchmarks.run_benchmark import run_all_benchmarks
from rollcam_director.aimdk_contract import SAFETY_CORRIDOR_CLEARANCE_M


def test_20_scenarios_meet_strict_engineering_targets() -> None:
    report = run_all_benchmarks()
    s = report["summary"]
    assert s["scenario_count"] == 20
    assert s["all_completed"] is True
    assert s["total_deadzone_violations"] == 0
    assert s["rollcam_deadzone_violation_rate_pct"] == 0.0
    assert s["naive_deadzone_violation_rate_pct"] > 10.0
    assert s["total_collision_violations"] == 0
    assert s["total_clearance_margin_violations"] == 0
    assert s["min_clearance_across_all_m"] >= SAFETY_CORRIDOR_CLEARANCE_M
    assert s["max_frame_step_across_all_m"] <= 0.02
    assert s["max_cmd_integration_rmse_m"] < 1e-5
    assert s["max_watchdog_gap_ms"] <= 25.0
    assert s["mean_tracking_rmse_m"] < 0.05
    assert s["simulated_gimbal_isolation_db"] > 15.0
    assert s["q1_degraded_scenarios_verified"] == 2
    mc = report["monte_carlo"]
    a, b = mc["open_loop"], mc["closed_loop"]
    assert mc["pairs"] == 800 and b["collisions"] == b["deadzone_violations"] == 0
    assert b["rmse_m"]["p95"] < 0.5 * a["rmse_m"]["p95"]
    assert report["fault_matrix"]["passed"] == 15
    assert len(report["ablation"]["groups"]) == 4
    assert all(
        report[k] == "NOT_RUN"
        for k in (
            "HARDWARE_ACCEPTANCE",
            "LIVE_GRAPH_VERIFIED",
            "VIBRATION_PSD_CALIBRATION",
        )
    )
