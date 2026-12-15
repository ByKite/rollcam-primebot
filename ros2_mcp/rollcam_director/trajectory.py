"""Minimum-Jerk trajectory solver with per-axis 0.2 m/s deadzone avoidance,
studio 0.28 m safety-corridor validation, SetNeckLight inverse-square exposure,
LedStripCommand Tally state machine, and simulated IMU vibration monitoring.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import asdict, dataclass, field
from typing import Any

from .aimdk_contract import (
    DEFAULT_CONTROL_HZ,
    DEFAULT_SOURCE_NAME,
    IMU_WARN_ANGULAR_RMS,
    MIN_ACTION_INTERVAL_MS,
    ROBOT_SPECS,
    SAFE_MIN_ANGULAR,
    SAFE_MIN_LINEAR,
    SAFETY_CORRIDOR_CLEARANCE_M,
    STUDIO_MAX_ANGULAR,
    STUDIO_MAX_LINEAR,
    ImuTorsoStateMsg,
    LedStripCommandRequest,
    LedStripMode,
    McAction,
    McLocomotionVelocityMsg,
    RobotModel,
    SetMcActionRequest,
    SetNeckLightRequest,
    height_m_to_wbc_level,
)
from .dsl import STUDIO_TARGETS, ShotPlan
from .dsl import ShotPrimitiveType as Kind
from .isolation_model import angular_rms_ratio
from .shared_config import CONFIG, LIMITS, Q1, SCENES, T1, half_up, headroom

RAIL = CONFIG["planner"]


def min_jerk_s(tau: float) -> float:
    """5th-order Minimum-Jerk normalized position s(tau) in [0, 1]."""
    t = max(0.0, min(1.0, tau))
    return 10.0 * (t**3) - 15.0 * (t**4) + 6.0 * (t**5)


def min_jerk_ds(tau: float) -> float:
    """1st derivative ds/dtau = 30 tau^2 (1 - tau)^2."""
    t = max(0.0, min(1.0, tau))
    return 30.0 * (t**2) * ((1.0 - t) ** 2)


def min_jerk_bell(tau: float) -> float:
    """Smooth 5th-order bell b(tau) = 16 tau^2 (1 - tau)^2 with integral = 8/15."""
    t = max(0.0, min(1.0, tau))
    return 16.0 * (t**2) * ((1.0 - t) ** 2)


def raised_min_jerk_speed(tau: float, v_floor: float, v_peak: float) -> float:
    """Deadzone-safe smooth speed envelope >= v_floor with exact analytical integral."""
    return v_floor + (v_peak - v_floor) * min_jerk_bell(tau)


def raised_min_jerk_distance(
    tau: float, v_floor: float, v_peak: float, t_active: float
) -> float:
    """Exact closed-form antiderivative of raised_min_jerk_speed over [0, tau * t_active]."""
    t = max(0.0, min(1.0, tau))
    bell_int = (16.0 / 3.0) * (t**3) - 8.0 * (t**4) + (16.0 / 5.0) * (t**5)
    return t_active * (v_floor * t + (v_peak - v_floor) * bell_int)


@dataclass(frozen=True)
class ObstacleBox:
    name: str
    min_x: float
    max_x: float
    min_y: float
    max_y: float
    min_z: float
    max_z: float


@dataclass(frozen=True)
class ObstacleCylinder:
    name: str
    cx: float
    cy: float
    radius: float


@dataclass
class StudioEnvironment:
    scene: str = SCENES["default"]
    room_half_x: float = SCENES["room"]["x"][1]
    room_half_y: float = SCENES["room"]["y"][1]
    safety_margin_m: float = SAFETY_CORRIDOR_CLEARANCE_M
    boxes: tuple[ObstacleBox, ...] = ()
    cylinders: tuple[ObstacleCylinder, ...] = ()

    def __post_init__(self):
        headroom(self.scene)
        if not self.boxes:
            self.boxes = tuple(
                ObstacleBox(name, *b["x"], *b["y"], *b["z"])
                for name, b in SCENES[self.scene].items()
            )

    def signed_clearance(
        self, x: float, y: float, height_m: float, robot_radius: float
    ) -> tuple[float, str]:
        """Compute minimum signed clearance (m) to studio walls and obstacles."""
        min_clear = min(
            self.room_half_x - abs(x) - robot_radius,
            self.room_half_y - abs(y) - robot_radius,
        )
        nearest = "studio_wall"

        for box in self.boxes:
            if (
                height_m <= T1["quad_envelope_top_m"]
                and T1["quad_envelope_top_m"] + CONFIG["vertical_clearance_margin_m"]
                <= box.min_z
            ):
                continue
            dx = max(box.min_x - x, 0.0, x - box.max_x)
            dy = max(box.min_y - y, 0.0, y - box.max_y)
            if dx == 0.0 and dy == 0.0:
                penetration = (
                    -min(x - box.min_x, box.max_x - x, y - box.min_y, box.max_y - y)
                    - robot_radius
                )
                dist = penetration
            else:
                dist = math.hypot(dx, dy) - robot_radius
            if dist < min_clear:
                min_clear = dist
                nearest = box.name

        for cyl in self.cylinders:
            dist = math.hypot(x - cyl.cx, y - cyl.cy) - (cyl.radius + robot_radius)
            if dist < min_clear:
                min_clear = dist
                nearest = cyl.name

        return min_clear, nearest


@dataclass
class TrajectoryPoint:
    t: float
    x: float
    y: float
    z: float
    yaw: float
    target_x: float
    target_y: float
    target_z: float
    forward_velocity: float
    lateral_velocity: float
    angular_velocity: float
    level: float
    action: McAction
    phase: str
    neck_light_brightness: int
    neck_light_enable: bool
    tally_state: str  # standby | countdown | recording | fault
    clearance_m: float
    focal_mm: int
    imu_raw_rms: float
    gimbal_residual_rms: float
    imu_warning: bool

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["action"] = int(self.action)
        return d


@dataclass
class TrajectoryMetrics:
    duration_s: float
    sample_count: int
    control_hz: float
    max_watchdog_gap_ms: float
    deadzone_violation_count: int
    deadzone_violation_rate: float
    collision_violation_count: int
    clearance_margin_violations: int
    min_clearance_m: float
    max_frame_step_m: float
    tracking_rmse_m: float
    cmd_integration_rmse_m: float
    peak_linear_vel_mps: float
    peak_angular_vel_rps: float
    cruise_linear_jerk_rms: float
    cruise_peak_linear_jerk: float
    full_frame_linear_jerk_rms: float
    full_frame_peak_linear_jerk: float
    # Legacy alias kept in sync with cruise_linear_jerk_rms for downstream readers
    linear_jerk_rms: float
    peak_linear_jerk: float
    vertical_jerk_rms: float
    raw_imu_rms_mean: float
    gimbal_residual_rms_mean: float
    gimbal_isolation_db: float
    imu_warning_count: int
    action_switch_count: int
    min_action_switch_gap_ms: float
    degraded_mode: bool
    headroom_status: str
    headroom_detail: dict
    world_vector_jerk: dict
    body_signed_jerk: dict
    scalar_speed_jerk: dict
    reversal_hold_frames: int
    evidence_tag: str
    degradation_notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class CompiledTrajectory:
    plan: ShotPlan
    points: list[TrajectoryPoint]
    velocity_msgs: list[McLocomotionVelocityMsg]
    action_events: list[tuple[float, SetMcActionRequest]]
    neck_light_events: list[tuple[float, SetNeckLightRequest]]
    led_events: list[tuple[float, LedStripCommandRequest]]
    imu_samples: list[ImuTorsoStateMsg]
    metrics: TrajectoryMetrics

    def to_compact_dict(self, downsample_hz: float = 10.0) -> dict[str, Any]:
        ratio = max(1.0, self.metrics.control_hz / downsample_hz)
        step = half_up(ratio)
        preview = [
            self.points[half_up(k * ratio)]
            for k in range(math.ceil(len(self.points) / ratio))
            if half_up(k * ratio) < len(self.points)
        ]
        return {
            "plan": self.plan.to_dict(),
            "metrics": self.metrics.to_dict(),
            "action_events": [
                {"t": t, **req.to_ros_dict()} for t, req in self.action_events
            ],
            "led_events": [{"t": t, **req.to_ros_dict()} for t, req in self.led_events],
            "neck_light_events": [
                {"t": t, **req.to_ros_dict()} for t, req in self.neck_light_events[:24]
            ],
            "points": [p.to_dict() for p in preview],
            "sample_velocity_msgs": [
                m.to_ros_dict() for m in self.velocity_msgs[:: max(1, step * 2)][:16]
            ],
        }


def compute_neck_light_brightness(distance_m: float, enabled: bool) -> int:
    """Inverse-square distance-coupled exposure control for SetNeckLight [0..100]."""
    if not enabled:
        return 0
    raw = 48.0 * ((max(0.55, distance_m) / 1.0) ** 2)
    return int(max(18, min(92, half_up(raw))))


def jerk_stats(vectors, hz):
    """Second velocity differences; cruise excludes stencils spanning a stopped frame."""
    full = []
    cruise = []
    for a, b, c in zip(vectors, vectors[1:], vectors[2:]):
        jerk = math.sqrt(sum((x - 2 * y + z) ** 2 for x, y, z in zip(a, b, c))) * hz**2
        full.append(jerk)
        if all(any(v) for v in (a, b, c)):
            cruise.append(jerk)
    return {
        "cruise_rms": rms(cruise),
        "full_rms": rms(full),
        "peak": max(full, default=0.0),
        "cruise_peak": max(cruise, default=0.0),
    }


def rms(seq):
    return math.sqrt(sum(x * x for x in seq) / max(1, len(seq)))


def world_command(p, dt):
    # Exact SE(2) exponential for a constant twist over the preceding interval.
    a = p.angular_velocity * dt / 2
    phi = p.yaw - a
    gain = math.sin(a) / a if a else 1.0
    c, s = math.cos(phi) * gain, math.sin(phi) * gain
    return (
        c * p.forward_velocity - s * p.lateral_velocity,
        s * p.forward_velocity + c * p.lateral_velocity,
    )


def _metrics(points, events, velocities, hz, env, notes, reversal):
    n = len(points)
    x, y = points[0].x, points[0].y
    tracked_x, tracked_y = x, y
    vf = vl = 0.0
    tracking = []
    # Independent nominal first-order drive for the single-run tracking metric.
    alpha = 1 - math.exp(-1 / (hz * sum(CONFIG["monte_carlo"]["lag_ms"]) / 2000))
    world = []
    errors = []
    steps = []
    vz = []
    prev = points[0]
    for p in points:
        vx, vy = world_command(p, 1 / hz)
        vf += alpha * (vx - vf)
        vl += alpha * (vy - vl)
        tracked_x += vf / hz
        tracked_y += vl / hz
        tracking.append(math.hypot(p.x - tracked_x, p.y - tracked_y))
        world.append((vx, vy))
        x += vx / hz
        y += vy / hz
        errors.append(math.hypot(p.x - x, p.y - y))
        steps.append(math.hypot(p.x - prev.x, p.y - prev.y))
        vz.append(((p.z - prev.z) * hz,))
        prev = p
    body = {
        axis: jerk_stats([(getattr(p, axis + "_velocity"),) for p in points], hz)
        for axis in ("forward", "lateral", "angular")
    }
    speed = [(math.hypot(p.forward_velocity, p.lateral_velocity),) for p in points]
    scalar = jerk_stats(speed, hz)
    j = jerk_stats(world, hz)
    raw = rms([p.imu_raw_rms for p in points])
    res = rms([p.gimbal_residual_rms for p in points])
    gaps = [
        (half_up(b[0] * hz) - half_up(a[0] * hz)) * 1000 / hz
        for a, b in itertools.pairwise(events)
    ]
    dz = sum(bool(v.deadzone_violations()) for v in velocities)
    status, detail = headroom(env.scene)
    return TrajectoryMetrics(
        duration_s=points[-1].t,
        sample_count=n,
        control_hz=hz,
        max_watchdog_gap_ms=1000 / hz,
        deadzone_violation_count=dz,
        deadzone_violation_rate=dz / n,
        collision_violation_count=sum(p.clearance_m < 0 for p in points),
        clearance_margin_violations=sum(
            p.clearance_m < env.safety_margin_m for p in points
        ),
        min_clearance_m=min(p.clearance_m for p in points),
        max_frame_step_m=max(steps),
        tracking_rmse_m=rms(tracking),
        cmd_integration_rmse_m=rms(errors),
        peak_linear_vel_mps=max(speed)[0],
        peak_angular_vel_rps=max(abs(p.angular_velocity) for p in points),
        cruise_linear_jerk_rms=j["cruise_rms"],
        cruise_peak_linear_jerk=j["cruise_peak"],
        full_frame_linear_jerk_rms=j["full_rms"],
        full_frame_peak_linear_jerk=j["peak"],
        linear_jerk_rms=j["cruise_rms"],
        peak_linear_jerk=j["cruise_peak"],
        vertical_jerk_rms=jerk_stats(vz, hz)["full_rms"],
        raw_imu_rms_mean=raw,
        gimbal_residual_rms_mean=res,
        gimbal_isolation_db=20 * math.log10(raw / res),
        imu_warning_count=sum(p.imu_warning for p in points),
        action_switch_count=len(events),
        min_action_switch_gap_ms=min(gaps, default=0.0),
        degraded_mode=bool(notes),
        degradation_notes=notes,
        headroom_status=status,
        headroom_detail=detail,
        world_vector_jerk=j,
        body_signed_jerk=body,
        scalar_speed_jerk=scalar,
        reversal_hold_frames=reversal,
        evidence_tag=CONFIG["isolation_2dof"]["evidence_tag"],
    )


def _distances(length, seconds, hz, floor, cap, planner):
    if planner not in ("raised_min_jerk_composite", "raised_min_jerk_per_axis"):
        from .ablation import baseline_distances

        return baseline_distances(length, seconds, hz, cap, planner)
    # Pick integer duration before solving the integral, including speed caps.
    low = math.ceil(length * hz / (floor + (cap - floor) * 8 / 15))
    high = math.floor(length * hz / floor)
    if low > high:
        raise ValueError("segment too short for control rate")
    n = max(low, min(high, half_up(min(seconds * 0.86, length / (floor * 1.25)) * hz)))
    peak = floor + (length * hz / n - floor) * 15 / 8
    return [
        raised_min_jerk_distance(i / n, floor, peak, n / hz) for i in range(1, n)
    ] + [length]


def generate_trajectory(
    plan: ShotPlan,
    env: StudioEnvironment | None = None,
    control_hz=DEFAULT_CONTROL_HZ,
    *,
    planner="raised_min_jerk_composite",
    source=DEFAULT_SOURCE_NAME,
):
    hz = control_hz
    if hz not in CONFIG["offline_regression_hz"] and not (
        isinstance(hz, int)
        and CONFIG["hardware_publish_hz_range"][0]
        <= hz
        <= CONFIG["hardware_publish_hz_range"][1]
    ):
        raise ValueError("unsupported control_hz")
    env = env or StudioEnvironment(plan.scene)
    if env.scene != plan.scene:
        raise ValueError("scene mismatch")
    spec = ROBOT_SPECS[plan.robot_model]
    q = plan.robot_model == RobotModel.Q1
    radius = spec.footprint_radius_m
    rail = RAIL["orbit_radius_m"]
    first = plan.primitives[0]
    notes = []
    if q and any(
        p.use_quadruped
        or p.start_height_m != Q1["fixed_height_m"]
        or p.end_height_m != Q1["fixed_height_m"]
        for p in plan.primitives
    ):
        notes.append("Q1 定高，取消四足、入桌及升降")

    def upright(h):
        return (
            Q1["fixed_height_m"]
            if q
            else max(T1["biped_min_height_m"], min(h, T1["biped_max_height_m"]))
        )

    x = 0.0
    y = rail if first.kind == Kind.ORBIT_CRANE else first.start_distance_m
    if first.kind == Kind.FOLLOW_CUT:
        x, y = RAIL["follow_start"]
    yaw = -math.pi / 2
    z = upright(first.start_height_m)
    points = []
    velocities = []
    imus = []
    events = []
    lights = []
    leds = []
    reversal = 0
    action = McAction(Q1["default_walk_action"] if q else 300)
    last_light = None

    def frame(phase, f=0.0, l=0.0, w=0.0):
        nonlocal last_light
        if planner == "raised_min_jerk_per_axis" and (f or l):
            from .ablation import project_axes

            f, l = project_axes(f, l)
        k = len(points)
        t = k / hz
        level = height_m_to_wbc_level(z) if action == 300 else 0.0
        tx, ty, tz = STUDIO_TARGETS[p.target]
        bright = compute_neck_light_brightness(
            math.hypot(tx - x, ty - y), spec.supports_neck_light and p.neck_light_enable
        )
        if spec.supports_neck_light and (
            last_light is None
            or abs(bright - last_light) >= CONFIG["neck_light_delta_threshold"]
            or bool(bright) != bool(last_light)
        ):
            lights.append((t, SetNeckLightRequest(bool(bright), bright)))
            last_light = bright
        clear = env.signed_clearance(x, y, z, radius)[0]
        mode = "quad" if action == 102 else "wheel"
        raw = (
            0.025 + (0.44 if action == 102 else 0.25) * math.hypot(f, l) + 0.09 * abs(w)
        )
        residual = raw * angular_rms_ratio(mode) if plan.gimbal_enabled else raw
        warning = raw >= IMU_WARN_ANGULAR_RMS
        points.append(
            TrajectoryPoint(
                t,
                x,
                y,
                z,
                yaw,
                tx,
                ty,
                tz,
                f,
                l,
                w,
                level,
                action,
                phase,
                bright,
                bool(bright),
                "countdown" if phase == "countdown" else "recording",
                clear,
                p.focal_mm,
                raw,
                residual,
                warning,
            )
        )
        velocities.append(
            McLocomotionVelocityMsg(t, source, f, l, w, level, sequence=k)
        )
        imus.append(
            ImuTorsoStateMsg(
                t,
                wz=w,
                wx=raw,
                gimbal_enabled=plan.gimbal_enabled,
                raw_vibration_rms=raw,
                gimbal_residual_rms=residual,
                jitter_warning=warning,
                robot_model=plan.robot_model,
            )
        )

    def hold(n, phase):
        for _ in range(n):
            frame(phase)

    def switch(code):
        nonlocal action
        if events:
            zeros = LIMITS["zero_confirm_frames"]
            due = half_up(events[-1][0] * hz) + math.ceil(
                MIN_ACTION_INTERVAL_MS * hz / 1000
            )
            hold(due - len(points) - zeros, "cooldown")
            hold(zeros, "zero_confirm")
        action = McAction(code)
        events.append((len(points) / hz, SetMcActionRequest(source, action)))
        frame("running_confirm")

    def lift(end, duration, phase):
        nonlocal z
        if z == end:
            return
        if (
            end > T1["quad_envelope_top_m"]
            and abs(x) < 0.01
            and 0 <= y < SCENES["exit_y_m"]
        ):
            raise ValueError("must exit before lift")
        start = z
        n = half_up(duration * hz)
        for i in range(1, n + 1):
            z = start + (end - start) * min_jerk_s(i / n)
            frame(phase)

    def move(length, seconds, phase, end_z, axis="forward", sign=1):
        nonlocal x, y, z, yaw
        orbit = axis == "orbit"
        floor = (
            max(SAFE_MIN_LINEAR, rail * SAFE_MIN_ANGULAR) if orbit else SAFE_MIN_LINEAR
        )
        cap = (
            min(STUDIO_MAX_LINEAR, rail * STUDIO_MAX_ANGULAR)
            if orbit
            else STUDIO_MAX_LINEAR
        )
        ds = _distances(length, seconds, hz, floor, cap, planner)
        x0, y0, z0, a0 = x, y, z, yaw
        prev = 0.0
        for i, d in enumerate(ds, 1):
            v = sign * (d - prev) * hz
            prev = d
            z = z0 + (end_z - z0) * min_jerk_s(i / len(ds))
            if orbit:
                yaw = a0 + sign * d / rail
                x = -rail * math.cos(yaw)
                y = -rail * math.sin(yaw)
                frame(phase, l=-v, w=v / rail)
            else:
                a = yaw + (math.pi / 2 if axis == "lateral" else 0.0)
                x = x0 + sign * d * (0.0 if abs(math.cos(a)) < 1e-14 else math.cos(a))
                y = y0 + sign * d * math.sin(a)
                frame(
                    phase,
                    f=v if axis == "forward" else 0.0,
                    l=v if axis == "lateral" else 0.0,
                )
        hold(half_up(seconds * hz) - len(ds), "settle")

    p = first
    switch(action)
    leds.append(
        (0.0, LedStripCommandRequest(LedStripMode.LED_CUSTOM_BLINK, 255, 140, 0, 300))
    )
    hold(half_up(0.5 * hz) - 1, "countdown")
    leds.append(
        (
            len(points) / hz,
            LedStripCommandRequest(LedStripMode.LED_CUSTOM_BREATH, 255, 0, 0),
        )
    )
    for index, p in enumerate(plan.primitives):
        quad = not q and (
            p.use_quadruped or p.start_height_m <= T1["quad_envelope_top_m"]
        )
        if quad and action != 102:
            switch(20)
            lift(T1["quad_body_height_m"], 0.5, "lower")
            switch(102)
        end = z if quad else upright(p.end_height_m)
        if p.kind == Kind.LOW_ANGLE_REVEAL:
            allowed = quad and headroom(env.scene)[0] == "HEADROOM_PASS"
            goal = SCENES["entry_y_m" if allowed else "exit_y_m"]
            move(y - goal, p.duration_s, "probe" if allowed else "front_reveal", z)
            y = goal
            if allowed and p.end_height_m > T1["quad_envelope_top_m"]:
                reversal = LIMITS["reversal_hold_frames"]
                hold(reversal, "reversal_hold")
                move(SCENES["exit_y_m"] - y, 3.0, "exit", z, sign=-1)
                y = SCENES["exit_y_m"]
        elif p.kind == Kind.ORBIT_CRANE:
            move(
                abs(math.radians(p.arc_deg)) * rail,
                p.duration_s,
                "orbit_crane",
                end,
                "orbit",
                math.copysign(1, p.arc_deg),
            )
        elif p.kind == Kind.FOLLOW_CUT:
            ex, ey = RAIL["follow_end"]
            move(ex - x, p.duration_s * 0.8, "follow_cut", end, "lateral")
            move(y - ey, p.duration_s * 0.2, "cut", end)
        elif p.kind == Kind.DOLLY_OUT:
            steps = CONFIG["dolly_out_search_steps"]
            length = 0.0
            for i in range(1, steps + 1):
                d = (p.end_distance_m - math.hypot(x, y)) * i / steps
                if (
                    env.signed_clearance(
                        x - d * math.cos(yaw),
                        y - d * math.sin(yaw),
                        max(z, end),
                        radius,
                    )[0]
                    < env.safety_margin_m
                ):
                    break
                length = d
            move(length, p.duration_s, "dolly_out", end, sign=-1)
        else:
            goal = rail if index + 1 < len(plan.primitives) else p.end_distance_m
            move(y - goal, p.duration_s, "dolly_in", end)
        if quad and p.end_height_m > T1["quad_envelope_top_m"]:
            switch(10)
            lift(T1["biped_min_height_m"], 0.6, "stand")
            switch(300)
            lift(upright(p.end_height_m), 1.6, "lift")
        hold(half_up(p.hold_freeze_s * hz), "freeze")
    leds.append((points[-1].t, LedStripCommandRequest(LedStripMode.LED_GREEN_FLOW)))
    return CompiledTrajectory(
        plan,
        points,
        velocities,
        events,
        lights,
        leds,
        imus,
        _metrics(points, events, velocities, hz, env, notes, reversal),
    )


def generate_naive_baseline_metrics(plan, control_hz=DEFAULT_CONTROL_HZ):
    m = generate_trajectory(
        plan, control_hz=control_hz, planner="naive_min_jerk"
    ).metrics
    return {
        "naive_deadzone_rate": m.deadzone_violation_rate,
        "naive_cruise_linear_jerk_rms": m.cruise_linear_jerk_rms,
        "naive_full_frame_linear_jerk_rms": m.full_frame_linear_jerk_rms,
        "naive_cruise_peak_linear_jerk": m.cruise_peak_linear_jerk,
    }
