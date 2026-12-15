"""Paired planar tracking experiment, not a hardware acceptance test."""

from collections import deque
from math import ceil, copysign, cos, degrees, exp, hypot, sin, sqrt
from random import Random

from .shared_config import CONFIG, DZ, LIMITS, T1, half_up
from .trajectory import StudioEnvironment

MC = CONFIG["monte_carlo"]
LOAD = sum(CONFIG["isolation_2dof"][k] for k in ("m1_kg", "m2_kg"))
V = LIMITS["studio_max_linear_mps"]
W = LIMITS["studio_max_angular_radps"]


def clamp(v, cap):
    return max(-cap, min(cap, v))


def safe_axis(v, floor):
    return 0.0 if abs(v) < floor / 2 else copysign(max(abs(v), floor), v)


def saturate(f, l, w):
    scale = max(1.0, hypot(f, l) / V)
    return f / scale, l / scale, clamp(w, W)


class Plant:
    def __init__(self, initial, rng, hz):
        self.x, self.y, self.yaw = initial.x, initial.y, initial.yaw
        self.f = self.l = self.w = 0.0
        self.dt = 1 / hz
        self.grip = 1 - rng.uniform(*MC["slip"])
        self.offset = LOAD * rng.uniform(-0.08, 0.08)
        self.queue = deque(
            [(0.0, 0.0, 0.0)] * half_up(hz * rng.uniform(*MC["delay_ms"]) / 1000)
        )
        self.alpha = 1 - exp(-1000 * self.dt / rng.uniform(*MC["lag_ms"]))

    def step(self, command):
        self.queue.append(command)
        f, l, w = saturate(*self.queue.popleft())
        self.f += self.alpha * (f * self.grip - self.f)
        self.l += self.alpha * (l * self.grip + self.offset * f - self.l)
        self.w += self.alpha * (
            w * (0.5 + 0.5 * self.grip) + self.offset * (f - l) - self.w
        )
        a = self.yaw + self.w * self.dt / 2
        c, s = cos(a), sin(a)
        self.x += (c * self.f - s * self.l) * self.dt
        self.y += (s * self.f + c * self.l) * self.dt
        self.yaw += self.w * self.dt


def potential(env, x, y, z):
    # Outward gradient of the nearest signed distance inside the safety band.
    def distance(x, y):
        return env.signed_clearance(x, y, z, T1["chassis_radius_m"])[0]

    d = distance(x, y)
    strength = 3 * max(0.0, env.safety_margin_m + 0.035 - d)
    if not strength:
        return 0.0, 0.0
    return strength * (distance(x + 0.001, y) - d) * 1000, strength * (
        distance(x, y + 0.001) - d
    ) * 1000


class Controller:
    def __init__(self):
        self.ix = self.iy = self.ia = 0.0

    def command(self, p, ref, obs, dt, env):
        x, y, a = obs
        ex = ref.x - x
        ey = ref.y - y
        ea = ref.yaw - a
        self.ix = clamp(self.ix + ex * dt, 0.04)
        self.iy = clamp(self.iy + ey * dt, 0.04)
        self.ia = clamp(self.ia + ea * dt, 0.04)
        px, py = potential(env, x, y, p.z)
        dx = 6 * ex + 1.2 * self.ix + px
        dy = 6 * ey + 1.2 * self.iy + py
        c, s = cos(a), sin(a)
        u = cos(ref.yaw - a)
        v = sin(ref.yaw - a)
        f = u * p.forward_velocity - v * p.lateral_velocity + c * dx + s * dy
        l = v * p.forward_velocity + u * p.lateral_velocity - s * dx + c * dy
        w = p.angular_velocity + 6 * ea + 1.2 * self.ia
        floor = DZ["linear_safe_floor_mps"]
        f, l, w = saturate(f, l, w)
        f = safe_axis(f, floor)
        l = safe_axis(l, floor)
        if hypot(f, l) > V:
            if abs(f) > abs(l):
                f = clamp(f, sqrt(V * V - l * l))
            else:
                l = clamp(l, sqrt(V * V - f * f))
        return f, l, safe_axis(w, DZ["angular_safe_floor_radps"])


def trial(t, seed, closed):
    rng = Random(seed)
    pts = t.points
    env = StudioEnvironment(t.plan.scene)
    plant = Plant(pts[0], rng, t.metrics.control_hz)
    pi = Controller()
    err = ang = bad = 0
    hit = False
    minimum = float("inf")
    for i, p in enumerate(pts):
        if closed:
            obs = (
                plant.x + rng.gauss(0, MC["odometry_sigma_m"]),
                plant.y + rng.gauss(0, MC["odometry_sigma_m"]),
                plant.yaw + rng.gauss(0, MC["odometry_sigma_rad"]),
            )
            cmd = (
                pi.command(p, pts[max(0, i - 1)], obs, plant.dt, env)
                if p.action not in (10, 20)
                else (0.0, 0.0, 0.0)
            )
        else:
            cmd = (p.forward_velocity, p.lateral_velocity, p.angular_velocity)
        bad += (
            any(0 < abs(v) <= DZ["linear_min_mps"] for v in cmd[:2])
            or 0 < abs(cmd[2]) <= DZ["angular_min_radps"]
        )
        plant.step(cmd)
        err += (plant.x - p.x) ** 2 + (plant.y - p.y) ** 2
        ang += (plant.yaw - p.yaw) ** 2
        d = env.signed_clearance(plant.x, plant.y, p.z, T1["chassis_radius_m"])[0]
        hit |= d < 0
        minimum = min(d, minimum)
    return sqrt(err / len(pts)), degrees(sqrt(ang / len(pts))), hit, bad, minimum


def stats(rows):
    def dist(col):
        vals = sorted(r[col] for r in rows)
        return {
            "p50": vals[ceil(0.5 * len(vals)) - 1],
            "p95": vals[ceil(0.95 * len(vals)) - 1],
            "worst": vals[-1],
        }

    hits = sum(r[2] for r in rows)
    return {
        "trials": len(rows),
        "rmse_m": dist(0),
        "heading_rmse_deg": dist(1),
        "collisions": hits,
        "collision_rate": hits / len(rows),
        "deadzone_violations": sum(r[3] for r in rows),
        "min_clearance_m": min(r[4] for r in rows),
    }


def run_monte_carlo(trajectories, n=MC["trials_per_scenario"], seed=MC["seed"]):
    groups = {}
    opened = []
    closed = []
    for i, t in enumerate(trajectories):
        seeds = range(seed + i * n, seed + (i + 1) * n)
        a = [trial(t, k, False) for k in seeds]
        b = [trial(t, k, True) for k in seeds]
        groups[t.plan.plan_id] = {"open_loop": stats(a), "closed_loop": stats(b)}
        opened.extend(a)
        closed.extend(b)
    return {
        "evidence_tag": "OFFLINE_PAIRED_SIMULATION",
        "seed": seed,
        "pairs": len(opened),
        "load_kg": LOAD,
        "scenarios": groups,
        "open_loop": stats(opened),
        "closed_loop": stats(closed),
    }
