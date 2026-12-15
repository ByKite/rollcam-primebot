import json
import subprocess
import sys

from rollcam_director.shared_config import CONFIG_SHA256


def test_offline_entry():
    v = json.loads(
        subprocess.check_output(
            [sys.executable, "-B", "-m", "rollcam_director.ros2_node", "--self-check"]
        )
    )
    assert v["LIVE_GRAPH_VERIFIED"] == "NOT_RUN" and v["interfaces_checked"] == 13
    assert v["config_sha256"] == CONFIG_SHA256
