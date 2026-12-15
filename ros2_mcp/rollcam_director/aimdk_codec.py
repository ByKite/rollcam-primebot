"""Strict offline wire validation from the pinned ROS interface definitions."""

import math

from .aimdk_contract import API, E, RobotModel
from .shared_config import MANIFEST


class StrictFakeAimdkMsgs:
    def __init__(self, robot_model=RobotModel.T1_PRO):
        self.model = RobotModel(robot_model)

    def check(self, t, v, path):
        if isinstance(t, dict):
            if type(v) != dict or v.keys() != t.keys():
                raise ValueError(path + ": invalid fields")
            for k, typ in t.items():
                self.check(typ, v[k], path + "." + k)
            return
        if "[" in t:
            inner, n = t[:-1].split("[")
            if type(v) != list or n and len(v) != int(n):
                raise ValueError(path)
            for x in v:
                self.check(inner, x, path)
            return
        if t in MANIFEST["types"]:
            self.check(MANIFEST["types"][t], v, path)
            if t == "builtin_interfaces/Time" and v["nanosec"] >= 10**9:
                raise ValueError(path)
            if t in E and "value" in v:
                key = (
                    "Q1McAction"
                    if t == "McAction" and self.model == RobotModel.Q1
                    else t
                )
                allowed = [x for k, x in E[key].items() if not k.startswith("REASON_")]
                if v["value"] not in allowed:
                    raise ValueError(path + ": enum")
            return
        if t in ("string", "bool"):
            ok = type(v) == (str if t == "string" else bool)
        elif t.startswith("float"):
            ok = (
                type(v) == float
                and math.isfinite(v)
                and (t == "float64" or abs(v) <= 3.4028234663852886e38)
            )
        else:
            unsigned = t.startswith("u")
            bits = int(t.split("int")[1])
            limit = 1 << (bits if unsigned else bits - 1)
            ok = type(v) == int and (0 if unsigned else -limit) <= v < limit
        if not ok:
            raise ValueError(path + ": expected " + t)

    def validate(self, msg):
        name = msg["type"].split("/")[-1]
        spec = API[name]
        key = "service" if "request" in spec else "topic"
        endpoint = spec["endpoint"] if name != "Imu" else spec["endpoint"][self.model]
        if (
            set(msg) != {key, "type", "payload"}
            or msg[key] != endpoint
            or msg["type"] != spec["type"]
        ):
            raise ValueError(name)
        if self.model == RobotModel.Q1 and name == "SetNeckLight":
            raise ValueError("unsupported neck light")
        payload = msg["payload"]
        self.check(spec.get("request", spec.get("fields")), payload, name)
        for field in ("event_type", "led_strip_mode"):
            if field in payload and payload[field] not in E[name].values():
                raise ValueError(field)
        return msg

    def response(self, name, payload):
        self.check(API[name]["response"], payload, name)
        return payload


def defaults(t):
    if isinstance(t, dict):
        return {k: defaults(v) for k, v in t.items()}
    if t in MANIFEST["types"]:
        return defaults(MANIFEST["types"][t])
    if "[" in t:
        return [
            defaults(t.split("[")[0]) for _ in range(int(t[:-1].split("[")[1] or 0))
        ]
    return {"string": "", "bool": False, "float32": 0.0, "float64": 0.0}.get(t, 0)
