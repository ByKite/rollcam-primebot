"""Repeatable transport, sensor and pre-flight fault injections."""

from rollcam_director import compile_director_prompt, generate_trajectory
from rollcam_director.aimdk_contract import (
    SRV_GET_CURRENT_INPUT_SOURCE,
    SRV_GET_MC_ACTION,
    SRV_SET_MC_ACTION,
    AsrResultMsg,
    TouchEventType,
    TouchStateMsg,
)
from rollcam_director.ros2_bridge import DryRunTransport, RollCamBridge

CASES = [
    "source preemption",
    "stale generation",
    "reversed timestamp",
    "wrong action",
    "wrong source",
    "transition timeout",
    "switch not ready",
    "rate limit retry",
    "publish timeout",
    "stream mismatch",
    "publish failure",
    "tilt",
    "overcurrent",
    "low battery",
    "low confidence ASR",
]


def inject(n):
    class Transport(DryRunTransport):
        retries = 0
        now = 0.0

        def call_service(self, msg):
            out = super().call_service(msg)
            service = msg["service"]
            if n == 1 and service == SRV_GET_CURRENT_INPUT_SOURCE:
                out["input_source"]["name"] = "rc"
            if service == SRV_GET_MC_ACTION:
                info = out["info"]
                if n == 2:
                    out["generation"] = 0
                if n == 3:
                    out["header"]["stamp"] = {"sec": 0, "nanosec": 0}
                if n == 4:
                    info["current_action"]["value"] = 2
                if n == 5:
                    info["source"] = "rc"
                if n == 6:
                    info["status"]["value"] = 200
                if n == 7:
                    info["switch_ready"] = False
            if n == 8 and service == SRV_SET_MC_ACTION and not self.retries:
                self.retries += 1
                out["response"]["header"]["code"] = -10001
            return out

        def publish(self, msg):
            if len(self.published_msgs) == 5 and not self.now:
                if n == 9:
                    self.now = 1.01
                if n == 11:
                    self.now = 1
                    raise OSError("injected publish failure")
            super().publish(msg)

    t = Transport()
    delays = []
    b = RollCamBridge(transport=t, clock=lambda: t.now, sleep=delays.append)
    traj = generate_trajectory(compile_director_prompt("推进"))
    if n == 10:
        traj.imu_samples.pop()
    if n == 15:
        ok = (
            not b.accept_asr(AsrResultMsg("推进", confidence=0.4))
            and not t.service_calls
        )
    elif n >= 12:
        b.register_input_source()
        b.set_gimbal_power(True)
        b.check_safety(
            **[{"tilt_deg": 23}, {"current_a": 5}, {"battery_pct": 10}][n - 12]
        )
        ok = b.estop_active
    else:
        try:
            r = b.execute_trajectory(traj)
            ok = n == 8 and r.completed and t.retries == 1 and delays == [0.5]
        except (ValueError, RuntimeError, OSError) as exc:
            expected = {
                1: "preempted",
                2: "generation",
                3: "timestamp",
                4: "RUNNING",
                5: "source mismatch",
                6: "RUNNING",
                7: "RUNNING",
                9: "watchdog",
                10: "stream lengths",
                11: "publish failure",
            }
            ok = (
                n in expected
                and expected[n] in str(exc)
                and (b.estop_active or n == 10 and not t.service_calls)
            )
    if b.estop_active:
        ok = (
            ok
            and not b.handle_touch_event(
                TouchStateMsg(1, TouchEventType.TOUCH_EVENT_DOUBLE_CLICK)
            )["completed"]
        )
    if t.service_calls:
        ok = (
            ok
            and len(t.published_msgs) >= 2
            and all(
                not any(
                    m["payload"][a + "_velocity"]
                    for a in ("forward", "lateral", "angular")
                )
                for m in t.published_msgs[-2:]
            )
            and not t.current
        )
    return {
        "id": f"F{n:02d}",
        "fault": CASES[n - 1],
        "passed": bool(ok and not b.source_registered and not b.ext12v_enabled),
    }


def fault_matrix():
    cases = [inject(i) for i in range(1, len(CASES) + 1)]
    return {
        "cases": cases,
        "passed": sum(c["passed"] for c in cases),
        "total": len(cases),
    }
