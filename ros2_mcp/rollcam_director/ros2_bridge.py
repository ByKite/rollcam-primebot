"""Lease and action transactions; time on the wire is independent of plan time."""

from __future__ import annotations

import hmac
import math
import os
import threading
import time
from dataclasses import dataclass, field, replace
from typing import Any, Protocol

from .aimdk_codec import StrictFakeAimdkMsgs, defaults
from .aimdk_contract import (
    API,
    DEFAULT_SOURCE_NAME,
    DEFAULT_SOURCE_PRIORITY,
    IMU_WARN_ANGULAR_RMS,
    MAX_WATCHDOG_MS,
    MIN_ACTION_INTERVAL_MS,
    ROBOT_SPECS,
    SRV_GET_CURRENT_INPUT_SOURCE,
    SRV_GET_MC_ACTION,
    SRV_SET_MC_ACTION,
    SRV_SET_MC_INPUT_SOURCE,
    AsrResultMsg,
    GetCurrentInputSourceRequest,
    GetMcActionRequest,
    LedStripCommandRequest,
    LedStripMode,
    McAction,
    McInputAction,
    McInputSourceRequest,
    McLocomotionVelocityMsg,
    PlayTtsRequestMsg,
    RobotModel,
    SetExt12vPowerRequest,
    SetMcActionRequest,
    SetNeckLightRequest,
    TouchEventType,
    TouchStateMsg,
    stamp,
    validate_custom_source,
)
from .shared_config import CONFIG, LIMITS, Q1
from .trajectory import CompiledTrajectory


class RosTransport(Protocol):
    mode: str

    def call_service(self, payload: dict[str, Any]) -> dict[str, Any]: ...
    def publish(self, payload: dict[str, Any]) -> None: ...


@dataclass
class DryRunTransport:
    """Deterministic in-memory ROS2 transport for offline simulation, CI & audit."""

    mode: str = "dry_run"
    service_calls: list[dict[str, Any]] = field(default_factory=list)
    published_msgs: list[dict[str, Any]] = field(default_factory=list)

    current: dict = field(default_factory=dict)
    command: dict = field(default_factory=dict)

    def call_service(self, payload):
        self.service_calls.append(payload)
        srv = payload["service"]
        data = payload["payload"]
        name = payload["type"].split("/")[-1]
        out = defaults(API[name]["response"])
        root = out.get("response", out.get("header"))
        if "state" in root:
            root["state"]["value"] = 1
        if "status" in root:
            root["status"]["value"] = 1
        root.get("header", root)["stamp"] = stamp(time.monotonic())
        if srv == SRV_SET_MC_INPUT_SOURCE:
            self.current = (
                data["input_source"] if data["action"]["value"] != 1003 else {}
            )
        if srv == SRV_GET_CURRENT_INPUT_SOURCE:
            out["input_source"] = self.current.copy()
        if srv == SRV_SET_MC_ACTION:
            self.command = data
        if srv == SRV_GET_MC_ACTION:
            cmd = self.command["command"]
            out["info"].update(
                current_action=cmd["action"].copy(),
                source=self.command["source"],
                status={"value": 100},
                switch_ready=True,
                action_desc=cmd["action_desc"],
            )
        if name == "PlayTts":
            out["tts_resp"]["is_success"] = True
        return out

    def publish(self, payload):
        self.published_msgs.append(payload)


@dataclass
class InputSourceLease:
    source: str
    generation: int = 0
    active: bool = False
    last_stamp: int = -1

    def begin(self):
        self.generation += 1
        self.active = False
        return self.generation

    def accept(self, generation, header):
        t = header["stamp"]
        ns = t["sec"] * 10**9 + t["nanosec"]
        if generation != self.generation or ns < self.last_stamp:
            raise RuntimeError("stale lease or timestamp")
        self.last_stamp = ns

    def confirm(self, generation, response):
        self.accept(generation, response["response"]["header"])
        if response["input_source"]["name"] != self.source:
            raise RuntimeError("input source preempted")
        self.active = True


@dataclass
class ActionTransaction:
    generation: int
    action: int
    state: str = "PENDING"

    def observe(self, lease, response):
        if not lease.active:
            raise RuntimeError("no lease")
        lease.accept(self.generation, response["header"])
        info = response["info"]
        if info["source"] != lease.source:
            raise RuntimeError("action source mismatch")
        running = (
            info["status"]["value"] == 100
            and info["current_action"]["value"] == self.action
            and info["switch_ready"] is True
        )
        self.state = "RUNNING" if running else "WAITING"
        return running


@dataclass
class ExecutionReport:
    plan_id: str
    robot_model: str
    transport_mode: str
    simulated: bool
    completed: bool
    aborted_by_estop: bool
    service_call_count: int
    velocity_frame_count: int
    max_watchdog_gap_ms: float
    deadzone_violations: int
    clearance_margin_violations: int
    imu_warnings: int
    ext12v_power_active: bool
    notes: list[str] = field(default_factory=list)


class RollCamBridge:
    """High-level ROS2 execution director bound to official aimdk_msgs services/topics."""

    def __init__(
        self,
        robot_model: RobotModel = RobotModel.T1_PRO,
        source: str = DEFAULT_SOURCE_NAME,
        priority: int = DEFAULT_SOURCE_PRIORITY,
        transport: RosTransport | None = None,
        *,
        clock=time.monotonic,
        sleep=time.sleep,
        operator_token=None,
    ):
        self.source = validate_custom_source(source)
        self.priority = priority
        self.transport = transport or DryRunTransport()
        self.clock = clock
        self.sleep = sleep
        self.estop_active = self.ext12v_enabled = self.source_registered = False
        self.last_trajectory = None
        self.lease = InputSourceLease(self.source)
        self._busy = threading.Lock()
        self._io = threading.RLock()
        self._token = operator_token or os.environ.get("ROLLCAM_OPERATOR_TOKEN")
        self._last_action = -math.inf
        self._dirty = False
        self._calls = 0
        self._sequence = 0
        self.set_robot(robot_model)

    def set_robot(self, model):
        if self._dirty or self._busy.locked():
            raise RuntimeError("bridge busy")
        model = RobotModel(model)
        McInputSourceRequest(
            McInputAction.INPUTACTION_ADD, self.source, self.priority, robot_model=model
        )
        if getattr(self, "robot_model", model) != model:
            self.last_trajectory = None
        self.robot_model = model
        self.spec = ROBOT_SPECS[model]
        self.codec = StrictFakeAimdkMsgs(model)

    @property
    def is_dry_run(self):
        return self.transport.mode == "dry_run"

    def _call(self, req, allow_busy=False):
        msg = self.codec.validate(req.to_ros_dict())
        name = msg["type"].split("/")[-1]
        self._calls += 1
        with self._io:
            if self.estop_active and not self._cleaning:
                raise RuntimeError("estop latched")
            raw = self.transport.call_service(msg)
        if raw.get("generation", self.lease.generation) != self.lease.generation:
            raise RuntimeError("stale generation")
        out = self.codec.response(
            name, {k: v for k, v in raw.items() if k != "generation"}
        )
        root = out.get("response", out.get("header"))
        header = root.get("header", root)
        code = header["code"]
        if code == -10001 and allow_busy:
            return None
        state = root.get("state", root.get("status"))
        if code or state and state["value"] not in (1, 200, 300, 400):
            raise RuntimeError(f"{name} rejected: {code}")
        if name == "SetMcAction":
            self.lease.accept(self.lease.generation, header)
        return out

    def register_input_source(self):
        generation = self.lease.begin()
        self._dirty = True
        self.source_registered = True
        result = self._call(
            McInputSourceRequest(
                McInputAction.INPUTACTION_ADD,
                self.source,
                self.priority,
                robot_model=self.robot_model,
            )
        )
        self.lease.accept(generation, result["response"]["header"])
        self.lease.confirm(generation, self._call(GetCurrentInputSourceRequest()))
        return result

    def release_input_source(self):
        if self.source_registered:
            self._call(
                McInputSourceRequest(
                    McInputAction.INPUTACTION_DELETE,
                    self.source,
                    self.priority,
                    robot_model=self.robot_model,
                )
            )
            self.source_registered = False
            self.lease.active = False
            self.lease.generation += 1

    def set_gimbal_power(self, enable):
        out = self._call(SetExt12vPowerRequest(enable))
        self.ext12v_enabled = enable
        return out

    def _publish_zero(self):
        self.transport.publish(
            self.codec.validate(
                McLocomotionVelocityMsg(
                    self.clock(), self.source, 0.0, 0.0, 0.0, sequence=self._sequence
                ).to_ros_dict()
            )
        )
        self._sequence += 1

    _cleaning = False

    def cleanup(self):
        with self._io:
            if not self._dirty or self._cleaning:
                return
            self._cleaning = True
            errors = []
            ops = [self._publish_zero] * LIMITS["zero_confirm_frames"]
            if self.estop_active:
                ops.append(
                    lambda: self._call(
                        SetMcActionRequest(self.source, McAction.DAMPING_DEFAULT)
                    )
                )
            ops.append(lambda: self.set_gimbal_power(False))
            if self.source_registered and self.spec.supports_neck_light:
                ops.append(lambda: self._call(SetNeckLightRequest(False, 0)))
            if self.estop_active:
                ops.append(
                    lambda: self._call(
                        LedStripCommandRequest(LedStripMode.LED_DISPLAY_FAULT)
                    )
                )
            ops.append(self.release_input_source)
            try:
                for op in ops:
                    try:
                        op()
                    except Exception as err:  # noqa: BLE001 - always attempt the remaining shutdown steps
                        errors.append(err)
            finally:
                self._cleaning = False
            self._dirty = bool(errors)
            if errors:
                self.estop_active = True
                raise RuntimeError("cleanup incomplete") from errors[0]

    def emergency_stop(self, reason="touch_estop"):
        with self._io:
            if not self.estop_active:
                self._dirty = True
            self.estop_active = True
            self.cleanup()
        return {
            "estop": True,
            "reason": reason,
            "simulated": self.is_dry_run,
            "transport_mode": self.transport.mode,
            "hardware_estop_confirmed": False,
            "ext12v_enabled": self.ext12v_enabled,
        }

    def reset_estop(self, operator_token):
        with self._io:
            if (
                not self._token
                or not isinstance(operator_token, str)
                or not hmac.compare_digest(
                    operator_token.encode(), self._token.encode()
                )
            ):
                raise PermissionError("operator authorization required")
            if self._dirty or self._busy.locked():
                raise RuntimeError("not safe to reset")
            self.estop_active = False
            return True

    def handle_touch_event(self, msg: TouchStateMsg):
        if msg.sensor_id not in [
            s["sensor_id"] for s in CONFIG["robots"][self.robot_model]["touch_sensors"]
        ]:
            return {"action": "unknown_sensor"}
        if msg.event_type == TouchEventType.TOUCH_EVENT_SINGLE_CLICK:
            return self.emergency_stop()
        if msg.event_type == TouchEventType.TOUCH_EVENT_DOUBLE_CLICK:
            if self.estop_active or not self.last_trajectory or self._busy.locked():
                return {"action": "retake_blocked", "completed": False}
            r = self.execute_trajectory(self.last_trajectory)
            return {"action": "retake_completed", "completed": r.completed}
        return {"action": "noop"}

    def check_safety(self, tilt_deg=0.0, current_a=0.0, battery_pct=100.0):
        s = CONFIG["safety"]
        if not (
            abs(tilt_deg) < s["tilt_estop_deg"]
            and abs(current_a) < s["xt30_overcurrent_a"]
            and battery_pct > s["low_battery_pct"]
        ):
            return self.emergency_stop("telemetry")

    def accept_asr(self, msg: AsrResultMsg):
        return (
            msg.is_final is True
            and CONFIG["safety"]["asr_min_confidence"] <= msg.confidence <= 1
        )

    def _switch(self, req, zeros):
        if zeros < LIMITS["zero_confirm_frames"]:
            raise RuntimeError("zero confirmation missing")
        txn = ActionTransaction(self.lease.generation, req.action)
        for attempt in range(3):
            delay = self._last_action + MIN_ACTION_INTERVAL_MS / 1000 - self.clock()
            if delay > 0 and not self.is_dry_run:
                self.sleep(delay)
            self._last_action = self.clock()
            if self._call(replace(req, source=self.source), True) is not None:
                break
            txn.state = "BACKOFF"
            if self.is_dry_run:
                self.sleep(MIN_ACTION_INTERVAL_MS / 1000)
        else:
            raise RuntimeError("action backoff exhausted")
        for _ in range(10):
            if txn.observe(self.lease, self._call(GetMcActionRequest())):
                return txn
            if not self.is_dry_run:
                self.sleep(0.02)
        raise RuntimeError("RUNNING not confirmed")

    def execute_trajectory(self, compiled: CompiledTrajectory, abort_at_frame=None):
        if not self._busy.acquire(False):
            raise RuntimeError("busy")
        try:
            return self._run(compiled, abort_at_frame)
        finally:
            self._busy.release()

    def _run(self, c, abort):
        if self.estop_active:
            raise RuntimeError("estop latched")
        m = c.metrics
        hz = m.control_hz
        lo, hi = CONFIG["hardware_publish_hz_range"]
        if not self.is_dry_run and not lo <= hz <= hi:
            raise ValueError("hardware rate")
        if (
            not len(c.velocity_msgs)
            == len(c.imu_samples)
            == len(c.points)
            == m.sample_count
            or not c.points
        ):
            raise ValueError("unequal stream lengths")
        if (
            m.collision_violation_count
            or m.clearance_margin_violations
            or m.deadzone_violation_count
            or self.robot_model != c.plan.robot_model
        ):
            raise ValueError("unsafe plan or model mismatch")
        actions = dict(c.action_events)
        lights = dict(c.neck_light_events)
        leds = dict(c.led_events)
        expected = None
        zeros = 0
        last_switch = -math.inf
        for k, (v, imu, p) in enumerate(
            zip(c.velocity_msgs, c.imu_samples, c.points, strict=True)
        ):
            t = k / hz
            if (
                t != v.timestamp_s
                or t != imu.timestamp_s
                or p.t != t
                or v.deadzone_violations()
                or p.clearance_m < CONFIG["corridor_margin_m"]
            ):
                raise ValueError("unsafe sample")
            if t in actions:
                code = actions[t].action
                if self.robot_model == RobotModel.Q1:
                    allowed = [Q1["default_walk_action"], Q1["optional_walk_action"]]
                else:
                    allowed = {
                        None: [300],
                        300: [20],
                        20: [102],
                        102: [10],
                        10: [300],
                    }.get(expected, [])
                if (
                    code not in allowed
                    or (k - last_switch) * 1000 / hz < MIN_ACTION_INTERVAL_MS
                    or k
                    and zeros < LIMITS["zero_confirm_frames"]
                ):
                    raise ValueError("invalid action sequence")
                expected = code
                last_switch = k
            moving = any((v.forward_velocity, v.lateral_velocity, v.angular_velocity))
            if (
                expected != p.action
                or moving
                and (expected in (10, 20) or t in actions)
            ):
                raise ValueError("premature motion")
            if (
                math.hypot(v.forward_velocity, v.lateral_velocity)
                > LIMITS["studio_max_linear_mps"] + 1e-9
                or abs(v.angular_velocity) > LIMITS["studio_max_angular_radps"]
                or v.pitch_velocity
                or not -1 <= v.level <= 1
            ):
                raise ValueError("velocity limit")
            self.codec.validate(v.to_ros_dict())
            zeros = 0 if moving else zeros + 1
        self.last_trajectory = c
        count = warnings = 0
        start_calls = self._calls
        prev = None
        gaps = []
        zeros = LIMITS["zero_confirm_frames"]
        txn = None
        try:
            self.register_input_source()
            prev = self.clock()
            if c.plan.gimbal_enabled:
                self.set_gimbal_power(True)
            self._call(PlayTtsRequestMsg(c.plan.countdown_tts, trace_id=c.plan.plan_id))
            for i, (v, imu) in enumerate(
                zip(c.velocity_msgs, c.imu_samples, strict=True)
            ):
                if abort == i:
                    self.emergency_stop("abort_frame")
                if self.estop_active:
                    break
                t = v.timestamp_s
                if t in actions:
                    txn = self._switch(actions[t], zeros)
                if t in leds:
                    self._call(leds[t])
                if t in lights and self.spec.supports_neck_light:
                    self._call(lights[t])
                if not self.is_dry_run:
                    if i % hz == 0:
                        self.lease.confirm(
                            txn.generation, self._call(GetCurrentInputSourceRequest())
                        )
                    self.sleep(max(0.0, prev + 1 / hz - self.clock()))
                if not self.lease.active or txn.state != "RUNNING":
                    raise RuntimeError("no active transaction")
                now = self.clock()
                if not 0 <= now - prev < MAX_WATCHDOG_MS / 1000:
                    raise RuntimeError("watchdog timeout")
                with self._io:
                    if self.estop_active:
                        break
                    wire = replace(
                        v,
                        source=self.source,
                        sequence=self._sequence,
                        timestamp_s=t if self.is_dry_run else now,
                    )
                    self.transport.publish(wire.to_ros_dict())
                    self._sequence += 1
                now = self.clock()
                gap = (now - prev) * 1000
                if not 0 <= gap < MAX_WATCHDOG_MS:
                    raise RuntimeError("watchdog timeout")
                if i:
                    gaps.append(gap)
                prev = now
                count += 1
                warnings += imu.raw_vibration_rms >= IMU_WARN_ANGULAR_RMS
                zeros = (
                    0
                    if any((v.forward_velocity, v.lateral_velocity, v.angular_velocity))
                    else zeros + 1
                )
        except Exception:
            self.estop_active = True
            raise
        finally:
            self.cleanup()
        return ExecutionReport(
            c.plan.plan_id,
            self.robot_model.value,
            self.transport.mode,
            self.is_dry_run,
            not self.estop_active,
            self.estop_active,
            self._calls - start_calls,
            count,
            max(gaps, default=0.0),
            0,
            0,
            warnings,
            self.ext12v_enabled,
        )
