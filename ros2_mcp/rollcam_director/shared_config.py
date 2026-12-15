"""Load and verify exact shared input bytes, not a re-serialization."""

import hashlib
import json
import math
from pathlib import Path

SHARED = Path(__file__).resolve().parents[2] / "shared"


def load(name):
    raw = (SHARED / name).read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != (SHARED / (name + ".sha256")).read_text().strip():
        raise ValueError("digest mismatch: " + name)
    return json.loads(raw), digest


CONFIG, CONFIG_SHA256 = load("rollcam_config.json")
MANIFEST, MANIFEST_SHA256 = load("sdk_contract_manifest.json")
SCENES = CONFIG["studio_scenes"]
T1, Q1 = CONFIG["robots"]["t1_pro"], CONFIG["robots"]["q1"]
LIMITS = CONFIG["limits"]
DZ = CONFIG["deadzone"]


def half_up(x):
    return int(math.floor(x + 0.5))  # noqa: RUF046


def headroom(scene):
    if scene not in ("desk_62", "desk_42"):
        raise ValueError("invalid scene")
    actual = SCENES[scene]["table_top"]["z"][0]
    required = round(
        T1["quad_envelope_top_m"] + CONFIG["vertical_clearance_margin_m"], 8
    )
    deficit = max(0.0, round(required - actual, 8))
    return ("HEADROOM_BLOCKED" if deficit else "HEADROOM_PASS"), {
        "required_m": required,
        "actual_m": actual,
        "deficit_m": deficit,
    }


def validate():
    if (
        CONFIG["config_version"] != "2.0.0"
        or CONFIG["rounding_rule"] != "half_up"
        or len(MANIFEST["interfaces"]) != 13
    ):
        raise ValueError("incompatible release")
    if not math.isclose(
        T1["quad_body_height_m"] + T1["gimbal_top_offset_m"], T1["quad_envelope_top_m"]
    ):
        raise ValueError("envelope")
    for robot, r in CONFIG["robots"].items():
        lo, hi = r["priority_range"]
        if (
            not lo <= r["priority"] <= hi
            or MANIFEST["interfaces"]["Imu"]["endpoint"][robot] != r["imu_topic"]
        ):
            raise ValueError(robot)
    if not (
        0
        < DZ["linear_min_mps"]
        < DZ["linear_safe_floor_mps"]
        < LIMITS["studio_max_linear_mps"]
        and 0
        < DZ["angular_min_radps"]
        < DZ["angular_safe_floor_radps"]
        < LIMITS["studio_max_angular_radps"]
    ):
        raise ValueError("deadzone")
    if (
        headroom("desk_62")[0] != "HEADROOM_PASS"
        or headroom("desk_42")[0] != "HEADROOM_BLOCKED"
    ):
        raise ValueError("headroom")


validate()
