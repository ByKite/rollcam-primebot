"""Tests for official PrimeBot aimdk_msgs contract alignment."""

import pytest

from rollcam_director.aimdk_contract import (
    DEFAULT_SOURCE_NAME,
    FORBIDDEN_BUILTIN_SOURCES,
    LedStripCommandRequest,
    LedStripMode,
    McAction,
    McInputAction,
    McInputSourceRequest,
    McLocomotionVelocityMsg,
    SetExt12vPowerRequest,
    SetMcActionRequest,
    SetNeckLightRequest,
    height_m_to_wbc_level,
    validate_custom_source,
    wbc_level_to_height_m,
)


def test_forbidden_builtin_sources_rejected() -> None:
    for src in FORBIDDEN_BUILTIN_SOURCES:
        with pytest.raises(ValueError):
            validate_custom_source(src)
    with pytest.raises(ValueError):
        validate_custom_source("   ")
    assert validate_custom_source(DEFAULT_SOURCE_NAME) == "rollcam_director"


def test_wbc_level_height_bijection() -> None:
    assert height_m_to_wbc_level(0.46) == -1.0
    assert height_m_to_wbc_level(0.73) == 0.0
    assert height_m_to_wbc_level(1.00) == 1.0
    assert wbc_level_to_height_m(-1.0) == 0.46
    assert wbc_level_to_height_m(1.0) == 1.00


def test_deadzone_detector_per_axis() -> None:
    safe_stop = McLocomotionVelocityMsg(0.0, DEFAULT_SOURCE_NAME, 0.0, 0.0, 0.0, 0.0)
    assert safe_stop.deadzone_violations() == []

    safe_move = McLocomotionVelocityMsg(0.02, DEFAULT_SOURCE_NAME, 0.25, 0.0, 0.28, 0.5)
    assert safe_move.deadzone_violations() == []

    bad_fwd = McLocomotionVelocityMsg(0.04, DEFAULT_SOURCE_NAME, 0.12, 0.0, 0.0, 0.0)
    assert len(bad_fwd.deadzone_violations()) == 1

    bad_multi = McLocomotionVelocityMsg(
        0.06, DEFAULT_SOURCE_NAME, 0.15, -0.05, 0.19, 0.0
    )
    assert len(bad_multi.deadzone_violations()) == 3


def test_ros_serialization_matches_aimdk_msgs() -> None:
    src_req = McInputSourceRequest(
        McInputAction.INPUTACTION_ADD, DEFAULT_SOURCE_NAME
    ).to_ros_dict()
    assert src_req["service"] == "/aimdk_5Fmsgs/srv/SetMcInputSource"
    assert src_req["payload"]["action"]["value"] == 1001

    act_req = SetMcActionRequest(
        DEFAULT_SOURCE_NAME, McAction.BIPED_LOCOMOTION_WBC
    ).to_ros_dict()
    assert act_req["service"] == "/aimdk_5Fmsgs/srv/SetMcAction"
    assert act_req["payload"]["command"]["action"]["value"] == 300

    pwr = SetExt12vPowerRequest(enable=True).to_ros_dict()
    assert pwr["service"] == "/aimdk_5Fmsgs/srv/SetExt12vPower"
    assert pwr["payload"]["enable"] is True

    light = SetNeckLightRequest(enable=True, brightness=120).to_ros_dict()
    assert light["payload"]["brightness"] == 100

    led = LedStripCommandRequest(
        LedStripMode.LED_CUSTOM_BREATH, r=220, g=32, b=32, period=0
    ).to_ros_dict()
    assert led["payload"]["led_strip_mode"] == 254


@pytest.mark.parametrize("wrong", [True, -1, 2**32, 1.5, "0"])
def test_uint32(wrong):
    from rollcam_director.aimdk_codec import StrictFakeAimdkMsgs
    from rollcam_director.aimdk_contract import PlayTtsRequestMsg

    codec = StrictFakeAimdkMsgs()
    msg = PlayTtsRequestMsg("go").to_ros_dict()
    codec.validate(msg)
    msg["payload"]["tts_req"]["priority_weight"] = wrong
    with pytest.raises(ValueError):
        codec.validate(msg)


def test_missing_header():
    from rollcam_director.aimdk_codec import StrictFakeAimdkMsgs

    m = SetExt12vPowerRequest(False).to_ros_dict()
    del m["payload"]["request"]
    with pytest.raises(ValueError):
        StrictFakeAimdkMsgs().validate(m)


def test_q1_priority():
    with pytest.raises(ValueError):
        McInputSourceRequest(
            McInputAction.INPUTACTION_ADD, DEFAULT_SOURCE_NAME, 40, robot_model="q1"
        )
