import itertools

import pytest

from rollcam_director import compile_director_prompt, generate_trajectory
from rollcam_director.ablation import SCURVES, deadzone_lower_bound, diagonal, scurve
from rollcam_director.aimdk_contract import McLocomotionVelocityMsg
from rollcam_director.closed_loop_mc import trial
from rollcam_director.isolation_model import isolation_report, mechanical


@pytest.mark.parametrize("a,j", SCURVES.values())
def test_scurve(a, j):
    b = deadzone_lower_bound(j)
    assert j * b * b / 2 == pytest.approx(0.2)
    for d in (0.06, 0.54, 2.5):
        s = [0.0] + scurve(d, 50, 0.65, a, j)
        assert s[-1] == d
        for limit in (0.65, a, j):
            s = [(y - x) * 50 for x, y in itertools.pairwise(s)]
            assert max(map(abs, s)) <= limit + 1e-7


def test_diagonal():
    v = [McLocomotionVelocityMsg(0.0, "test", 0.3, 0.0, 0.0)]
    assert diagonal(v, False)[0] == 1 and diagonal(v, True)[0] == 0


def test_seeded_trial():
    t = generate_trajectory(compile_director_prompt("推进"))
    assert trial(t, 23, True) == trial(t, 23, True)


def test_isolation():
    assert mechanical(0) == 1
    r = isolation_report()
    soft, hard = r["candidates"].values()
    assert len(r["S_theta"]) == 100
    for mode in ("wheel", "quad"):
        assert (
            soft["translation"][mode]["rms_ratio"]
            < hard["translation"][mode]["rms_ratio"]
        )
    assert soft["static_sag_m"] > hard["static_sag_m"]
