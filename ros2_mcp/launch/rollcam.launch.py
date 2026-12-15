import sys

from launch.actions import DeclareLaunchArgument, ExecuteProcess
from launch.substitutions import LaunchConfiguration

from launch import LaunchDescription


def generate_launch_description():
    return LaunchDescription(
        [
            DeclareLaunchArgument(
                "robot", default_value="t1_pro", choices=["t1_pro", "q1"]
            ),
            ExecuteProcess(
                cmd=[
                    sys.executable,
                    "-m",
                    "rollcam_director.ros2_node",
                    "--robot",
                    LaunchConfiguration("robot"),
                ],
                output="screen",
            ),
        ]
    )
