"""RollCam Director: Natural-language cinematic rail compiler for PrimeBot T1 Pro & Q1."""

from .aimdk_contract import (
    DEFAULT_CONTROL_HZ,
    DEFAULT_SOURCE_NAME,
    FORBIDDEN_BUILTIN_SOURCES,
    MAX_WATCHDOG_MS,
    MIN_ACTION_INTERVAL_MS,
    McAction,
    RobotModel,
)
from .dsl import SafetyRejectionError, ShotPlan, ShotPrimitive, compile_director_prompt
from .trajectory import CompiledTrajectory, StudioEnvironment, generate_trajectory

__all__ = [
    "DEFAULT_CONTROL_HZ",
    "DEFAULT_SOURCE_NAME",
    "FORBIDDEN_BUILTIN_SOURCES",
    "MAX_WATCHDOG_MS",
    "MIN_ACTION_INTERVAL_MS",
    "CompiledTrajectory",
    "McAction",
    "RobotModel",
    "SafetyRejectionError",
    "ShotPlan",
    "ShotPrimitive",
    "StudioEnvironment",
    "compile_director_prompt",
    "generate_trajectory",
]
