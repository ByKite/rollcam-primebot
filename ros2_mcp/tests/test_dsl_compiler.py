"""Tests for natural-language director DSL compiler and contest redline rejection."""

import pytest

from rollcam_director.aimdk_contract import RobotModel
from rollcam_director.dsl import (
    PRESET_PROMPTS,
    SafetyRejectionError,
    ShotPrimitiveType,
    compile_director_prompt,
)


def test_hero_compound_prompt_compiles_dolly_and_orbit() -> None:
    plan = compile_director_prompt("低机位推进到咖啡杯，缓升1米环绕120°定格")
    assert len(plan.primitives) == 2
    assert plan.primitives[0].kind == ShotPrimitiveType.DOLLY_IN
    assert plan.primitives[1].kind == ShotPrimitiveType.ORBIT_CRANE
    assert plan.primitives[1].arc_deg == 120.0
    assert plan.primitives[1].end_height_m == 1.00
    assert "dolly_in" in plan.dsl_source and "orbit_crane" in plan.dsl_source


def test_quadruped_low_angle_reveal() -> None:
    plan = compile_director_prompt(PRESET_PROMPTS["under_desk_reveal"])
    assert plan.primitives[0].kind == ShotPrimitiveType.LOW_ANGLE_REVEAL
    assert plan.primitives[0].use_quadruped is True
    assert plan.primitives[0].start_height_m <= 0.48


def test_dolly_out_preserves_pull_back_semantics() -> None:
    plan = compile_director_prompt("从咖啡杯拉远，4秒定格")
    assert len(plan.primitives) == 1
    p = plan.primitives[0]
    assert p.kind == ShotPrimitiveType.DOLLY_OUT
    assert p.end_distance_m > p.start_distance_m + 0.4
    assert "dolly_out" in plan.dsl_source


def test_all_presets_compile_cleanly() -> None:
    for key, prompt in PRESET_PROMPTS.items():
        plan = compile_director_prompt(
            prompt, robot_model=RobotModel.T1_PRO, plan_id=key
        )
        assert plan.primitives
        assert plan.dsl_source


@pytest.mark.parametrize(
    "forbidden_prompt,expected_code",
    [
        ("帮我低机位跟拍客厅里的儿童玩耍", "REDLINE_MINOR_PRIVACY"),
        ("扫描皮肤输出医疗诊断报告", "REDLINE_MEDICAL_DIAGNOSIS"),
        ("室外马路追车流高速跟拍", "REDLINE_HAZARDOUS_MOTION"),
        ("   ", "EMPTY_PROMPT"),
    ],
)
def test_safety_redlines_blocked(forbidden_prompt: str, expected_code: str) -> None:
    with pytest.raises(SafetyRejectionError) as exc:
        compile_director_prompt(forbidden_prompt)
    assert exc.value.code == expected_code


@pytest.mark.parametrize(
    "text", ["手冲壶0.60米缓升至95厘米环绕90°", "手冲壶60cm缓升至0.95m环绕90°"]
)
def test_mixed_units(text):
    p = compile_director_prompt(text).primitives[0]
    assert (p.start_height_m, p.end_height_m) == (0.60, 0.95)


def test_single_height():
    assert all(
        p.start_height_m == p.end_height_m == 0.85
        for p in compile_director_prompt("85厘米推进环绕90°").primitives
    )
