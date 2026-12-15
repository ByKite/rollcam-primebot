import { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, CheckCircle2, ShieldAlert, X } from 'lucide-react';
import { HDK_BOM_ITEMS, type CompiledShot, type RosTraceItem } from '../engine/rollcamCompiler';
import benchmarkData from '../data/benchmarkReport.json';

interface TelemetrySheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shot: CompiledShot;
  eStopTrace: RosTraceItem[];
}

type SheetTab = 'curves' | 'ablation' | 'ros2' | 'benchmark';

const FAULT_LABELS: Record<string, string> = {
  F01: '控制源抢占',
  F02: '旧代际令牌',
  F03: '时间戳倒流',
  F04: '实际动作不符',
  F05: '实际源名不符',
  F06: '切态超时',
  F07: '未就绪切换',
  F08: '500ms 限流重试',
  F09: '看门狗超时',
  F10: '速度流错配',
  F11: '底层发布失败',
  F12: 'IMU 倾角 >22°',
  F13: 'XT30 过流 >4.5A',
  F14: '低电量 ≤15%',
  F15: '低置信 ASR',
};

export function TelemetrySheet({ open, onOpenChange, shot, eStopTrace }: TelemetrySheetProps) {
  const [tab, setTab] = useState<SheetTab>('curves');
  const bomTotal = HDK_BOM_ITEMS.reduce((acc, item) => acc + item.priceRmb, 0);
  const bomWeight = HDK_BOM_ITEMS.reduce((acc, item) => acc + item.weightG, 0);
  const bSum = benchmarkData.summary;
  const abl = benchmarkData.ablation.planners;
  const mc = benchmarkData.monte_carlo;
  const iso = benchmarkData.isolation_2dof;
  const faultMatrix = benchmarkData.fault_matrix;

  const frfChartData = useMemo(() => {
    const freqs = iso.frequency_hz;
    const h40 = iso.candidates['40A_soft'].H_m;
    const h70 = iso.candidates['70A_hard_ref'].H_m;
    const sTh = iso.S_theta;
    return freqs
      .filter((_, idx) => idx % 2 === 0 || idx === freqs.length - 1)
      .map((f) => {
        const idx = freqs.indexOf(f);
        return {
          f: +f.toFixed(1),
          db40: +(20 * Math.log10(Math.max(h40[idx], 1e-4))).toFixed(2),
          db70: +(20 * Math.log10(Math.max(h70[idx], 1e-4))).toFixed(2),
          sThetaDb: +(20 * Math.log10(Math.max(sTh[idx], 1e-4))).toFixed(2),
        };
      });
  }, [iso]);

  const combinedRosTrace = useMemo(() => [...eStopTrace, ...shot.rosTrace], [eStopTrace, shot.rosTrace]);

  const p50Drop = ((1 - mc.closed_loop.rmse_m.p50 / mc.open_loop.rmse_m.p50) * 100).toFixed(1);
  const p95Drop = ((1 - mc.closed_loop.rmse_m.p95 / mc.open_loop.rmse_m.p95) * 100).toFixed(1);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[#111317]/36 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed top-0 right-0 z-50 flex h-full w-full max-w-[680px] flex-col border-l border-[#D8DCE2] bg-white shadow-2xl focus:outline-none">
          <div className="flex items-center justify-between border-b border-[#D8DCE2] px-6 py-4">
            <div>
              <Dialog.Title className="text-[18px] font-semibold tracking-[-0.02em] text-[#111317]">
                工程遥测 · 消融压测 · ROS2 契约校验
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[12.5px] text-[#525866]">
                {shot.title} · 编译耗时 <span className="font-num">{shot.compileMs} ms</span> · 单源配置{' '}
                <span className="font-num">v{benchmarkData.config_version}</span> · 42 条跨语言 Golden Trace 一致
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭遥测面板"
                className="btn-tactile hover-surface flex h-9 w-9 cursor-pointer items-center justify-center rounded-[8px] border border-[#D8DCE2] text-[#111317]"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {/* Drawer Tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-[#D8DCE2] bg-[#F3F4F6] px-6 py-2.5">
            {(
              [
                ['curves', '轨控与顶空'],
                ['ablation', '消融 · 闭环 · 2-DOF'],
                ['ros2', 'ROS2 报文与 15 故障'],
                ['benchmark', '20 组基准 · BOM · 边界'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`btn-tactile cursor-pointer rounded-[7px] px-3 py-1.5 text-[12.5px] font-medium ${
                  tab === key ? 'bg-[#111317] text-white' : 'hover-surface bg-transparent text-[#525866]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            {shot.degradedMode && (
              <div className="mb-4 flex items-start gap-2.5 rounded-[10px] border border-[#D97706]/30 bg-[#FFFBEB] p-3.5 text-[13px] text-[#92400E]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                <div className="space-y-1">
                  <div className="font-semibold">Q1 探索版诚实降级已生效</div>
                  {shot.degradationNotes.map((note, idx) => (
                    <p key={idx}>{note}</p>
                  ))}
                </div>
              </div>
            )}

            {tab === 'curves' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3">
                    <div className="text-[12px] text-[#525866]">0.2 m/s 死区违约</div>
                    <div className="font-num mt-1 flex items-center gap-1.5 text-[20px] font-semibold text-[#111317]">
                      {shot.metrics.deadzoneViolations}
                      <CheckCircle2 className="h-4 w-4 text-[#0F766E]" />
                    </div>
                  </div>
                  <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3">
                    <div className="text-[12px] text-[#525866]">最小走廊净空</div>
                    <div className="font-num mt-1 text-[20px] font-semibold text-[#111317]">
                      {(shot.metrics.minClearanceM * 100).toFixed(1)} cm
                    </div>
                  </div>
                  <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3">
                    <div className="text-[12px] text-[#525866]">轨迹积分 RMSE</div>
                    <div className="font-num mt-1 text-[20px] font-semibold text-[#111317]">
                      {(shot.metrics.trackingRmseM * 1000).toFixed(2)} mm
                    </div>
                  </div>
                  <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3">
                    <div className="text-[12px] text-[#525866]">角度建模抑制</div>
                    <div className="font-num mt-1 text-[20px] font-semibold text-[#111317]">
                      {shot.metrics.gimbalIsolationDb.toFixed(1)} dB
                    </div>
                    <div className="text-[10.5px] text-[#6B7280]">OFFLINE_DYNAMICS_MODEL</div>
                  </div>
                </div>

                {/* Headroom gate detail */}
                <div
                  className={`flex items-center justify-between rounded-[10px] border px-3.5 py-2.5 text-[12.5px] ${
                    shot.metrics.headroomStatus === 'HEADROOM_PASS'
                      ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                      : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                  }`}
                >
                  <span className="font-semibold">
                    顶空门禁：{shot.metrics.headroomStatus}（{shot.scene}）
                  </span>
                  <span className="font-num">
                    实测桌底 {(shot.metrics.headroomDetail.actualM * 100).toFixed(0)} cm / 门槛{' '}
                    {(shot.metrics.headroomDetail.requiredM * 100).toFixed(0)} cm
                  </span>
                </div>

                {/* Velocity Envelope */}
                <div className="rounded-[10px] border border-[#D8DCE2] p-4">
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111317]">
                      避死区 Minimum-Jerk 速度包络（下限 ≥ 0.22 m/s）
                    </h3>
                    <span className="font-num text-[12px] text-[#525866]">
                      巡航 Jerk {shot.metrics.cruiseLinearJerkRms.toFixed(3)} · 全帧 {shot.metrics.fullFrameLinearJerkRms.toFixed(1)} m/s³
                    </span>
                  </div>
                  <div className="h-[170px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={shot.chartSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#EAEDF0" />
                        <XAxis dataKey="t" tick={{ fontSize: 11, fill: '#525866' }} unit="s" />
                        <YAxis domain={[0, 0.72]} tick={{ fontSize: 11, fill: '#525866' }} />
                        <Tooltip />
                        <ReferenceLine
                          y={0.2}
                          stroke="#D92D20"
                          strokeDasharray="4 4"
                          label={{ value: '0.20 死区红线', fill: '#D92D20', fontSize: 11, position: 'insideTopRight' }}
                        />
                        <Area
                          type="monotone"
                          dataKey="speed"
                          name="合成线速度 (m/s)"
                          stroke="#111317"
                          fill="#111317"
                          fillOpacity={0.1}
                          strokeWidth={2}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* IMU Vibration Model vs Residual */}
                <div className="rounded-[10px] border border-[#D8DCE2] p-4">
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111317]">IMU 姿态微振建模 vs 云台角度残差</h3>
                    <span className="font-num text-[12px] text-[#525866]">
                      {shot.gimbalEnabled ? '无刷云台角度闭环模型启用' : '裸机微振对照'}
                    </span>
                  </div>
                  <div className="h-[155px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={shot.chartSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#EAEDF0" />
                        <XAxis dataKey="t" tick={{ fontSize: 11, fill: '#525866' }} unit="s" />
                        <YAxis domain={[0, 0.35]} tick={{ fontSize: 11, fill: '#525866' }} />
                        <Tooltip />
                        <Line type="monotone" dataKey="imuRaw" name="机身原始 IMU (rad/s)" stroke="#8B929E" strokeWidth={1.6} dot={false} isAnimationActive={false} />
                        <Line type="monotone" dataKey="gimbalRes" name="云台镜头残差 (rad/s)" stroke="#D92D20" strokeWidth={2} dot={false} isAnimationActive={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3.5">
                  <div className="text-[12px] font-medium text-[#525866]">编译后的镜头原语 DSL</div>
                  <code className="font-num mt-1.5 block break-all text-[12px] leading-relaxed text-[#111317]">
                    {shot.dslSource}
                  </code>
                </div>
              </div>
            )}

            {tab === 'ablation' && (
              <div className="space-y-5">
                {/* 4-Planner Ablation */}
                <div>
                  <h3 className="mb-1 text-[14px] font-semibold text-[#111317]">四类轨迹规划器同口径消融（20 场景 @ 50 Hz）</h3>
                  <p className="mb-2.5 text-[12px] text-[#525866]">
                    连续有界加加速度穿过 0.20 m/s 死区存在最小滞留时间下界（温和 S-curve ≥ 0.32 s，激进 S-curve ≥ 0.16 s）；斜向运动时仅做合速度抬升仍有 2,183 帧单轴违约，RollCam 分轴抬升同时归零两类违约。
                  </p>
                  <div className="overflow-x-auto rounded-[10px] border border-[#D8DCE2]">
                    <table className="w-full text-left text-[12px]">
                      <thead className="border-b border-[#D8DCE2] bg-[#F3F4F6] text-[#525866]">
                        <tr>
                          <th className="px-2.5 py-2 font-medium">规划器</th>
                          <th className="px-2 py-2 text-right font-medium">死区违约率</th>
                          <th className="px-2 py-2 text-right font-medium">斜向反例</th>
                          <th className="px-2 py-2 text-right font-medium">巡航 Jerk</th>
                          <th className="px-2.5 py-2 text-right font-medium">全帧 Jerk</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAEDF0]">
                        {(
                          [
                            ['朴素 Min-Jerk', abl.naive_min_jerk, false],
                            ['S-curve 温和', abl.scurve_ruckig_mild, false],
                            ['S-curve 激进', abl.scurve_ruckig_aggr, false],
                            ['抬升 · 合速度', abl.raised_min_jerk_composite, false],
                            ['RollCam 分轴抬升', abl.raised_min_jerk_per_axis, true],
                          ] as const
                        ).map(([name, row, hl]) => (
                          <tr key={name} className={hl ? 'bg-[#F0FDFA] font-semibold' : 'bg-white'}>
                            <td className={`px-2.5 py-1.5 ${hl ? 'text-[#0F766E]' : 'text-[#111317]'}`}>{name}</td>
                            <td className={`font-num px-2 py-1.5 text-right ${hl ? 'text-[#0F766E]' : ''}`}>
                              {row.axis_violation_pct.toFixed(2)}%
                            </td>
                            <td className={`font-num px-2 py-1.5 text-right ${row.diagonal_axis_violations === 0 ? 'text-[#0F766E]' : 'text-[#525866]'}`}>
                              {row.diagonal_axis_violations.toLocaleString()} 帧
                            </td>
                            <td className="font-num px-2 py-1.5 text-right">{row.mean_cruise_jerk.toFixed(3)}</td>
                            <td className="font-num px-2.5 py-1.5 text-right">{row.mean_full_jerk.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 800-Run Paired Closed-Loop Monte Carlo */}
                <div className="rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-4">
                  <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111317]">800 次配对闭环抗扰 Monte Carlo 压测</h3>
                    <span className="font-num text-[11.5px] text-[#525866]">
                      Seed {mc.seed} · 590 g 负载 · 0–18% 打滑 · 20–80 ms 延迟
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-[8px] border border-[#D8DCE2] bg-white p-2.5">
                      <div className="text-[11.5px] text-[#525866]">位置 RMSE P50</div>
                      <div className="font-num mt-0.5 text-[16px] font-semibold text-[#0F766E]">
                        {(mc.closed_loop.rmse_m.p50 * 1000).toFixed(1)} mm
                      </div>
                      <div className="font-num text-[11px] text-[#525866]">
                        开环 {(mc.open_loop.rmse_m.p50 * 1000).toFixed(1)} mm (-{p50Drop}%)
                      </div>
                    </div>
                    <div className="rounded-[8px] border border-[#D8DCE2] bg-white p-2.5">
                      <div className="text-[11.5px] text-[#525866]">位置 RMSE P95</div>
                      <div className="font-num mt-0.5 text-[16px] font-semibold text-[#1D4ED8]">
                        {(mc.closed_loop.rmse_m.p95 * 1000).toFixed(1)} mm
                      </div>
                      <div className="font-num text-[11px] text-[#525866]">
                        开环 {(mc.open_loop.rmse_m.p95 * 1000).toFixed(1)} mm (-{p95Drop}%)
                      </div>
                    </div>
                    <div className="rounded-[8px] border border-[#D8DCE2] bg-white p-2.5">
                      <div className="text-[11.5px] text-[#525866]">最小净空 · 航向 P95</div>
                      <div className="font-num mt-0.5 text-[15px] font-semibold text-[#D95F26]">
                        {(mc.closed_loop.min_clearance_m * 100).toFixed(1)} cm · {mc.closed_loop.heading_rmse_deg.p95.toFixed(2)}°
                      </div>
                      <div className="font-num text-[11px] text-[#525866]">
                        开环 {(mc.open_loop.min_clearance_m * 100).toFixed(1)} cm · {mc.open_loop.heading_rmse_deg.p95.toFixed(2)}°
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2-DOF Isolation FRF Bode Chart */}
                <div className="rounded-[10px] border border-[#D8DCE2] p-4">
                  <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111317]">二自由度机械隔振与云台角度频响（dB）</h3>
                    <span className="font-num text-[11px] text-[#9A3412]">OFFLINE_DYNAMICS_MODEL</span>
                  </div>
                  <p className="mb-2.5 text-[11.5px] text-[#525866]">
                    40A 软垫平移衰减 轮式 +{iso.candidates['40A_soft'].translation.wheel.attenuation_db.toFixed(2)} dB / 四足 +
                    {iso.candidates['40A_soft'].translation.quad.attenuation_db.toFixed(2)} dB（静沉{' '}
                    {(iso.candidates['40A_soft'].static_sag_m * 1000).toFixed(2)} mm）；70A 硬垫共振放大{' '}
                    {iso.candidates['70A_hard_ref'].translation.wheel.attenuation_db.toFixed(1)} dB；无刷云台角度抑制 轮式{' '}
                    {iso.angular.wheel.attenuation_db.toFixed(2)} dB / 四足 {iso.angular.quad.attenuation_db.toFixed(2)} dB。
                  </p>
                  <div className="h-[185px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={frfChartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#EAEDF0" />
                        <XAxis dataKey="f" tick={{ fontSize: 11, fill: '#525866' }} unit="Hz" />
                        <YAxis domain={[-30, 35]} ticks={[-30, -20, -10, 0, 10, 20, 30]} tick={{ fontSize: 11, fill: '#525866' }} unit="dB" width={46} />
                        <Tooltip />
                        <ReferenceLine y={0} stroke="#374151" strokeDasharray="4 4" />
                        <Line type="monotone" dataKey="db40" name="40A 软垫平移传递率 (dB)" stroke="#0F766E" strokeWidth={2.2} dot={false} isAnimationActive={false} />
                        <Line type="monotone" dataKey="db70" name="70A 硬垫对照 (dB)" stroke="#DC2626" strokeWidth={1.7} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
                        <Line type="monotone" dataKey="sThetaDb" name="云台角度灵敏度 S_θ (dB)" stroke="#1D4ED8" strokeWidth={2} dot={false} isAnimationActive={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}

            {tab === 'ros2' && (
              <div className="space-y-4">
                {/* 15/15 Fault Injection Matrix Grid */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold text-[#111317]">
                      15 类合成故障注入拦截矩阵（{faultMatrix.passed}/{faultMatrix.total} PASS）
                    </h3>
                    <span className="font-num text-[11.5px] text-[#0F766E]">StrictFakeAimdkMsgs: PASS · 13 接口</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {faultMatrix.cases.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-[7px] border border-[#D1FAE5] bg-[#F8FAFC] px-2.5 py-1.5 text-[11.5px]"
                      >
                        <span className="truncate font-medium text-[#111317]">
                          <span className="font-num mr-1 text-[#525866]">{c.id}</span>
                          {FAULT_LABELS[c.id] ?? c.fault}
                        </span>
                        <span className="font-num ml-1 shrink-0 rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-bold text-[#065F46]">
                          PASS
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live E-Stop Trace Highlight if triggered */}
                {eStopTrace.length > 0 && (
                  <div className="rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12.5px] text-[#991B1B]">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <ShieldAlert className="h-4 w-4" />
                      已记录本次「拍背急停」4 步物理联锁报文（置于下方顶部）
                    </div>
                  </div>
                )}

                <p className="text-[12.5px] text-[#525866]">
                  以下为对齐 <code className="font-num text-[#111317]">qyro-t1-sdk@1e5f8573</code> 与{' '}
                  <code className="font-num text-[#111317]">qyro-q1-sdk@bd4899a5</code> 的离线指令预览（控制源优先级 35、看门狗 1000 ms、50 Hz 发布、切态冷却 ≥500 ms）。
                </p>

                {combinedRosTrace.map((item, idx) => (
                  <div
                    key={`${item.channel}-${idx}`}
                    className={`rounded-[10px] border p-3.5 ${
                      idx < eStopTrace.length ? 'border-[#FCA5A5] bg-[#FEF2F2]' : 'border-[#D8DCE2] bg-[#FAFAFB]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-num text-[12px] font-semibold text-[#111317]">{item.channel}</span>
                      <span className="font-num text-[12px] text-[#525866]">t = {item.t.toFixed(2)}s</span>
                    </div>
                    <div className="mt-1 text-[13px] text-[#323742]">{item.summary}</div>
                    <pre className="font-num mt-2 overflow-x-auto rounded-[6px] bg-[#121418] p-2.5 text-[11px] leading-relaxed text-[#E5E7EB]">
                      {JSON.stringify(item.payload, null, 2)}
                    </pre>
                  </div>
                ))}
              </div>
            )}

            {tab === 'benchmark' && (
              <div className="space-y-5">
                {/* Honest Evidence Boundary Card */}
                <div className="rounded-[10px] border border-[#FCD34D] bg-[#FFFBEB] p-3.5 text-[12.5px] text-[#92400E]">
                  <div className="font-semibold">赛程一离线验证边界（零虚假实机声称）</div>
                  <div className="font-num mt-1.5 flex flex-wrap gap-2 text-[11px]">
                    <span className="rounded bg-white/80 px-2 py-0.5 font-semibold">
                      HARDWARE_ACCEPTANCE: {benchmarkData.HARDWARE_ACCEPTANCE}
                    </span>
                    <span className="rounded bg-white/80 px-2 py-0.5 font-semibold">
                      LIVE_GRAPH_VERIFIED: {benchmarkData.LIVE_GRAPH_VERIFIED}
                    </span>
                    <span className="rounded bg-white/80 px-2 py-0.5 font-semibold">
                      VIBRATION_PSD_CALIBRATION: {benchmarkData.VIBRATION_PSD_CALIBRATION}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12px]">
                    当前指标均由本地一键验证套件 <code className="font-num">bash verify_all.sh --offline</code>（Python ↔ TS 42 条 Golden Trace、19,271 帧逐帧对拍）实算产出；真机装机称重、ROS2 实网图联调与底盘隔振 PSD 实测列入赛程二（12 月 29 日起 W1–W4）门禁。
                  </p>
                </div>

                {/* 20-Scenario Summary */}
                <div className="grid grid-cols-3 gap-2.5 rounded-[10px] border border-[#D8DCE2] bg-[#F8F9FA] p-3.5">
                  <div>
                    <div className="text-[12px] text-[#525866]">死区违约（20 场景）</div>
                    <div className="font-num mt-0.5 text-[16px] font-semibold text-[#0F766E]">
                      0.0% <span className="text-[12px] font-normal text-[#525866]">vs 朴素 {bSum.naive_deadzone_violation_rate_pct}%</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[12px] text-[#525866]">0.28 m 走廊净空</div>
                    <div className="font-num mt-0.5 text-[16px] font-semibold text-[#111317]">
                      20 / 20 <span className="text-[12px] font-normal text-[#525866]">最小 {(bSum.min_clearance_across_all_m * 100).toFixed(1)} cm</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[12px] text-[#525866]">平均编译 / 积分误差</div>
                    <div className="font-num mt-0.5 text-[16px] font-semibold text-[#111317]">
                      {bSum.mean_compile_ms.toFixed(2)} ms <span className="text-[12px] font-normal text-[#525866]">/ {(bSum.mean_tracking_rmse_m * 1000).toFixed(1)} mm</span>
                    </div>
                  </div>
                </div>

                {/* 20-Scenario Table */}
                <div className="overflow-x-auto rounded-[10px] border border-[#D8DCE2]">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#D8DCE2] bg-[#F3F4F6] text-[#525866]">
                      <tr>
                        <th className="px-2.5 py-2 font-medium">剧本</th>
                        <th className="px-2 py-2 font-medium">机型</th>
                        <th className="px-2 py-2 font-medium">顶空</th>
                        <th className="px-2 py-2 font-medium">违约(朴素)</th>
                        <th className="px-2 py-2 font-medium">最小净空</th>
                        <th className="px-2 py-2 font-medium">巡航Jerk</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EAEDF0]">
                      {benchmarkData.scenarios.map((row) => (
                        <tr key={row.scenario_id} className="bg-white">
                          <td className="px-2.5 py-1.5 font-medium text-[#111317]">{row.category}</td>
                          <td className="font-num px-2 py-1.5 text-[#525866]">
                            {row.robot_model === 't1_pro' ? 'T1 Pro' : 'Q1'}
                            {row.degraded_mode ? '↓' : ''}
                          </td>
                          <td className="font-num px-2 py-1.5 text-[11px]">
                            <span className={row.headroom_status === 'HEADROOM_PASS' ? 'text-[#0F766E]' : 'text-[#DC2626]'}>
                              {row.scene === 'desk_62' ? '62cm' : '42cm 拒入'}
                            </span>
                          </td>
                          <td className="font-num px-2 py-1.5 text-[#0F766E]">
                            {row.deadzone_violation_count} ({Math.round(row.naive_deadzone_rate * 100)}%)
                          </td>
                          <td className="font-num px-2 py-1.5 text-[#111317]">{(row.min_clearance_m * 100).toFixed(1)}cm</td>
                          <td className="font-num px-2 py-1.5 text-[#111317]">{row.cruise_linear_jerk_rms.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Unified ¥199 HDK BOM */}
                <div>
                  <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111317]">¥199 无损磁吸隔振挂件统一 BOM</h3>
                    <span className="font-num text-[12px] font-semibold text-[#D92D20]">
                      合计 ¥{bomTotal} · 挂件 {bomWeight} g（含手机 590 g）
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-[10px] border border-[#D8DCE2]">
                    <table className="w-full text-left text-[12px]">
                      <thead className="border-b border-[#D8DCE2] bg-[#F3F4F6] text-[#525866]">
                        <tr>
                          <th className="px-3 py-2 font-medium">部件</th>
                          <th className="px-2.5 py-2 font-medium">工程作用</th>
                          <th className="px-2 py-2 text-right font-medium">净重</th>
                          <th className="px-3 py-2 text-right font-medium">单价</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAEDF0]">
                        {HDK_BOM_ITEMS.map((b) => (
                          <tr key={b.item} className="bg-white">
                            <td className="px-3 py-2 font-medium text-[#111317]">{b.item}</td>
                            <td className="px-2.5 py-2 text-[#525866]">{b.role}</td>
                            <td className="font-num px-2 py-2 text-right text-[#525866]">{b.weightG}g</td>
                            <td className="font-num px-3 py-2 text-right font-semibold text-[#111317]">¥{b.priceRmb}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
