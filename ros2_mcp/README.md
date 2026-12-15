# RollCam Director (`ros2_mcp`)

面向启元机器人 **T1 Pro** 与 **Q1 探索版** 的开源 Python ROS2 / MCP 自然语言运镜编译器与 Minimum-Jerk 死区规避轨迹求解器。

## 核心特性

- **严格对齐官方 `aimdk_msgs` 契约**：完整覆盖 `/aimdk_5Fmsgs/srv/SetMcInputSource`（禁止复用内置信源 `rc/pnc/interaction/vr/app_proxy/coreon_fusion`）、`/aimdk_5Fmsgs/srv/SetMcAction`（≥500 ms 切换间隔保护）与 `/aimdk_5Fmsgs/srv/GetMcAction`（状态回读确认）、`/aima/mc/locomotion/velocity`（50 Hz 计划周期，<1000 ms Watchdog 保活）、`/aimdk_5Fmsgs/srv/SetExt12vPower`（XT30 12V 外挂云台供电门控）、`/aimdk_5Fmsgs/srv/SetNeckLight`（距离反平方律补光）、`/aimdk_5Fmsgs/srv/LedStripCommand`（Tally 红灯/倒计时灯）、`/aima/hal/touch/state`（拍背急停/双击重拍）与 `/aima/hal/imu/torso/state`（微振监测）。
- **死区规避 Minimum-Jerk 与 0.28 m 走廊校验**：通过解析积分补偿的抬升五次多项式包络（`b(τ) = 16τ²(1-τ)²`）与 RK2 中点连续积分，支持 `dolly_in`、`dolly_out`、`orbit_crane`、`low_angle_reveal`、`follow_cut` 五类原语，确保非零 `forward/lateral/angular` 指令 100% 落于 `≥ 0.22` 安全稳态区、最小家具走廊净空 `≥ 0.28 m` 且全程零段间瞬移。
- **Q1 探索版诚实降级**：自动识别不支持四足 0.46 m 极低机位与 WBC 连续升降的剧本，显式降级为 0.88 m 定高静音跟拍（`BIPED_QUIET_WALK = 1011`）。
- **标准 MCP JSON-RPC 2.0 工具服务**：暴露 `compile_camera_script`、`dry_run_aimdk_execution`、`list_studio_presets`、`trigger_emergency_stop` 供任意 Agent 运行时通过 stdio 调用；离线模式下明确返回 `transport_mode: "dry_run"`、`simulated: true` 与 `hardware_estop_confirmed: false`。

## 快速复现

```bash
# 运行 20 组典型运镜剧本定量基准测试（v1.1.0）
PYTHONPATH=. python3 benchmarks/run_benchmark.py

# 运行全量单元测试（21/21）
uv run --with pytest pytest -v

# 启动 MCP stdio 服务器
PYTHONPATH=. python3 -m rollcam_director.mcp_server
```
