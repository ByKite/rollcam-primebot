"""Tests for ROS2 bridge execution, XT30 power gating, TouchState E-stop/retake & MCP server."""

import json

from rollcam_director.aimdk_contract import (
    SRV_GET_MC_ACTION,
    SRV_LED_STRIP_COMMAND,
    SRV_SET_EXT_12V_POWER,
    SRV_SET_MC_INPUT_SOURCE,
    TouchEventType,
    TouchStateMsg,
)
from rollcam_director.dsl import PRESET_PROMPTS, compile_director_prompt
from rollcam_director.mcp_server import RollCamMCPServer
from rollcam_director.ros2_bridge import DryRunTransport, RollCamBridge
from rollcam_director.trajectory import generate_trajectory


def test_bridge_executes_and_powers_xt30_and_releases_source() -> None:
    transport = DryRunTransport()
    bridge = RollCamBridge(transport=transport, operator_token="test-only")
    plan = compile_director_prompt(PRESET_PROMPTS["low_dolly"])
    traj = generate_trajectory(plan)
    report = bridge.execute_trajectory(traj)

    assert report.completed is True
    assert report.deadzone_violations == 0
    assert report.velocity_frame_count == len(traj.velocity_msgs)
    assert bridge.source_registered is False

    services = [c["service"] for c in transport.service_calls]
    assert SRV_SET_MC_INPUT_SOURCE in services
    assert SRV_SET_EXT_12V_POWER in services
    assert SRV_LED_STRIP_COMMAND in services
    assert SRV_GET_MC_ACTION in services
    assert report.transport_mode == "dry_run"
    assert report.simulated is True


def test_touch_single_click_estop_and_double_click_retake() -> None:
    transport = DryRunTransport()
    bridge = RollCamBridge(transport=transport, operator_token="test-only")
    plan = compile_director_prompt(PRESET_PROMPTS["orbit_crane"])
    traj = generate_trajectory(plan)

    aborted = bridge.execute_trajectory(traj, abort_at_frame=25)
    assert aborted.aborted_by_estop is True
    assert aborted.ext12v_power_active is False

    estop_resp = bridge.handle_touch_event(
        TouchStateMsg(sensor_id=1, event_type=TouchEventType.TOUCH_EVENT_SINGLE_CLICK)
    )
    assert estop_resp["estop"] is True
    assert bridge.ext12v_enabled is False

    retake_resp = bridge.handle_touch_event(
        TouchStateMsg(sensor_id=1, event_type=TouchEventType.TOUCH_EVENT_DOUBLE_CLICK)
    )
    assert retake_resp["action"] == "retake_blocked" and bridge.estop_active
    import pytest

    with pytest.raises(RuntimeError):
        bridge.execute_trajectory(traj)
    with pytest.raises(PermissionError):
        bridge.reset_estop("")
    bridge.reset_estop("test-only")
    retake_resp = bridge.handle_touch_event(
        TouchStateMsg(1, TouchEventType.TOUCH_EVENT_DOUBLE_CLICK)
    )
    assert retake_resp["action"] == "retake_completed"
    assert retake_resp["completed"] is True


def test_mcp_jsonrpc_protocol() -> None:
    srv = RollCamMCPServer()
    init_res = srv.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "initialize"})
    assert init_res["result"]["serverInfo"]["name"] == "rollcam-director-mcp"

    list_res = srv.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    names = {t["name"] for t in list_res["result"]["tools"]}
    assert {
        "compile_camera_script",
        "dry_run_aimdk_execution",
        "list_studio_presets",
        "trigger_emergency_stop",
    } <= names

    call_res = srv.handle_jsonrpc(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "dry_run_aimdk_execution",
                "arguments": {
                    "prompt": PRESET_PROMPTS["low_dolly"],
                    "robot_model": "t1_pro",
                },
            },
        }
    )
    assert call_res["result"]["isError"] is False
    body = json.loads(call_res["result"]["content"][0]["text"])
    assert body["ok"] is True
    assert body["metrics"]["deadzone_violation_count"] == 0

    redline_res = srv.handle_jsonrpc(
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "compile_camera_script",
                "arguments": {"prompt": "低机位跟拍幼儿园儿童"},
            },
        }
    )
    assert redline_res["result"]["isError"] is True

    estop_call = srv.handle_jsonrpc(
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "trigger_emergency_stop",
                "arguments": {"reason": "unit_test"},
            },
        }
    )
    assert estop_call["result"]["isError"] is False
    estop_body = json.loads(estop_call["result"]["content"][0]["text"])
    assert estop_body["transport_mode"] == "dry_run"
    assert estop_body["simulated"] is True
    assert estop_body["hardware_estop_confirmed"] is False


def test_shared_estop_scene_and_rate():
    s = RollCamMCPServer(operator_token="local-test")
    s.call_tool("trigger_emergency_stop")
    a = {
        "prompt": "四足46厘米桌底",
        "control_hz": 25,
        "scene": "desk_42",
        "robot_model": "q1",
    }
    assert not s.call_tool("dry_run_aimdk_execution", a)["ok"]
    assert s.call_tool("reset_estop", {"operator_token": "local-test"})["ok"]
    r = s.call_tool("dry_run_aimdk_execution", a)
    assert (
        r["metrics"]["control_hz"] == 25
        and r["metrics"]["headroom_status"] == "HEADROOM_BLOCKED"
    )
    assert not any(
        m["service"].endswith("SetNeckLight") for m in s.bridge.transport.service_calls
    )
    assert s.bridge.last_trajectory.action_events[0][1].action == 1002


def test_q1_stop_never_requests_neck_light():
    b = RollCamBridge(robot_model="q1")
    b.register_input_source()
    b.emergency_stop()
    assert all(
        not c["service"].endswith("SetNeckLight") for c in b.transport.service_calls
    )
    n = len(b.transport.service_calls)
    b.cleanup()
    assert len(b.transport.service_calls) == n


def test_hardware_rejects_offline_rate():
    import pytest

    t = DryRunTransport(mode="test_hardware")
    b = RollCamBridge(transport=t)
    with pytest.raises(ValueError, match="hardware rate"):
        b.execute_trajectory(
            generate_trajectory(compile_director_prompt("推进"), control_hz=25)
        )
    assert not t.service_calls
