"""Model Context Protocol (MCP) JSON-RPC 2.0 server for RollCam Director.

Exposes PrimeBot cinematic rail compilation, trajectory verification, ROS2
command preview, Q1/T1 compatibility checking, and emergency stop as standard
MCP tools usable by a client over stdio or direct Python invocation.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from .aimdk_contract import ROBOT_SPECS, RobotModel
from .dsl import PRESET_PROMPTS, SafetyRejectionError, compile_director_prompt
from .ros2_bridge import DryRunTransport, RollCamBridge
from .trajectory import generate_trajectory

SERVER_INFO = {
    "name": "rollcam-director-mcp",
    "version": "2.0.0",
}

MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "compile_camera_script",
        "description": (
            "Compile a Chinese or English natural-language creator camera prompt into a "
            "deterministic RollCam ShotPlan + deadzone-safe Minimum-Jerk trajectory."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {
                    "type": "string",
                    "description": "Natural language camera shot instruction.",
                },
                "robot_model": {
                    "type": "string",
                    "enum": ["t1_pro", "q1"],
                    "default": "t1_pro",
                },
                "gimbal_enabled": {"type": "boolean", "default": True},
            },
            "required": ["prompt"],
        },
    },
    {
        "name": "dry_run_aimdk_execution",
        "description": (
            "Simulate streaming a compiled camera script through official aimdk_msgs services "
            "(SetMcInputSource, SetExt12vPower, SetMcAction, SetNeckLight, LedStripCommand, "
            "McLocomotionVelocity) and verify 1000 ms watchdog & 0% deadzone violations."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {"type": "string"},
                "robot_model": {
                    "type": "string",
                    "enum": ["t1_pro", "q1"],
                    "default": "t1_pro",
                },
                "gimbal_enabled": {"type": "boolean", "default": True},
            },
            "required": ["prompt"],
        },
    },
    {
        "name": "list_studio_presets",
        "description": "List the 4 curated single-creator studio presets and robot hardware envelopes.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "trigger_emergency_stop",
        "description": (
            "Dry-run simulated emergency stop (records zero velocity, DAMPING_DEFAULT, and "
            "XT30 12V power cutoff on in-memory DryRunTransport; does NOT confirm physical hardware E-stop)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "reason": {"type": "string", "default": "mcp_operator_estop"},
            },
        },
    },
]


from .shared_config import CONFIG, SCENES

for tool in MCP_TOOLS[:2]:
    tool["inputSchema"]["properties"].update(
        control_hz={"type": "integer", "enum": CONFIG["offline_regression_hz"]},
        scene={"type": "string", "enum": ["desk_62", "desk_42"]},
    )
MCP_TOOLS.append(
    {
        "name": "reset_estop",
        "description": "Explicit operator reset",
        "inputSchema": {
            "type": "object",
            "properties": {"operator_token": {"type": "string"}},
            "required": ["operator_token"],
        },
    }
)


class RollCamMCPServer:
    def __init__(self, operator_token=None) -> None:
        self.bridge = RollCamBridge(
            transport=DryRunTransport(), operator_token=operator_token
        )

    def call_tool(self, name, arguments=None):
        try:
            return self._invoke(name, arguments)
        except (TypeError, ValueError, RuntimeError, PermissionError) as exc:
            return {"ok": False, "message": str(exc)}

    def _invoke(
        self, name: str, arguments: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        args = arguments or {}
        if name == "reset_estop":
            return {"ok": self.bridge.reset_estop(args.get("operator_token"))}
        if name == "list_studio_presets":
            return {
                "ok": True,
                "presets": PRESET_PROMPTS,
                "robots": {
                    k.value: {
                        "min_height_m": v.min_height_m,
                        "max_height_m": v.max_height_m,
                        "supports_quadruped": v.supports_quadruped,
                        "supports_wbc_level": v.supports_wbc_level,
                        "supports_neck_light": v.supports_neck_light,
                    }
                    for k, v in ROBOT_SPECS.items()
                },
            }

        if name == "trigger_emergency_stop":
            res = self.bridge.emergency_stop(
                reason=str(args.get("reason", "mcp_operator_estop"))
            )
            return {
                "ok": True,
                "mode": res["transport_mode"],
                "simulated": res["simulated"],
                "hardware_estop_confirmed": res["hardware_estop_confirmed"],
                **res,
            }

        if name in ("compile_camera_script", "dry_run_aimdk_execution"):
            prompt = str(args.get("prompt", ""))
            model_raw = str(args.get("robot_model", "t1_pro")).lower()
            if model_raw not in ("t1_pro", "q1"):
                return {
                    "ok": False,
                    "error_code": "INVALID_ROBOT",
                    "message": f"Unsupported robot: {model_raw}",
                }
            robot_model = RobotModel(model_raw)
            gimbal = bool(args.get("gimbal_enabled", True))
            try:
                plan = compile_director_prompt(
                    prompt,
                    robot_model=robot_model,
                    gimbal_enabled=gimbal,
                    scene=args.get("scene", SCENES["default"]),
                )
            except SafetyRejectionError as exc:
                return {"ok": False, "error_code": exc.code, "message": exc.message}

            traj = generate_trajectory(
                plan, control_hz=args.get("control_hz", CONFIG["control_hz_default"])
            )
            if name == "compile_camera_script":
                return {"ok": True, **traj.to_compact_dict(downsample_hz=10.0)}

            bridge = self.bridge
            bridge.set_robot(robot_model)
            transport = bridge.transport
            start = len(transport.service_calls)
            report = bridge.execute_trajectory(traj)
            return {
                "ok": True,
                "transport_mode": "dry_run",
                "simulated": True,
                "execution": report.__dict__,
                "scene": plan.scene,
                "metrics": traj.metrics.to_dict(),
                "sample_services": transport.service_calls[start : start + 10],
            }

        return {
            "ok": False,
            "error_code": "UNKNOWN_TOOL",
            "message": f"Unknown tool: {name}",
        }

    def handle_jsonrpc(self, request: dict[str, Any]) -> dict[str, Any]:
        req_id = request.get("id")
        method = request.get("method", "")
        params = request.get("params") or {}

        if method == "initialize":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "serverInfo": SERVER_INFO,
                    "capabilities": {"tools": {}},
                },
            }
        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}}
        if method == "tools/call":
            tool_name = str(params.get("name", ""))
            tool_args = params.get("arguments") or {}
            payload = self.call_tool(tool_name, tool_args)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(payload, ensure_ascii=False),
                        }
                    ],
                    "isError": not payload.get("ok", False),
                },
            }
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }


def main() -> None:
    server = RollCamMCPServer()
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except json.JSONDecodeError as exc:
            out = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": str(exc)},
            }
        else:
            out = server.handle_jsonrpc(req)
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
