"""Official PrimeBot T1 Pro / Q1 aimdk_msgs ROS2 contract definitions.

Field names, ROS2 topic/service paths, enum integers, watchdog limits, and
forbidden built-in input sources are aligned strictly with QyroTech/qyro-t1-sdk.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from enum import Enum, IntEnum
from typing import Any

from .shared_config import CONFIG, DZ, LIMITS, MANIFEST, Q1, T1, half_up

API = MANIFEST["interfaces"]
SRV_SET_MC_INPUT_SOURCE = API["SetMcInputSource"]["endpoint"]
SRV_GET_CURRENT_INPUT_SOURCE = API["GetCurrentInputSource"]["endpoint"]
SRV_SET_MC_ACTION = API["SetMcAction"]["endpoint"]
SRV_GET_MC_ACTION = API["GetMcAction"]["endpoint"]
SRV_SET_EXT_12V_POWER = API["SetExt12vPower"]["endpoint"]
SRV_SET_NECK_LIGHT = API["SetNeckLight"]["endpoint"]
SRV_LED_STRIP_COMMAND = API["LedStripCommand"]["endpoint"]
SRV_PLAY_TTS = API["PlayTts"]["endpoint"]
SRV_CAPTURE_JPEG = API["CaptureJpegImage"]["endpoint"]

TOPIC_LOCOMOTION_VELOCITY = API["McLocomotionVelocity"]["endpoint"]
TOPIC_ASR_RESULT = API["AsrResult"]["endpoint"]
TOPIC_IMU_TORSO_STATE = T1["imu_topic"]
TOPIC_TOUCH_STATE = API["TouchState"]["endpoint"]
TOPIC_NECK_LIGHT_STATE = "/aima/hal/neck_light/state"

# Safety & Timing Contracts
FORBIDDEN_BUILTIN_SOURCES: frozenset[str] = frozenset(
    {"rc", "pnc", "interaction", "vr", "app_proxy", "coreon_fusion"}
)
DEFAULT_SOURCE_NAME = "rollcam_director"
DEFAULT_SOURCE_PRIORITY = T1["priority"]
DEFAULT_CONTROL_HZ = CONFIG["control_hz_default"]
DEFAULT_DT = 1 / DEFAULT_CONTROL_HZ
MAX_WATCHDOG_MS = LIMITS["max_watchdog_ms"]
MIN_ACTION_INTERVAL_MS = LIMITS["min_action_interval_ms"]
HARDWARE_DEADZONE_LINEAR = DZ["linear_min_mps"]
HARDWARE_DEADZONE_ANGULAR = DZ["angular_min_radps"]
SAFE_MIN_LINEAR = DZ["linear_safe_floor_mps"]
SAFE_MIN_ANGULAR = DZ["angular_safe_floor_radps"]
STUDIO_MAX_LINEAR = LIMITS["studio_max_linear_mps"]
STUDIO_MAX_ANGULAR = LIMITS["studio_max_angular_radps"]
SAFETY_CORRIDOR_CLEARANCE_M = CONFIG["corridor_margin_m"]
IMU_WARN_ANGULAR_RMS = CONFIG["safety"]["imu_warn_rad_s"]


def stamp(t=0.0):
    sec, nanosec = divmod(half_up(t * 1e9), 10**9)
    return {"sec": sec, "nanosec": nanosec}


def common():
    return {"header": {"stamp": stamp()}}


def message_header(t=0.0, sequence=0):
    return {
        "stamp": stamp(t),
        "frame_id": "base_link",
        "sequence": sequence,
        "meas_stamp": stamp(t),
    }


class RobotModel(str, Enum):
    T1_PRO = "t1_pro"
    Q1 = "q1"


@dataclass(frozen=True)
class RobotSpec:
    model: RobotModel
    min_height_m: float
    max_height_m: float
    default_height_m: float
    supports_quadruped: bool
    supports_wbc_level: bool
    supports_ext_12v_power: bool
    supports_neck_light: bool
    gimbal_mount_offset_m: float
    touch_estop_sensor_id: int  # T1: 1=back, 2=chest; Q1: 1=head
    footprint_radius_m: float

    priority_range: tuple[int, int]
    imu_topic: str


ROBOT_SPECS = {
    RobotModel(model): RobotSpec(
        RobotModel(model),
        r.get("quad_body_height_m", r.get("fixed_height_m")),
        r.get("biped_max_height_m", r.get("fixed_height_m")),
        r.get("default_height_m", r.get("fixed_height_m")),
        model == "t1_pro",
        model == "t1_pro",
        r["ext_12v_supported"],
        r["neck_light_supported"],
        r.get("camera_optical_offset_m", 0.0),
        r["touch_sensors"][0]["sensor_id"],
        r["chassis_radius_m"],
        tuple(r["priority_range"]),
        r["imu_topic"],
    )
    for model, r in CONFIG["robots"].items()
}

E = MANIFEST["enums"]
McAction = IntEnum(
    "McAction",
    {
        **E["McAction"],
        **E["Q1McAction"],
        "Q1_BIPED_WALK_RUN": Q1["default_walk_action"],
        "Q1_BIPED_QUIET_WALK": Q1["optional_walk_action"],
    },
)
McInputAction = IntEnum("McInputAction", E["McInputAction"])
LedStripMode = IntEnum("LedStripMode", E["LedStripCommand"])
TouchEventType = IntEnum("TouchEventType", E["TouchState"])


def validate_custom_source(source: str) -> str:
    cleaned = source.strip()
    if not cleaned:
        raise ValueError("Input source cannot be empty (SDK error -10002).")
    if cleaned.lower() in FORBIDDEN_BUILTIN_SOURCES:
        raise ValueError(
            f"Input source '{cleaned}' collides with forbidden PrimeBot built-in source "
            f"{sorted(FORBIDDEN_BUILTIN_SOURCES)}."
        )
    return cleaned


def height_m_to_wbc_level(height_m: float) -> float:
    """Map T1 Pro continuous height [0.46 m, 1.00 m] -> WBC level [-1.0, 1.0]."""
    lo, hi = T1["quad_body_height_m"], T1["biped_max_height_m"]
    if height_m <= lo:
        return -1.0
    if height_m >= hi:
        return 1.0
    return (height_m - (lo + hi) / 2) / ((hi - lo) / 2)


def wbc_level_to_height_m(level: float) -> float:
    """Inverse map WBC level [-1.0, 1.0] -> T1 Pro camera height [0.46 m, 1.00 m]."""
    clamped = max(-1.0, min(1.0, level))
    lo, hi = T1["quad_body_height_m"], T1["biped_max_height_m"]
    return lo + (hi - lo) * ((clamped + 1) / 2)


@dataclass
class McInputSourceRequest:
    action: McInputAction
    name: str
    priority: int = DEFAULT_SOURCE_PRIORITY
    timeout_ms: int = int(MAX_WATCHDOG_MS)
    robot_model: RobotModel = RobotModel.T1_PRO

    def __post_init__(self) -> None:
        self.name = validate_custom_source(self.name)
        lo, hi = ROBOT_SPECS[self.robot_model].priority_range
        if type(self.priority) != int or not lo <= self.priority <= hi:
            raise ValueError("source priority outside robot range")
        if not (200 <= self.timeout_ms <= int(MAX_WATCHDOG_MS)):
            raise ValueError(
                f"Watchdog timeout must be in [200, 1000] ms, got {self.timeout_ms}"
            )

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_SET_MC_INPUT_SOURCE,
            "type": "aimdk_msgs/srv/SetMcInputSource",
            "payload": {
                "request": common(),
                "action": {"value": int(self.action)},
                "input_source": {
                    "name": self.name,
                    "priority": self.priority,
                    "timeout": self.timeout_ms,
                },
            },
        }


@dataclass
class SetMcActionRequest:
    source: str
    action: McAction
    action_desc: str = ""

    def __post_init__(self) -> None:
        self.source = validate_custom_source(self.source)
        if not self.action_desc:
            self.action_desc = self.action.name

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_SET_MC_ACTION,
            "type": "aimdk_msgs/srv/SetMcAction",
            "payload": {
                "header": {"stamp": stamp()},
                "source": self.source,
                "command": {
                    "action": {"value": int(self.action)},
                    "action_desc": self.action_desc,
                },
            },
        }


@dataclass
class GetMcActionRequest:
    """Poll current motion-control action state to confirm RUNNING before streaming velocity."""

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_GET_MC_ACTION,
            "type": "aimdk_msgs/srv/GetMcAction",
            "payload": {"request": common()},
        }


@dataclass
class McLocomotionVelocityMsg:
    timestamp_s: float
    source: str
    forward_velocity: float
    lateral_velocity: float
    angular_velocity: float
    level: float = 0.0
    sequence: int = 0
    pitch_velocity: float = 0.0  # Reserved on T1 SDK (inactive)

    def __post_init__(self) -> None:
        self.source = validate_custom_source(self.source)
        self.level = max(-1.0, min(1.0, float(self.level)))

    def deadzone_violations(self) -> list[str]:
        """Return list of axes violating official (0, 0.20) deadzone."""
        bad: list[str] = []
        if 0 < abs(self.forward_velocity) <= HARDWARE_DEADZONE_LINEAR:
            bad.append(f"forward_velocity={self.forward_velocity:.4f}")
        if 0 < abs(self.lateral_velocity) <= HARDWARE_DEADZONE_LINEAR:
            bad.append(f"lateral_velocity={self.lateral_velocity:.4f}")
        if 0 < abs(self.angular_velocity) <= HARDWARE_DEADZONE_ANGULAR:
            bad.append(f"angular_velocity={self.angular_velocity:.4f}")
        return bad

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "topic": TOPIC_LOCOMOTION_VELOCITY,
            "type": API["McLocomotionVelocity"]["type"],
            "payload": {
                "header": message_header(self.timestamp_s, self.sequence),
                "source": self.source,
                "forward_velocity": self.forward_velocity,
                "lateral_velocity": self.lateral_velocity,
                "angular_velocity": self.angular_velocity,
                "pitch_velocity": self.pitch_velocity,
                "level": self.level,
            },
        }


@dataclass
class GetCurrentInputSourceRequest:
    def to_ros_dict(self):
        return {
            "service": SRV_GET_CURRENT_INPUT_SOURCE,
            "type": API["GetCurrentInputSource"]["type"],
            "payload": {"request": common()},
        }


@dataclass
class CaptureJpegImageRequest:
    camera_id: str
    timeout_ms: int = 1000

    def to_ros_dict(self):
        return {
            "service": SRV_CAPTURE_JPEG,
            "type": API["CaptureJpegImage"]["type"],
            "payload": {
                "request": common(),
                "camera_id": self.camera_id,
                "timeout_ms": self.timeout_ms,
            },
        }


@dataclass
class SetExt12vPowerRequest:
    enable: bool

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_SET_EXT_12V_POWER,
            "type": "aimdk_msgs/srv/SetExt12vPower",
            "payload": {"request": common(), "enable": self.enable},
        }


@dataclass
class SetNeckLightRequest:
    enable: bool
    brightness: int

    def __post_init__(self) -> None:
        self.brightness = max(0, min(100, int(self.brightness)))

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_SET_NECK_LIGHT,
            "type": "aimdk_msgs/srv/SetNeckLight",
            "payload": {
                "request": common(),
                "enable": self.enable,
                "brightness": self.brightness,
            },
        }


@dataclass
class LedStripCommandRequest:
    led_strip_mode: LedStripMode
    r: int = 0
    g: int = 0
    b: int = 0
    period: int = 0

    def __post_init__(self) -> None:
        self.r = max(0, min(255, int(self.r)))
        self.g = max(0, min(255, int(self.g)))
        self.b = max(0, min(255, int(self.b)))
        self.period = max(0, min(65535, int(self.period)))

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_LED_STRIP_COMMAND,
            "type": "aimdk_msgs/srv/LedStripCommand",
            "payload": {
                "request": common(),
                "led_strip_mode": int(self.led_strip_mode),
                "r": self.r,
                "g": self.g,
                "b": self.b,
                "period": self.period,
            },
        }


@dataclass
class PlayTtsRequestMsg:
    text: str
    domain: str = DEFAULT_SOURCE_NAME
    priority_level: int = 6
    priority_weight: int = 0
    trace_id: str = "rollcam-cue"
    is_interrupted: bool = True

    def to_ros_dict(self) -> dict[str, Any]:
        return {
            "service": SRV_PLAY_TTS,
            "type": "aimdk_msgs/srv/PlayTts",
            "payload": {
                "header": common(),
                "tts_req": {
                    "text": self.text,
                    "priority_level": {"value": self.priority_level},
                    "priority_weight": self.priority_weight,
                    "domain": self.domain,
                    "trace_id": self.trace_id,
                    "is_interrupted": self.is_interrupted,
                },
            },
        }


@dataclass
class AsrResultMsg:
    text: str
    event_id: str = "asr-001"
    is_final: bool = True
    confidence: float = 0.96
    language: str = "zh"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def to_ros_dict(self):
        return {
            "topic": TOPIC_ASR_RESULT,
            "type": API["AsrResult"]["type"],
            "payload": dict(header=message_header(), **self.to_dict()),
        }


@dataclass
class TouchStateMsg:
    sensor_id: int
    event_type: TouchEventType
    timestamp_s: float = 0.0

    def to_ros_dict(self):
        return {
            "topic": TOPIC_TOUCH_STATE,
            "type": API["TouchState"]["type"],
            "payload": {
                "header": message_header(self.timestamp_s),
                "sensor_id": self.sensor_id,
                "event_type": int(self.event_type),
            },
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "topic": TOPIC_TOUCH_STATE,
            "sensor_id": self.sensor_id,
            "event_type": int(self.event_type),
            "timestamp_s": self.timestamp_s,
        }


@dataclass
class ImuTorsoStateMsg:
    timestamp_s: float
    qx: float = 0.0
    qy: float = 0.0
    qz: float = 0.0
    qw: float = 1.0
    wx: float = 0.0
    wy: float = 0.0
    wz: float = 0.0
    ax: float = 0.0
    ay: float = 0.0
    az: float = 9.81
    gimbal_enabled: bool = True
    raw_vibration_rms: float = 0.0
    gimbal_residual_rms: float = 0.0
    jitter_warning: bool = False
    extra: dict[str, Any] = field(default_factory=dict)

    robot_model: RobotModel = RobotModel.T1_PRO

    def to_ros_dict(self):
        return {
            "topic": ROBOT_SPECS[self.robot_model].imu_topic,
            "type": API["Imu"]["type"],
            "payload": {
                "header": {"stamp": stamp(self.timestamp_s), "frame_id": "imu"},
                "orientation": {"x": self.qx, "y": self.qy, "z": self.qz, "w": self.qw},
                "angular_velocity": {"x": self.wx, "y": self.wy, "z": self.wz},
                "linear_acceleration": {"x": self.ax, "y": self.ay, "z": self.az},
                "orientation_covariance": [0.0] * 9,
                "angular_velocity_covariance": [0.0] * 9,
                "linear_acceleration_covariance": [0.0] * 9,
            },
        }
