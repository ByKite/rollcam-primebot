import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Toaster, toast } from 'sonner';
import {
  Activity,
  ArrowLeftRight,
  Minimize2,
  OctagonAlert,
  Pause,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
} from 'lucide-react';
import {
  PRESET_SHOTS,
  SDK_MANIFEST,
  SafetyRejectionError,
  compileAndSimulateShot,
  type CompiledShot,
  type RobotModel,
  type RosTraceItem,
  type StudioScene,
} from './engine/rollcamCompiler';
import { RollCamStage, type CameraPreset, type LiveTelemetryHud } from './scene/RollCamStage';

const TelemetrySheet = lazy(() =>
  import('./components/TelemetrySheet').then((m) => ({ default: m.TelemetrySheet })),
);

const CURATED_PRESET_IDS = ['low_dolly', 'orbit_crane', 'under_desk_reveal', 'blocked', 'follow_cut', 'q1'] as const;

function calcPathLengthM(shot: CompiledShot): number {
  let dist = 0;
  for (let i = 1; i < shot.points.length; i += 1) {
    const a = shot.points[i - 1];
    const b = shot.points[i];
    dist += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return dist;
}

function buildEStopTrace(t: number, robotModel: RobotModel, source: '3d_back_tap' | 'toolbar'): RosTraceItem[] {
  const api = SDK_MANIFEST.interfaces;
  const header = { stamp: { sec: Math.floor(t), nanosec: Math.round((t % 1) * 1e9) } };
  const request = { header };
  return [
    {
      t,
      channel: api.TouchState.endpoint,
      kind: 'topic',
      summary:
        source === '3d_back_tap'
          ? `检测到机器人机身拍背急停（${robotModel === 't1_pro' ? 'sensor_id=1 背部' : 'sensor_id=1 头部'}）`
          : '操作台触发拍背等效硬件急停（TouchState 联锁）',
      payload: {
        header: { ...header, frame_id: 'base_link', sequence: 1, meas_stamp: header.stamp },
        sensor_id: 1,
        event_type: SDK_MANIFEST.enums.TouchState.TOUCH_EVENT_SINGLE_CLICK,
      },
    },
    {
      t,
      channel: api.McLocomotionVelocity.endpoint,
      kind: 'topic',
      summary: '下发 2 帧零速确认，立即刹停底盘',
      payload: {
        header: { ...header, frame_id: 'base_link', sequence: 2, meas_stamp: header.stamp },
        source: 'rollcam_director',
        forward_velocity: 0,
        lateral_velocity: 0,
        angular_velocity: 0,
        pitch_velocity: 0,
        level: 0,
      },
    },
    {
      t,
      channel: api.SetExt12vPower.endpoint,
      kind: 'service',
      summary: '切断 XT30 12V 外设口供电（云台安全下电）',
      payload: { request, enable: false },
    },
    {
      t,
      channel: api.LedStripCommand.endpoint,
      kind: 'service',
      summary: '灯带切换至故障红闪警示（LED_DISPLAY_FAULT=11）',
      payload: { request, led_strip_mode: SDK_MANIFEST.enums.LedStripCommand.LED_DISPLAY_FAULT, r: 220, g: 38, b: 38, period: 180 },
    },
  ];
}

export function App() {
  const [robotModel, setRobotModel] = useState<RobotModel>('t1_pro');
  const [sceneVariant, setSceneVariant] = useState<StudioScene>('desk_62');
  const [gimbalEnabled, setGimbalEnabled] = useState<boolean>(true);
  const [activePresetId, setActivePresetId] = useState<string>(PRESET_SHOTS[0].id);
  const [promptInput, setPromptInput] = useState<string>(PRESET_SHOTS[0].prompt);
  const [lastValidPrompt, setLastValidPrompt] = useState<string>(PRESET_SHOTS[0].prompt);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('studio');
  const [eStop, setEStop] = useState<boolean>(false);
  const [eStopTrace, setEStopTrace] = useState<RosTraceItem[]>([]);
  const [deltaBanner, setDeltaBanner] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [sheetOpen, setSheetOpen] = useState<boolean>(false);

  const [compiledShot, setCompiledShot] = useState<CompiledShot>(() =>
    compileAndSimulateShot(PRESET_SHOTS[0].prompt, 't1_pro', true, 'desk_62'),
  );
  const [previousShot, setPreviousShot] = useState<CompiledShot | null>(null);

  const [liveHud, setLiveHud] = useState<LiveTelemetryHud>({
    t: 0,
    heightCm: 54,
    speedMps: 0,
    clearanceCm: 32,
    neckLight: 64,
    focalMm: 28,
    tallyState: 'recording',
    phase: 'dolly_active',
    actionName: 'BIPED_LOCOMOTION_WBC',
    imuRaw: 0.08,
    gimbalRes: 0.011,
    rollDeg: 0,
  });

  const curatedPresets = useMemo(
    () =>
      CURATED_PRESET_IDS.map((id) => PRESET_SHOTS.find((p) => p.id === id)).filter(
        (p): p is (typeof PRESET_SHOTS)[number] => Boolean(p),
      ),
    [],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'f' || e.key === 'F') {
        setFullscreen((v) => !v);
      } else if (e.key === 'Escape' && fullscreen) {
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const runCompile = useCallback(
    (
      nextPrompt: string,
      nextModel: RobotModel,
      nextGimbal: boolean,
      silent = false,
      nextScene: StudioScene = sceneVariant,
      keepGhost = true,
    ): boolean => {
      try {
        const res = compileAndSimulateShot(nextPrompt, nextModel, nextGimbal, nextScene);
        const prevLen = calcPathLengthM(compiledShot);
        const nextLen = calcPathLengthM(res);
        setPreviousShot(keepGhost ? compiledShot : null);
        setCompiledShot(res);
        setRobotModel(nextModel);
        setSceneVariant(nextScene);
        setGimbalEnabled(nextGimbal);
        setLastValidPrompt(nextPrompt.trim());
        setEStop(false);
        setIsPlaying(true);

        if (keepGhost && res.dslSource !== compiledShot.dslSource) {
          const dLen = nextLen - prevLen;
          const sign = dLen >= 0 ? '+' : '';
          setDeltaBanner(
            `已重算轨道（灰虚线为原轨）：轨长 ${nextLen.toFixed(2)} m（${sign}${dLen.toFixed(2)} m）· 时长 ${res.durationS}s · 编译 ${res.compileMs} ms · 0 死区违约`,
          );
        } else {
          setDeltaBanner(null);
        }

        if (!silent) {
          if (res.degradedMode) {
            toast.warning('Q1 探索版诚实降级已生效', { description: res.degradationNotes[0] });
          } else if (res.metrics.headroomStatus === 'HEADROOM_BLOCKED') {
            toast.warning('低桌 42 cm 顶空拒入（HEADROOM_BLOCKED）', {
              description: '门槛 58 cm > 桌底 42 cm，四足自动退守台前 y=1.02 m 仰拍。',
            });
          } else {
            toast.success(`已编译：${res.title}`, {
              description: `${res.durationS}s · 50 Hz 轨控 · 0 死区违约 · ${res.compileMs} ms`,
            });
          }
        }
        return true;
      } catch (err) {
        if (err instanceof SafetyRejectionError) {
          toast.error('运镜口令已安全拦截', { description: err.message });
        } else {
          toast.error('编译失败，请检查运镜描述');
        }
        return false;
      }
    },
    [compiledShot, sceneVariant],
  );

  const handlePresetSelect = (preset: (typeof PRESET_SHOTS)[number]) => {
    setActivePresetId(preset.id);
    setPromptInput(preset.prompt);
    const targetModel = preset.robotModel ?? (preset.id === 'q1' ? 'q1' : 't1_pro');
    runCompile(preset.prompt, targetModel, gimbalEnabled, false, preset.scene, false);
  };

  const handleModelToggle = () => {
    const next: RobotModel = robotModel === 't1_pro' ? 'q1' : 't1_pro';
    const effectivePrompt = promptInput.trim() || lastValidPrompt;
    runCompile(effectivePrompt, next, gimbalEnabled, false, sceneVariant, true);
  };

  const handleSceneToggle = () => {
    const next: StudioScene = sceneVariant === 'desk_62' ? 'desk_42' : 'desk_62';
    const effectivePrompt = promptInput.trim() || lastValidPrompt;
    runCompile(effectivePrompt, robotModel, gimbalEnabled, false, next, true);
  };

  const handleGimbalToggle = () => {
    const next = !gimbalEnabled;
    const effectivePrompt = promptInput.trim() || lastValidPrompt;
    const ok = runCompile(effectivePrompt, robotModel, next, true, sceneVariant, false);
    if (ok) {
      toast(
        next
          ? '已开启 ¥199 三轴云台防抖（2-DOF 离线动力学模型示意）'
          : '已关闭云台防抖（模拟裸机底盘抖动对照）',
      );
    }
  };

  const handleQuickAngleCompare = () => {
    const has120 = /120\s*(?:°|度)/.test(promptInput);
    const has90 = /90\s*(?:°|度)/.test(promptInput);
    let nextPrompt: string;
    if (has120) {
      nextPrompt = promptInput.replace(/120(\s*(?:°|度))/, '90$1');
    } else if (has90) {
      nextPrompt = promptInput.replace(/90(\s*(?:°|度))/, '120$1');
    } else {
      nextPrompt = '低机位推进到咖啡杯，缓升1米环绕90°定格';
    }
    setPromptInput(nextPrompt);
    setActivePresetId('custom');
    runCompile(nextPrompt, robotModel, gimbalEnabled, false, sceneVariant, true);
  };

  const handleTriggerEStop = useCallback(
    (source: '3d_back_tap' | 'toolbar') => {
      if (eStop) return;
      const trace = buildEStopTrace(liveHud.t, robotModel, source);
      setEStop(true);
      setIsPlaying(false);
      setEStopTrace(trace);
      toast.error('拍背急停已触发（TouchState 联锁）', {
        description: '已下发零速确认帧、切断 XT30 12V 外设供电并切故障红闪；需人工点击复位解除。',
      });
    },
    [eStop, liveHud.t, robotModel],
  );

  const handleResetEStop = () => {
    setEStop(false);
    setIsPlaying(true);
    toast.success('已人工复位急停锁止，恢复 XT30 供电与轨迹播放');
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    const ok = runCompile(promptInput, robotModel, gimbalEnabled, false, sceneVariant, true);
    if (ok) setActivePresetId('custom');
  };

  const compareLabel = /90\s*(?:°|度)/.test(promptInput) ? '还原 120°' : '试改 120°→90°';

  return (
    <div className="min-h-screen bg-[#F3F4F6] text-[#111317]">
      <Toaster position="bottom-left" offset={16} duration={2400} richColors closeButton />

      <div
        className={
          fullscreen
            ? 'fixed inset-0 z-30 flex flex-col bg-[#121418] p-3'
            : 'mx-auto flex min-h-screen max-w-[1040px] flex-col justify-start px-4 py-5 sm:justify-center sm:px-6 sm:py-6'
        }
      >
        {/* Clean Architectural Studio Header */}
        <header
          className={`flex flex-wrap items-center justify-between gap-3 ${
            fullscreen ? 'mb-2.5 text-white' : 'mb-3.5'
          }`}
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h1 className="text-[26px] leading-[1.15] font-semibold tracking-[-0.025em] sm:text-[28px]">
              地面跟拍师 RollCam
            </h1>
            <p className={`text-[13.5px] ${fullscreen ? 'text-white/70' : 'text-[#525866]'}`}>
              ¥199 磁吸云台 · 喊一句就运镜的双视口 3D 导演台
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleModelToggle}
              className={`btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[13px] font-medium ${
                fullscreen
                  ? 'border-white/20 bg-white/10 text-white'
                  : 'hover-surface border-[#D8DCE2] bg-white text-[#111317]'
              }`}
              title="切换 T1 Pro 与 Q1 探索版（诚实降级对照）"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 opacity-70" />
              <span className="font-num">{robotModel === 't1_pro' ? 'T1 Pro' : 'Q1 降级'}</span>
            </button>

            <button
              type="button"
              onClick={handleSceneToggle}
              className={`btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[13px] font-medium ${
                sceneVariant === 'desk_42'
                  ? 'border-[#DC2626] bg-[#FEF2F2] text-[#991B1B]'
                  : fullscreen
                    ? 'border-white/20 bg-white/10 text-white'
                    : 'hover-surface border-[#D8DCE2] bg-white text-[#111317]'
              }`}
              title="切换 62cm 桥桌准入与 42cm 矮桌拒入场景"
            >
              <span className="font-num">{sceneVariant === 'desk_62' ? '桌底 62cm' : '矮桌 42cm'}</span>
            </button>

            <button
              type="button"
              onClick={handleGimbalToggle}
              className={`btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[13px] font-medium ${
                gimbalEnabled
                  ? fullscreen
                    ? 'border-white/25 bg-white text-[#111317]'
                    : 'border-[#111317] bg-[#111317] text-white'
                  : fullscreen
                    ? 'border-white/20 bg-white/10 text-white'
                    : 'hover-surface border-[#D8DCE2] bg-white text-[#111317]'
              }`}
            >
              {gimbalEnabled ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldOff className="h-3.5 w-3.5" />}
              <span>{gimbalEnabled ? '云台：开' : '云台：关'}</span>
            </button>

            {eStop ? (
              <button
                type="button"
                onClick={handleResetEStop}
                className="btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#0F766E] bg-[#0F766E] px-3 text-[13px] font-medium text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>人工复位</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleTriggerEStop('toolbar')}
                className="btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] px-3 text-[13px] font-medium text-[#B91C1C]"
                title="模拟 TouchState 拍背硬件急停与 XT30 断电"
              >
                <OctagonAlert className="h-3.5 w-3.5" />
                <span>拍背急停</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              className={`btn-tactile flex h-9 cursor-pointer items-center gap-1.5 rounded-[8px] border px-3 text-[13px] font-medium ${
                fullscreen
                  ? 'border-white/20 bg-white/10 text-white'
                  : 'hover-surface border-[#D8DCE2] bg-white text-[#111317]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>工程遥测</span>
            </button>

            {fullscreen && (
              <button
                type="button"
                onClick={() => setFullscreen(false)}
                aria-label="退出全屏舞台"
                className="btn-tactile flex h-9 w-9 cursor-pointer items-center justify-center rounded-[8px] border border-white/20 bg-white/10 text-white"
              >
                <Minimize2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>

        {/* Primary Hero: Single-WebGL Dual-Viewport 3D Studio + Live 16:9 Smartphone Monitor */}
        <main className={fullscreen ? 'relative flex-1 min-h-0' : ''}>
          <RollCamStage
            shot={compiledShot}
            previousShot={previousShot}
            robotModel={robotModel}
            sceneVariant={sceneVariant}
            gimbalEnabled={gimbalEnabled}
            isPlaying={isPlaying}
            eStop={eStop}
            fullscreen={fullscreen}
            cameraPreset={cameraPreset}
            onCameraPresetChange={setCameraPreset}
            onTriggerEStop={handleTriggerEStop}
            onHudUpdate={setLiveHud}
          />

          {/* Compact floating playback control in fullscreen */}
          {fullscreen && (
            <div className="absolute bottom-4 left-4 z-20 flex items-center gap-2 rounded-[9px] bg-[#121418]/82 px-3 py-2 text-[13px] text-white backdrop-blur-sm">
              <button
                type="button"
                onClick={() => (eStop ? handleResetEStop() : setIsPlaying((p) => !p))}
                className="btn-tactile flex cursor-pointer items-center gap-1.5 rounded-[6px] bg-white px-2.5 py-1 font-medium text-[#111317]"
              >
                {eStop ? <RotateCcw className="h-3.5 w-3.5" /> : isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{eStop ? '复位' : isPlaying ? '暂停' : '播放'}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickAngleCompare}
                className="btn-tactile flex cursor-pointer items-center gap-1 rounded-[6px] border border-white/25 bg-white/10 px-2.5 py-1 font-medium text-white"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>{compareLabel}</span>
              </button>
            </div>
          )}
        </main>

        {/* Sleek Single-Row Bottom Director Command Dock */}
        {!fullscreen && (
          <section
            aria-label="运镜导演指令条"
            className="mt-3.5 rounded-[12px] border border-[#D8DCE2] bg-white px-3.5 py-3 shadow-[0_2px_10px_rgba(17,19,23,0.03)]"
          >
            <form onSubmit={handleFormSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <select
                aria-label="选择运镜剧本"
                value={activePresetId}
                onChange={(e) => {
                  const found = curatedPresets.find((p) => p.id === e.target.value);
                  if (found) handlePresetSelect(found);
                }}
                className="h-10 w-full shrink-0 cursor-pointer rounded-[8px] border border-[#D8DCE2] bg-[#F8F9FA] px-3 text-[13.5px] font-medium text-[#111317] focus:border-[#111317] focus:bg-white focus:outline-none sm:w-[156px]"
              >
                {curatedPresets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    剧本：{preset.label}
                  </option>
                ))}
                {activePresetId === 'custom' && <option value="custom">剧本：自定义口令</option>}
              </select>

              <input
                type="text"
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                placeholder="输入自然语言运镜口令，例如：低机位推进到咖啡杯，缓升1米环绕90°定格"
                aria-label="自然语言运镜口令"
                className="h-10 w-full min-w-0 flex-1 rounded-[8px] border border-[#D8DCE2] bg-[#F8F9FA] px-3.5 text-[14px] text-[#111317] placeholder:text-[#7A8190] focus:border-[#111317] focus:bg-white focus:outline-none"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleQuickAngleCompare}
                  className="btn-tactile hover-amber flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] bg-[#D95F26] px-3.5 text-[13.5px] font-medium text-white"
                  title="把环绕角度从 120° 改到 90° 并同屏保留原轨虚线对照"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  <span className="font-num">{compareLabel}</span>
                </button>
                <button
                  type="submit"
                  className="btn-tactile hover-tally flex h-10 flex-1 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] bg-[#D92D20] px-4 text-[13.5px] font-medium text-white sm:flex-none"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>编译运镜</span>
                </button>
                <button
                  type="button"
                  onClick={() => (eStop ? handleResetEStop() : setIsPlaying((p) => !p))}
                  className="btn-tactile hover-surface flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[#D8DCE2] bg-[#F3F4F6] px-3.5 text-[13.5px] font-medium text-[#111317]"
                >
                  {eStop ? <RotateCcw className="h-3.5 w-3.5" /> : isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  <span>{eStop ? '复位' : isPlaying ? '暂停' : '播放'}</span>
                </button>
              </div>
            </form>

            {deltaBanner && (
              <div className="font-num mt-2.5 flex items-center justify-between rounded-[7px] border border-[#FED7AA] bg-[#FFF7ED] px-3 py-1.5 text-[12px] text-[#9A3412]">
                <span>{deltaBanner}</span>
                <button
                  type="button"
                  onClick={() => setDeltaBanner(null)}
                  className="ml-2 cursor-pointer text-[11px] underline opacity-75 hover:opacity-100"
                >
                  隐藏
                </button>
              </div>
            )}
          </section>
        )}
      </div>

      {/* L2 Progressive Disclosure Engineering Drawer */}
      {sheetOpen && (
        <Suspense fallback={null}>
          <TelemetrySheet open={sheetOpen} onOpenChange={setSheetOpen} shot={compiledShot} eStopTrace={eStopTrace} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
