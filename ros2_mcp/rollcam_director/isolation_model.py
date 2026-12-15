"""Base displacement -> payload displacement; separate angular disturbance sensitivity."""

from cmath import exp
from functools import lru_cache
from math import log10, pi, sqrt

from .shared_config import CONFIG

MODEL = CONFIG["isolation_2dof"]
M1, M2 = MODEL["m1_kg"], MODEL["m2_kg"]


def mechanical(f_hz, candidate="40A_soft"):
    p = MODEL["candidates"][candidate]
    s = 2j * pi * f_hz
    k1, k2 = p["k1_n_m"], p["k2_n_m"]
    # Lower stage carries both masses; upper damper acts between the masses.
    a = k1 + 2 * p["zeta1"] * sqrt(k1 * (M1 + M2)) * s
    b = k2 + 2 * p["zeta2"] * sqrt(k2 * M1 * M2 / (M1 + M2)) * s
    return a * b / ((M1 * s * s + a + b) * (M2 * s * s + b) - b * b)


def angular(f_hz):
    g = MODEL["gimbal_angular"]
    s = 2j * pi * f_hz
    w = 2 * pi * g["bandwidth_hz"]
    # PD loop on a double integrator with transport delay in the feedback path.
    sensitivity = (
        s * s / (s * s + (2 * g["zeta"] * w * s + w * w) * exp(-s * g["delay_s"]))
    )
    return sqrt(abs(sensitivity) ** 2 + g["noise_floor"] ** 2)


def weighted(fn, spectrum):
    gain = sqrt(
        sum(power * abs(fn(f)) ** 2 for f, power in spectrum)
        / sum(p for _, p in spectrum)
    )
    return {"rms_ratio": gain, "attenuation_db": -20 * log10(gain)}


@lru_cache(None)
def angular_rms_ratio(mode):
    return weighted(angular, MODEL["angular_spectra_hz_power"][mode])["rms_ratio"]


def isolation_report():
    freqs = [i / 2 for i in range(1, 101)]
    result = {}
    for name, p in MODEL["candidates"].items():
        k1, k2 = p["k1_n_m"], p["k2_n_m"]
        b = (k1 + k2) * M2 + k2 * M1
        d = sqrt(b * b - 4 * M1 * M2 * k1 * k2)
        result[name] = {
            "static_sag_m": 9.81 * ((M1 + M2) / k1 + M2 / k2),
            "natural_hz": [
                sqrt((b + sign * d) / (2 * M1 * M2)) / (2 * pi) for sign in (-1, 1)
            ],
            "H_m": [abs(mechanical(f, name)) for f in freqs],
            "translation": {
                mode: weighted(
                    lambda f, candidate=name: mechanical(f, candidate), spectrum
                )
                for mode, spectrum in MODEL["translation_spectra_hz_power"].items()
            },
        }
    return {
        "evidence_tag": MODEL["evidence_tag"],
        "note": "平移和角度分立报告、待赛程二 W2 标定",
        "frequency_hz": freqs,
        "candidates": result,
        "S_theta": [angular(f) for f in freqs],
        "angular": {
            mode: weighted(angular, s)
            for mode, s in MODEL["angular_spectra_hz_power"].items()
        },
    }
