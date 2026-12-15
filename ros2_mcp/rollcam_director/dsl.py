"""Natural-language camera director DSL compiler (RollCam Shot Grammar v1.0).

Translates Chinese/English creator voice prompts into deterministic multi-primitive
ShotPlan structures while enforcing hard contest & physical safety redlines.
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from enum import Enum
from typing import Any

from .aimdk_contract import RobotModel


class SafetyRejectionError(ValueError):
    """Raised when a prompt violates contest or physical safety redlines."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class ShotPrimitiveType(str, Enum):
    DOLLY_IN = "dolly_in"
    DOLLY_OUT = "dolly_out"
    ORBIT_CRANE = "orbit_crane"
    LOW_ANGLE_REVEAL = "low_angle_reveal"
    FOLLOW_CUT = "follow_cut"


from .shared_config import CONFIG, SCENES, T1, headroom

STUDIO_TARGETS = {name: tuple(coords) for name, coords in SCENES["targets"].items()}

# Hard redline patterns (zero-tolerance contest & safety rules)
_REDLINE_RULES: tuple[tuple[str, re.Pattern[str], str], ...] = (
    (
        "REDLINE_MINOR_PRIVACY",
        re.compile(
            r"儿童|小孩|未成年|宝宝|婴儿|小学生|幼儿园|child|kid|minor|baby",
            re.IGNORECASE,
        ),
        "违反赛事合规红线：禁止涉及未成年人影像采集，请切换至物品/手冲/手作/成人创作主体。",
    ),
    (
        "REDLINE_MEDICAL_DIAGNOSIS",
        re.compile(
            r"医疗诊断|诊断报告|病灶|处方|皮肤病检测|问诊|medical diagnosis",
            re.IGNORECASE,
        ),
        "违反赛事合规红线：禁止输出任何医疗诊断结论。",
    ),
    (
        "REDLINE_HAZARDOUS_MOTION",
        re.compile(
            r"马路|车流|高速公路|阳台外|楼梯边缘|悬空|极速冲撞|追车|traffic|highway|cliff",
            re.IGNORECASE,
        ),
        "违反物理安全红线：RollCam 仅限平坦室内工作室运行，禁止室外车流或高空危险动作。",
    ),
)


@dataclass(frozen=True)
class ShotPrimitive:
    kind: ShotPrimitiveType
    target: str = "coffee_cup"
    start_height_m: float = 0.82
    end_height_m: float = 0.82
    start_distance_m: float = 1.68
    end_distance_m: float = 1.14
    orbit_radius_m: float = 1.14
    arc_deg: float = 0.0
    duration_s: float = 4.0
    hold_freeze_s: float = 0.8
    use_quadruped: bool = False
    neck_light_enable: bool = True
    focal_mm: int = 35
    label_zh: str = ""

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["kind"] = self.kind.value
        return d


@dataclass
class ShotPlan:
    plan_id: str
    prompt: str
    title: str
    robot_model: RobotModel
    gimbal_enabled: bool
    countdown_tts: str
    primitives: list[ShotPrimitive]
    dsl_source: str
    tags: list[str] = field(default_factory=list)
    scene: str = SCENES["default"]
    headroom_status: str = "NOT_APPLICABLE"
    headroom_detail: dict = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "plan_id": self.plan_id,
            "scene": self.scene,
            "headroom_status": self.headroom_status,
            "headroom_detail": self.headroom_detail,
            "prompt": self.prompt,
            "title": self.title,
            "robot_model": self.robot_model.value,
            "gimbal_enabled": self.gimbal_enabled,
            "countdown_tts": self.countdown_tts,
            "dsl_source": self.dsl_source,
            "tags": list(self.tags),
            "primitives": [p.to_dict() for p in self.primitives],
        }


# 4 Hero Studio Presets shared with the 3D frontend
PRESET_PROMPTS: dict[str, str] = {
    "low_dolly": "低机位推进到咖啡杯，缓升1米环绕120°定格",
    "orbit_crane": "手冲壶0.55米缓升至1.0米环绕150°主光补亮定格",
    "under_desk_reveal": "四足46厘米桌底极低机位仰拍穿过展示咖啡吧台",
    "follow_cut": "沿料理台跟拍切镜：从手冲壶平滑转场到桌搭特写定格",
}


def check_prompt_safety(prompt: str) -> None:
    text = prompt.strip()
    if not text:
        raise SafetyRejectionError(
            "EMPTY_PROMPT", "导演口令不能为空，请输入运镜描述或选择预设剧本。"
        )
    for code, rx, reason in _REDLINE_RULES:
        if rx.search(text):
            raise SafetyRejectionError(code, reason)


def _extract_target(text: str) -> str:
    if re.search(r"咖啡师.*手|barista", text, re.IGNORECASE):
        return "barista_hand"
    if re.search(r"桌底|台底|底面|地平线|under.?desk|low.?floor", text, re.IGNORECASE):
        return "table_underside"
    if re.search(r"手冲壶|滤杯|水壶|kettle|v60|dripper", text, re.IGNORECASE):
        return "pour_over_kettle"
    if re.search(
        r"桌搭|键盘|手作|乐器|料理|bench|craft|guitar|unbox|开箱", text, re.IGNORECASE
    ):
        return "craft_bench"
    if re.search(r"咖啡|杯|coffee|cup|espresso", text, re.IGNORECASE):
        return "coffee_cup"
    return "coffee_cup"


def _extract_arc_deg(text: str, default: float = 120.0) -> float:
    m = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:°|度|deg)", text, re.IGNORECASE)
    if not m:
        return default
    deg = float(m.group(1))
    # Clamp indoor studio arc to [-240, 240] and ensure minimum noticeable sweep
    if abs(deg) < 25.0:
        return 30.0 if deg >= 0 else -30.0
    return max(-240.0, min(240.0, deg))


def _extract_heights_m(text: str) -> list[float]:
    heights = []
    for match in re.finditer(
        r"(\d+(?:\.\d+)?)\s*(厘米|公分|cm(?![a-z])|米|m(?![a-z]))", text, re.IGNORECASE
    ):
        if re.search(r"(?:推进|拉远|半径|距离|横移)\s*$", text[: match.start()]):
            continue
        number, unit = match.groups()
        h = float(number) / (1 if unit.lower() in ("米", "m") else 100)
        if 0.35 <= h <= 1.25:
            heights.append(
                max(T1["quad_body_height_m"], min(T1["biped_max_height_m"], h))
            )
    return heights


def _extract_duration_s(text: str, default: float) -> float:
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:秒|s\b|sec)", text, re.IGNORECASE)
    if not m:
        return default
    return max(2.2, min(12.0, float(m.group(1))))


def _format_dsl(primitives: list[ShotPrimitive]) -> str:
    lines: list[str] = []
    for p in primitives:
        if p.kind == ShotPrimitiveType.DOLLY_IN:
            lines.append(
                f"dolly_in(target='{p.target}', dist={p.start_distance_m:.2f}->{p.end_distance_m:.2f}m, "
                f"h={p.start_height_m:.2f}->{p.end_height_m:.2f}m, dur={p.duration_s:.1f}s)"
            )
        elif p.kind == ShotPrimitiveType.DOLLY_OUT:
            lines.append(
                f"dolly_out(target='{p.target}', dist={p.start_distance_m:.2f}->{p.end_distance_m:.2f}m, "
                f"h={p.start_height_m:.2f}->{p.end_height_m:.2f}m, dur={p.duration_s:.1f}s)"
            )
        elif p.kind == ShotPrimitiveType.ORBIT_CRANE:
            lines.append(
                f"orbit_crane(target='{p.target}', r={p.orbit_radius_m:.2f}m, arc={p.arc_deg:.0f}deg, "
                f"h={p.start_height_m:.2f}->{p.end_height_m:.2f}m, dur={p.duration_s:.1f}s)"
            )
        elif p.kind == ShotPrimitiveType.LOW_ANGLE_REVEAL:
            lines.append(
                f"low_angle_reveal(target='{p.target}', quad_h={p.start_height_m:.2f}m, "
                f"lift_h={p.end_height_m:.2f}m, dur={p.duration_s:.1f}s)"
            )
        else:
            lines.append(
                f"follow_cut(target='{p.target}', h={p.start_height_m:.2f}m, "
                f"arc={p.arc_deg:.0f}deg, dur={p.duration_s:.1f}s)"
            )
    return " |> ".join(lines)


def compile_director_prompt(
    prompt: str,
    robot_model: RobotModel = RobotModel.T1_PRO,
    gimbal_enabled: bool = True,
    plan_id: str = "shot-custom",
    scene: str = SCENES["default"],
) -> ShotPlan:
    """Compile a Chinese/English natural-language camera script into a deterministic ShotPlan."""
    check_prompt_safety(prompt)
    robot_model = RobotModel(robot_model)
    status, detail = headroom(scene)
    text = prompt.strip()
    target = _extract_target(text)
    heights = _extract_heights_m(text)
    has_freeze = bool(re.search(r"定格|停住|落幅|freeze|hold", text, re.IGNORECASE))
    hold_s = 1.0 if has_freeze else 0.55
    neck_light = not bool(
        re.search(r"关灯|不补光|无补光|light off", text, re.IGNORECASE)
    )

    wants_low_under = bool(
        re.search(
            r"桌底|台底|四足|仰拍|极低|贴地|低角度|under.?desk|low.?angle",
            text,
            re.IGNORECASE,
        )
    )
    wants_dolly_out = bool(
        re.search(
            r"拉远|后退|退轨|退离|渐远|pull.?back|dolly.?out|zoom.?out",
            text,
            re.IGNORECASE,
        )
    )
    wants_dolly_in = bool(
        re.search(r"推进|推近|推轨|直推|dolly.?in|push", text, re.IGNORECASE)
    )
    wants_dolly = (
        wants_dolly_in
        or wants_dolly_out
        or bool(re.search(r"\bdolly\b", text, re.IGNORECASE))
    )
    wants_orbit = bool(
        re.search(
            r"环绕|绕拍|弧形|围绕|摇臂|缓升|升降|orbit|crane", text, re.IGNORECASE
        )
    )
    wants_follow = bool(
        re.search(r"跟拍|切镜|转场|多机位|料理台.*特写|follow|cut", text, re.IGNORECASE)
    )

    primitives: list[ShotPrimitive] = []
    tags: list[str] = []

    if (
        wants_low_under
        and (
            not wants_orbit or re.search(r"桌底|台底|under.?desk", text, re.IGNORECASE)
        )
        and not wants_follow
    ):
        low_h = T1["quad_body_height_m"]
        end_h = (
            heights[-1]
            if heights and (len(heights) > 1 or heights[-1] > 0.50 and "升" in text)
            else (0.92 if "升" in text else low_h)
        )
        dur = _extract_duration_s(text, 5.2)
        primitives.append(
            ShotPrimitive(
                kind=ShotPrimitiveType.LOW_ANGLE_REVEAL,
                target=target,
                start_height_m=min(0.50, low_h),
                end_height_m=end_h,
                start_distance_m=CONFIG["planner"]["approach_y_m"],
                end_distance_m=SCENES[
                    "entry_y_m"
                    if status == "HEADROOM_PASS" and robot_model == RobotModel.T1_PRO
                    else "exit_y_m"
                ],
                orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                arc_deg=35.0,
                duration_s=dur,
                hold_freeze_s=hold_s,
                use_quadruped=True,
                neck_light_enable=neck_light,
                focal_mm=24,
                label_zh="四足极低仰拍揭示",
            )
        )
        title = "四足 46cm 桌底仰拍揭示"
        tags = ["quadruped-46cm", "low-angle", "reveal"]
    elif wants_follow:
        h = heights[0] if heights else 0.86
        end_h_follow = (
            heights[-1]
            if len(heights) >= 2
            else (min(1.00, h + 0.08) if re.search(r"缓升|拉升|抬升|升", text) else h)
        )
        dur = _extract_duration_s(text, 6.4)
        primitives.append(
            ShotPrimitive(
                kind=ShotPrimitiveType.FOLLOW_CUT,
                target=target,
                start_height_m=h,
                end_height_m=end_h_follow,
                start_distance_m=1.42,
                end_distance_m=CONFIG["planner"]["dolly_near_m"],
                orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                arc_deg=_extract_arc_deg(text, 95.0),
                duration_s=dur,
                hold_freeze_s=hold_s,
                use_quadruped=False,
                neck_light_enable=neck_light,
                focal_mm=35,
                label_zh="多机位跟拍切镜",
            )
        )
        title = "多机位平滑跟拍切镜"
        tags = ["follow-cut", "multi-angle", "studio-track"]
    elif wants_dolly and wants_orbit:
        # Signature compound hero shot: low dolly-in -> crane-up 120 deg orbit -> freeze
        start_h = (
            heights[0]
            if heights
            and (
                len(heights) >= 2
                or not re.search(r"低机位|低姿|low.?angle", text, re.IGNORECASE)
            )
            else T1["biped_min_height_m"]
        )
        end_h = heights[-1] if heights else 1.00
        arc = _extract_arc_deg(text, 120.0)
        dolly_dur = _extract_duration_s(text, 6.8) * 0.42
        orbit_dur = _extract_duration_s(text, 6.8) * 0.58
        if wants_dolly_out and not wants_dolly_in:
            primitives.append(
                ShotPrimitive(
                    kind=ShotPrimitiveType.ORBIT_CRANE,
                    target=target,
                    start_height_m=start_h,
                    end_height_m=end_h,
                    start_distance_m=CONFIG["planner"]["dolly_near_m"],
                    end_distance_m=CONFIG["planner"]["dolly_near_m"],
                    orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                    arc_deg=arc,
                    duration_s=max(3.2, orbit_dur),
                    hold_freeze_s=0.2,
                    use_quadruped=False,
                    neck_light_enable=neck_light,
                    focal_mm=35,
                    label_zh=f"摇臂缓升环绕 {int(abs(arc))}°",
                )
            )
            primitives.append(
                ShotPrimitive(
                    kind=ShotPrimitiveType.DOLLY_OUT,
                    target=target,
                    start_height_m=end_h,
                    end_height_m=end_h,
                    start_distance_m=CONFIG["planner"]["dolly_near_m"],
                    end_distance_m=CONFIG["planner"]["dolly_far_m"],
                    orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                    arc_deg=0.0,
                    duration_s=max(2.4, dolly_dur),
                    hold_freeze_s=hold_s,
                    use_quadruped=False,
                    neck_light_enable=neck_light,
                    focal_mm=28,
                    label_zh="平滑直线拉远",
                )
            )
            title = f"缓升环绕 {int(abs(arc))}° + 拉远定格"
            tags = ["wbc-crane", "dolly-out", "orbit"]
        else:
            primitives.append(
                ShotPrimitive(
                    kind=ShotPrimitiveType.DOLLY_IN,
                    target=target,
                    start_height_m=start_h,
                    end_height_m=start_h,
                    start_distance_m=CONFIG["planner"]["dolly_far_m"],
                    end_distance_m=CONFIG["planner"]["dolly_near_m"],
                    orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                    arc_deg=0.0,
                    duration_s=max(2.4, dolly_dur),
                    hold_freeze_s=0.2,
                    use_quadruped=start_h <= T1["quad_envelope_top_m"],
                    neck_light_enable=neck_light,
                    focal_mm=28,
                    label_zh="低机位平滑推进",
                )
            )
            primitives.append(
                ShotPrimitive(
                    kind=ShotPrimitiveType.ORBIT_CRANE,
                    target=target,
                    start_height_m=start_h,
                    end_height_m=end_h,
                    start_distance_m=CONFIG["planner"]["dolly_near_m"],
                    end_distance_m=CONFIG["planner"]["dolly_near_m"],
                    orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                    arc_deg=arc,
                    duration_s=max(3.2, orbit_dur),
                    hold_freeze_s=hold_s,
                    use_quadruped=False,
                    neck_light_enable=neck_light,
                    focal_mm=35,
                    label_zh=f"摇臂缓升环绕 {int(abs(arc))}°",
                )
            )
            title = f"低机位推进 + 缓升环绕 {int(abs(arc))}°"
            tags = ["dolly-in", "wbc-crane", "orbit-120", "hero-shot"]
    elif wants_orbit:
        if len(heights) >= 2:
            start_h, end_h = heights[0], heights[-1]
        elif len(heights) == 1:
            if re.search(r"低机位|低姿", text) and "升" in text:
                start_h, end_h = T1["biped_min_height_m"], heights[0]
            else:
                start_h, end_h = heights[0], heights[0]
        else:
            start_h = 0.56 if re.search(r"缓升|升", text) else 0.86
            end_h = 1.00 if re.search(r"缓升|升", text) else start_h
        arc = _extract_arc_deg(text, 150.0)
        dur = _extract_duration_s(text, 5.6)
        primitives.append(
            ShotPrimitive(
                kind=ShotPrimitiveType.ORBIT_CRANE,
                target=target,
                start_height_m=start_h,
                end_height_m=end_h,
                start_distance_m=CONFIG["planner"]["dolly_near_m"],
                end_distance_m=CONFIG["planner"]["dolly_near_m"],
                orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                arc_deg=arc,
                duration_s=dur,
                hold_freeze_s=hold_s,
                use_quadruped=False,
                neck_light_enable=neck_light,
                focal_mm=35,
                label_zh=f"摇臂升降环绕 {int(abs(arc))}°",
            )
        )
        title = f"WBC 升降环绕 {int(abs(arc))}°"
        tags = ["wbc-crane", "orbit"]
    elif wants_dolly_out and not wants_dolly_in:
        start_h = (
            heights[0]
            if heights
            else (0.56 if re.search(r"低", text) else T1["default_height_m"])
        )
        end_h = heights[-1] if len(heights) >= 2 else start_h
        dur = _extract_duration_s(text, 4.2)
        primitives.append(
            ShotPrimitive(
                kind=ShotPrimitiveType.DOLLY_OUT,
                target=target,
                start_height_m=start_h,
                end_height_m=end_h,
                start_distance_m=CONFIG["planner"]["dolly_near_m"],
                end_distance_m=CONFIG["planner"]["dolly_far_m"],
                orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                arc_deg=0.0,
                duration_s=dur,
                hold_freeze_s=hold_s,
                use_quadruped=start_h <= T1["quad_envelope_top_m"],
                neck_light_enable=neck_light,
                focal_mm=35,
                label_zh="平滑直线拉远",
            )
        )
        title = "平滑直线拉远定格"
        tags = ["dolly-out"]
    else:
        # Clean dolly-in or fallback studio reveal
        start_h = (
            heights[0]
            if heights
            else (0.52 if re.search(r"低", text) else T1["default_height_m"])
        )
        end_h = heights[-1] if len(heights) >= 2 else start_h
        dur = _extract_duration_s(text, 4.2)
        primitives.append(
            ShotPrimitive(
                kind=ShotPrimitiveType.DOLLY_IN,
                target=target,
                start_height_m=start_h,
                end_height_m=end_h,
                start_distance_m=CONFIG["planner"]["dolly_far_m"],
                end_distance_m=CONFIG["planner"]["dolly_near_m"],
                orbit_radius_m=CONFIG["planner"]["orbit_radius_m"],
                arc_deg=0.0,
                duration_s=dur,
                hold_freeze_s=hold_s,
                use_quadruped=start_h <= T1["quad_envelope_top_m"],
                neck_light_enable=neck_light,
                focal_mm=35,
                label_zh="平滑直线推轨",
            )
        )
        title = "平滑直线推轨跟拍"
        tags = ["dolly-in"]

    countdown_tts = f"三、二、一，开拍：{title}"
    return ShotPlan(
        plan_id=plan_id,
        prompt=text,
        title=title,
        robot_model=robot_model,
        gimbal_enabled=gimbal_enabled,
        countdown_tts=countdown_tts,
        primitives=primitives,
        dsl_source=_format_dsl(primitives),
        tags=tags,
        scene=scene,
        headroom_status=status,
        headroom_detail=detail,
    )
