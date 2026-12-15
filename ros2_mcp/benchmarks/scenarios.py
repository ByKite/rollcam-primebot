"""20 representative single-creator indoor studio camera scenarios for RollCam benchmarking."""

from __future__ import annotations

from dataclasses import dataclass

from rollcam_director.aimdk_contract import RobotModel


@dataclass(frozen=True)
class BenchmarkScenario:
    scenario_id: str
    category: str
    prompt: str
    robot_model: RobotModel = RobotModel.T1_PRO
    gimbal_enabled: bool = True
    expect_degraded: bool = False
    scene: str = "desk_62"


SCENARIOS_20: tuple[BenchmarkScenario, ...] = (
    BenchmarkScenario(
        "S01_hero_dolly_orbit",
        "手冲咖啡主镜",
        "低机位推进到咖啡杯，缓升1米环绕120°定格",
    ),
    BenchmarkScenario(
        "S02_kettle_orbit_crane",
        "手冲壶摇臂",
        "手冲壶0.55米缓升至1.0米环绕150°定格",
    ),
    BenchmarkScenario(
        "S03_under_desk_quad_reveal",
        "四足极低机位",
        "四足46厘米桌底极低机位仰拍穿过展示咖啡吧台",
    ),
    BenchmarkScenario(
        "S04_follow_cut_bench",
        "料理台切镜",
        "沿料理台跟拍切镜：从手冲壶平滑转场到桌搭特写定格",
    ),
    BenchmarkScenario(
        "S05_unbox_low_dolly",
        "数码开箱推轨",
        "52厘米低机位推进到桌搭开箱区域，5秒定格",
    ),
    BenchmarkScenario(
        "S06_keyboard_crane_up",
        "桌搭缓升环绕",
        "桌搭0.60米缓升到1.0米环绕90°定格",
    ),
    BenchmarkScenario(
        "S07_espresso_pull_back",
        "意式浓缩拉远",
        "从咖啡杯拉远，4秒平稳定格",
    ),
    BenchmarkScenario(
        "S08_wide_180_studio_orbit",
        "大角度弧轨环绕",
        "手冲壶0.70米缓升至0.98米环绕180°展示片场",
    ),
    BenchmarkScenario(
        "S09_quad_crawl_and_lift",
        "四足仰拍拉升",
        "四足46厘米极低机位仰拍桌底并拉升至0.95米定格",
    ),
    BenchmarkScenario(
        "S10_counter_clockwise_orbit",
        "反向弧形环绕",
        "咖啡杯0.85米环绕-120°定格",
    ),
    BenchmarkScenario(
        "S11_natural_light_no_neck",
        "自然光无补光",
        "咖啡杯0.75米缓升至0.95米环绕100°关灯自然光拍摄",
    ),
    BenchmarkScenario(
        "S12_fast_accent_dolly_orbit",
        "快节奏短视频转场",
        "低机位推进到咖啡杯并环绕60°定格，4秒完成",
    ),
    BenchmarkScenario(
        "S13_craft_ceramic_orbit",
        "手作器物展示",
        "桌搭手作台0.62米缓升至0.92米环绕135°定格",
    ),
    BenchmarkScenario(
        "S14_english_creator_prompt",
        "英文口令兼容",
        "Low angle dolly push to coffee cup then crane orbit 110 deg hold",
    ),
    BenchmarkScenario(
        "S15_multi_cut_high_eye",
        "高机位料理切镜",
        "0.92米高机位沿料理台跟拍切镜到桌搭定格",
    ),
    BenchmarkScenario(
        "S16_gimbal_off_comparison",
        "无云台防抖对照",
        "四足46厘米桌底极低机位仰拍咖啡吧台",
        robot_model=RobotModel.T1_PRO,
        gimbal_enabled=False,
        scene="desk_42",
    ),
    BenchmarkScenario(
        "S17_q1_level_orbit",
        "Q1定高环绕",
        "咖啡杯0.88米环绕120°定格",
        robot_model=RobotModel.Q1,
        expect_degraded=False,
    ),
    BenchmarkScenario(
        "S18_q1_crane_degraded",
        "Q1升降诚实降级",
        "手冲壶0.55米缓升至1.0米环绕120°定格",
        robot_model=RobotModel.Q1,
        expect_degraded=True,
    ),
    BenchmarkScenario(
        "S19_q1_quad_degraded",
        "Q1四足诚实降级",
        "四足46厘米桌底极低机位仰拍展示咖啡吧台",
        robot_model=RobotModel.Q1,
        expect_degraded=True,
    ),
    BenchmarkScenario(
        "S20_q1_follow_cut",
        "Q1多机位跟拍",
        "0.88米沿料理台跟拍切镜到桌搭定格",
        robot_model=RobotModel.Q1,
        expect_degraded=False,
    ),
)
