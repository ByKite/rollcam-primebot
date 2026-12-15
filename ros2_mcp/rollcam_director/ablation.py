"""Matched paths, common sampling and deadzone counters. No external motion library."""

from math import ceil, copysign, hypot, sqrt
from statistics import mean

from .shared_config import CONFIG, DZ, half_up
from .trajectory import generate_trajectory, min_jerk_s

SCURVES = {"scurve_ruckig_mild": (0.8, 4.0), "scurve_ruckig_aggr": (2.0, 15.0)}
COMPOSITE = "raised_min_jerk_composite"
PER_AXIS = "raised_min_jerk_per_axis"


def deadzone_lower_bound(j_max, v_dz=DZ["linear_min_mps"]):
    # From rest with zero initial acceleration: v(t) <= j_max*t**2/2.
    return sqrt(2 * v_dz / j_max)


def scurve(length, hz, cap, a, j):
    tj = min(a / j, sqrt(cap / j))
    ta = max(0.0, cap / (j * tj) - tj)
    tv = length / cap - 2 * tj - ta
    if tv < 0:
        tv = 0.0
        tj = min(tj, (length / (2 * j)) ** (1 / 3))
        ta = max(0.0, (sqrt(tj * tj + 4 * length / (j * tj)) - 3 * tj) / 2)
    phases = []
    t = x = v = acc = 0.0
    for dt, jerk in zip((tj, ta, tj, tv, tj, ta, tj), (j, 0.0, -j, 0.0, -j, 0.0, j)):
        phases.append((t, x, v, acc, jerk))
        t += dt
        x += v * dt + acc * dt**2 / 2 + jerk * dt**3 / 6
        v += acc * dt + jerk * dt**2 / 2
        acc += jerk * dt
    # Uniform time dilation to integral ticks cannot increase any derivative limit.
    n = ceil(t * hz)
    out = []
    index = 0
    for k in range(1, n):
        now = t * k / n
        while index < 6 and phases[index + 1][0] <= now:
            index += 1
        start, x, v, acc, jerk = phases[index]
        u = now - start
        out.append(x + v * u + acc * u * u / 2 + jerk * u**3 / 6)
    return out + [length]


def baseline_distances(length, seconds, hz, cap, planner):
    if planner == "naive_min_jerk":
        n = max(half_up(seconds * hz), ceil(1.875 * length * hz / cap))
        return [length * min_jerk_s(k / n) for k in range(1, n + 1)]
    return scurve(length, hz, cap, *SCURVES[planner])


def project_axes(f, l):
    floor = DZ["linear_safe_floor_mps"]

    def project(v):
        return copysign(max(abs(v), floor), v) if v else 0.0

    return project(f), project(l)


def diagonal(commands, per_axis):
    # Rotate translation into a chassis frame offset 30 degrees, preserving speed.
    bad = 0
    error = []
    for m in commands:
        a = (sqrt(3) * m.forward_velocity - m.lateral_velocity) / 2
        b = (m.forward_velocity + sqrt(3) * m.lateral_velocity) / 2

        u, v = project_axes(a, b) if per_axis else (a, b)
        bad += any(0 < abs(i) <= DZ["linear_min_mps"] for i in (u, v))
        error.append(hypot(u - a, v - b))
    return bad, max(error)


def run_ablation(plans):
    rates = {}
    hz = CONFIG["control_hz_default"]
    for name in ("naive_min_jerk", *SCURVES, COMPOSITE, PER_AXIS):
        rows = []
        for plan in plans:
            t = generate_trajectory(plan, control_hz=hz, planner=name)
            m = t.metrics
            bad, error = diagonal(t.velocity_msgs, name == PER_AXIS)
            rows.append(
                {
                    "id": plan.plan_id,
                    "frames": m.sample_count,
                    "axis_violations": m.deadzone_violation_count,
                    "composite_violations": sum(
                        0
                        < hypot(v.forward_velocity, v.lateral_velocity)
                        <= DZ["linear_min_mps"]
                        or 0 < abs(v.angular_velocity) <= DZ["angular_min_radps"]
                        for v in t.velocity_msgs
                    ),
                    "diagonal_axis_violations": bad,
                    "diagonal_peak_delta_mps": error,
                    "world_jerk": m.world_vector_jerk,
                    "duration_s": m.duration_s,
                }
            )
        rates[name] = {
            "scenarios": rows,
            "axis_violation_pct": 100
            * mean(r["axis_violations"] / r["frames"] for r in rows),
            "composite_violation_pct": 100
            * mean(r["composite_violations"] / r["frames"] for r in rows),
            "diagonal_axis_violations": sum(
                r["diagonal_axis_violations"] for r in rows
            ),
            "mean_full_jerk": mean(r["world_jerk"]["full_rms"] for r in rows),
            "mean_cruise_jerk": mean(r["world_jerk"]["cruise_rms"] for r in rows),
        }
    return {
        "control_hz": hz,
        "groups": [["naive_min_jerk"], list(SCURVES), [COMPOSITE], [PER_AXIS]],
        "planners": rates,
        "bounds": {
            k: {"a_max": a, "j_max": j, "T_dz_min_s": deadzone_lower_bound(j)}
            for k, (a, j) in SCURVES.items()
        },
    }
