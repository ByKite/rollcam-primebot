"""Offline SDK self-check and ROS2 read-only safety telemetry node."""

import argparse
import json

from . import aimdk_contract as sdk
from .aimdk_codec import StrictFakeAimdkMsgs
from .ros2_bridge import RollCamBridge
from .shared_config import CONFIG, CONFIG_SHA256, MANIFEST, MANIFEST_SHA256


def self_check():
    src = sdk.DEFAULT_SOURCE_NAME
    samples = [
        sdk.McInputSourceRequest(sdk.McInputAction.INPUTACTION_ADD, src),
        sdk.GetCurrentInputSourceRequest(),
        sdk.SetMcActionRequest(src, sdk.McAction.BIPED_LOCOMOTION_WBC),
        sdk.GetMcActionRequest(),
        sdk.McLocomotionVelocityMsg(0.0, src, 0.0, 0.0, 0.0),
        sdk.SetExt12vPowerRequest(False),
        sdk.SetNeckLightRequest(False, 0),
        sdk.LedStripCommandRequest(sdk.LedStripMode.LED_ALL_OFF),
        sdk.TouchStateMsg(1, sdk.TouchEventType.TOUCH_EVENT_NONE),
        sdk.AsrResultMsg("test"),
        sdk.PlayTtsRequestMsg("test"),
        sdk.ImuTorsoStateMsg(0.0),
        sdk.CaptureJpegImageRequest("front"),
    ]
    codec = StrictFakeAimdkMsgs()
    seen = {codec.validate(obj.to_ros_dict())["type"].split("/")[-1] for obj in samples}
    if seen != set(MANIFEST["interfaces"]):
        raise ValueError("incomplete contract coverage")
    StrictFakeAimdkMsgs("q1").validate(
        sdk.ImuTorsoStateMsg(0.0, robot_model=sdk.RobotModel.Q1).to_ros_dict()
    )
    return {
        "config_version": CONFIG["config_version"],
        "config_sha256": CONFIG_SHA256,
        "manifest_sha256": MANIFEST_SHA256,
        "interfaces_checked": len(seen),
        "StrictFakeAimdkMsgs": "PASS",
        "LIVE_GRAPH_VERIFIED": "NOT_RUN",
        "HARDWARE_ACCEPTANCE": "NOT_RUN",
        "VIBRATION_PSD_CALIBRATION": "NOT_RUN",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-check", action="store_true")
    parser.add_argument("--robot", choices=list(CONFIG["robots"]), default="t1_pro")
    args, rest = parser.parse_known_args()
    result = self_check()
    if args.self_check:
        print(json.dumps(result))
        return
    from math import acos, degrees

    import rclpy
    from aimdk_msgs.msg import TouchState
    from sensor_msgs.msg import Imu

    rclpy.init(args=rest)
    node = rclpy.create_node("rollcam_monitor")
    bridge = RollCamBridge(robot_model=args.robot)

    def imu(msg):
        q = msg.orientation
        if msg.orientation_covariance[0] != -1:
            bridge.check_safety(
                tilt_deg=degrees(
                    acos(max(-1.0, min(1.0, 1 - 2 * (q.x * q.x + q.y * q.y))))
                )
            )

    node.create_subscription(Imu, bridge.spec.imu_topic, imu, 10)
    node.create_subscription(
        TouchState,
        sdk.TOPIC_TOUCH_STATE,
        lambda m: bridge.handle_touch_event(
            sdk.TouchStateMsg(m.sensor_id, m.event_type)
        ),
        10,
    )
    node.create_timer(
        1.0,
        lambda: node.get_logger().info(
            "monitor_only estop=" + str(bridge.estop_active)
        ),
    )
    try:
        rclpy.spin(node)
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
