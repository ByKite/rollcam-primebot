"""Tests for Minimum-Jerk trajectory generation, deadzone safety, collisions, lighting & Q1 degradation."""

import math

from rollcam_director.aimdk_contract import (
    MAX_WATCHDOG_MS,
    MIN_ACTION_INTERVAL_MS,
    SAFETY_CORRIDOR_CLEARANCE_M,
    RobotModel,
)
from rollcam_director.dsl import PRESET_PROMPTS, STUDIO_TARGETS, compile_director_prompt
from rollcam_director.trajectory import (
    compute_neck_light_brightness,
    generate_trajectory,
)


def test_all_t1_presets_zero_deadzone_corridor_safe_and_zero_teleport() -> None:
    for key, prompt in PRESET_PROMPTS.items():
        plan = compile_director_prompt(
            prompt, robot_model=RobotModel.T1_PRO, plan_id=key
        )
        traj = generate_trajectory(plan)
        m = traj.metrics
        assert m.deadzone_violation_count == 0, f"{key} had deadzone violations"
        assert m.collision_violation_count == 0, f"{key} had collision violations"
        assert m.clearance_margin_violations == 0, f"{key} violated 0.28m corridor"
        assert m.min_clearance_m >= SAFETY_CORRIDOR_CLEARANCE_M, (
            f"{key} clearance={m.min_clearance_m}"
        )
        assert m.max_frame_step_m <= 0.02, (
            f"{key} had teleport jump {m.max_frame_step_m}m"
        )
        assert m.cmd_integration_rmse_m < 1e-5, (
            f"{key} velocity integration mismatch {m.cmd_integration_rmse_m}"
        )
        assert m.max_watchdog_gap_ms < MAX_WATCHDOG_MS
        assert m.max_watchdog_gap_ms <= 25.0
        if m.action_switch_count > 1:
            assert m.min_action_switch_gap_ms >= MIN_ACTION_INTERVAL_MS


def test_dolly_out_monotonically_increases_distance_to_coffee_cup() -> None:
    plan = compile_director_prompt(
        "从咖啡杯拉远，4秒定格", robot_model=RobotModel.T1_PRO
    )
    traj = generate_trajectory(plan)
    cup_x, cup_y, _ = STUDIO_TARGETS["coffee_cup"]
    dists = [math.hypot(p.x - cup_x, p.y - cup_y) for p in traj.points]
    assert dists[-1] > dists[0] + 0.45
    assert all(dists[i] >= dists[i - 1] - 1e-5 for i in range(1, len(dists)))
    assert traj.metrics.deadzone_violation_count == 0
    assert traj.metrics.min_clearance_m >= SAFETY_CORRIDOR_CLEARANCE_M
    assert traj.metrics.max_frame_step_m <= 0.02


def test_q1_honestly_degrades_crane_and_quadruped() -> None:
    plan = compile_director_prompt(
        PRESET_PROMPTS["under_desk_reveal"], robot_model=RobotModel.Q1
    )
    traj = generate_trajectory(plan)
    assert traj.metrics.degraded_mode is True
    assert traj.metrics.degradation_notes
    assert all(abs(p.z - 0.88) < 1e-3 for p in traj.points)
    assert traj.metrics.deadzone_violation_count == 0
    assert traj.metrics.collision_violation_count == 0


def test_neck_light_inverse_square_exposure() -> None:
    near = compute_neck_light_brightness(0.8, enabled=True)
    far = compute_neck_light_brightness(1.5, enabled=True)
    off = compute_neck_light_brightness(1.0, enabled=False)
    assert off == 0
    assert 18 <= near < far <= 92


def test_gimbal_isolation_reduces_imu_residual() -> None:
    p_on = compile_director_prompt(PRESET_PROMPTS["low_dolly"], gimbal_enabled=True)
    p_off = compile_director_prompt(PRESET_PROMPTS["low_dolly"], gimbal_enabled=False)
    t_on = generate_trajectory(p_on)
    t_off = generate_trajectory(p_off)
    assert (
        t_on.metrics.gimbal_residual_rms_mean
        < t_off.metrics.gimbal_residual_rms_mean * 0.2
    )
    assert t_on.metrics.gimbal_isolation_db > 15.0


import pytest


@pytest.mark.parametrize("hz", [25, 50, 100])
@pytest.mark.parametrize("lift", [54, 55, 95])
def test_exit_and_reverse(hz, lift):
    t = generate_trajectory(
        compile_director_prompt(f"四足46厘米桌底仰拍抬升至{lift}厘米"), control_hz=hz
    )
    assert [r.action for _, r in t.action_events] == [300, 20, 102, 10, 300]
    assert min(p.y for p in t.points) == pytest.approx(0.05)
    assert all(
        p.t == k / hz and (p.z <= 0.50 or p.y >= 1.02) for k, p in enumerate(t.points)
    )
    assert (
        sum(p.phase == "reversal_hold" and p.forward_velocity == 0 for p in t.points)
        == 4
    )
    assert t.metrics.min_action_switch_gap_ms >= 500 and t.points[
        -1
    ].z == pytest.approx(lift / 100)
    assert all(p.action == 102 for p in t.points if p.forward_velocity)
    assert t.metrics.body_signed_jerk["forward"]["peak"] > 0


def test_hard_headroom_gate():
    t = generate_trajectory(
        compile_director_prompt("四足46厘米桌底仰拍", scene="desk_42")
    )
    assert t.plan.headroom_status == "HEADROOM_BLOCKED"
    assert t.metrics.headroom_detail == {
        "required_m": 0.58,
        "actual_m": 0.42,
        "deficit_m": 0.16,
    }
    assert min(p.y for p in t.points) >= 1.02


def test_half_tick_and_inclusive_endpoint():
    t = generate_trajectory(compile_director_prompt("推进4.25秒定格"))
    assert sum(p.phase in ("dolly_in", "settle") for p in t.points) == 213
    out = generate_trajectory(compile_director_prompt("46厘米拉远"))
    assert out.points[-1].y == pytest.approx(1.68)
