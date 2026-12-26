import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Download,
  FlipHorizontal2,
  Headphones,
  Info,
  ListVideo,
  Moon,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type {
  AspectMode,
  ColorGradingSettings,
  EqGains10,
  FrameSmoothMode,
  FrameSmoothSettings,
  HdrMode,
  HdrSettings,
  LoopMode,
  MediaItem,
  ResolvedPerformanceTier,
  SubtitleBg,
  SubtitleColor,
  SubtitleCue,
  SubtitleSize,
  SubtitleStyle,
  TimelineBookmark,
} from '../types/player';
import { EQ_LABELS, EQ_PRESETS } from '../utils/audioEngine';
import { probeVideoCodecs } from '../utils/codecSupport';
import type { SmootherTelemetry } from '../utils/frameSmoother';
import { formatBytes, formatTime } from '../utils/subtitleParser';

export type InspectorTab = 'hdr' | 'motion' | 'subtitles' | 'audio' | 'video' | 'playlist' | 'info';

interface PlayerInspectorDrawerProps {
  open: boolean;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  currentItem: MediaItem;
  playlist: MediaItem[];
  loopMode: LoopMode;
  onChangeLoopMode: (mode: LoopMode) => void;
  onSelectItem: (item: MediaItem) => void;
  performanceTier: ResolvedPerformanceTier;
  engineLabel: string;
  // HDR Enhancement
  hdr: HdrSettings;
  onChangeHdr: (patch: Partial<HdrSettings>) => void;
  onSelectHdrPreset: (mode: HdrMode) => void;
  // Motion / Frame Generation
  frameSmooth: FrameSmoothSettings;
  onChangeFrameSmooth: (patch: Partial<FrameSmoothSettings>) => void;
  smootherTelemetry: SmootherTelemetry;
  // Subtitles
  subtitlesEnabled: boolean;
  onToggleSubtitles: () => void;
  subtitleLabel: string;
  subtitleCues: SubtitleCue[];
  subtitleOffsetMs: number;
  onAdjustOffset: (delta: number) => void;
  onResetOffset: () => void;
  onLoadSubtitleFile: (file: File) => void;
  onExportSubtitles: () => void;
  onClearSubtitles: () => void;
  subtitleStyle: SubtitleStyle;
  onChangeSubtitleStyle: (patch: Partial<SubtitleStyle>) => void;
  dialogueLock: boolean;
  onToggleDialogueLock: () => void;
  // Audio Pro (10-band EQ + Night Mode + Dialogue + Delay + Bass)
  eqAvailable: boolean;
  eqGains: EqGains10;
  eqPresetId: string;
  onSelectEqPreset: (presetId: string) => void;
  onChangeEqBand: (index: number, db: number) => void;
  bassBoost: number;
  onChangeBassBoost: (db: number) => void;
  nightMode: boolean;
  onToggleNightMode: () => void;
  dialogueClarity: boolean;
  onToggleDialogueClarity: () => void;
  audioDelayMs: number;
  onChangeAudioDelayMs: (ms: number) => void;
  volumeBoost: number;
  onChangeVolumeBoost: (value: number) => void;
  stereoPan: number;
  onChangeStereoPan: (value: number) => void;
  monoAudio: boolean;
  onToggleMono: () => void;
  audioOnly: boolean;
  onToggleAudioOnly: () => void;
  externalAudioName: string | null;
  onLoadExternalAudio: (file: File) => void;
  onClearExternalAudio: () => void;
  detectedAudioSummary: string | null;
  // Video & Color
  aspectMode: AspectMode;
  onChangeAspect: (mode: AspectMode) => void;
  zoom: number;
  onChangeZoom: (z: number) => void;
  rotation: number;
  onRotateCw: () => void;
  mirrored: boolean;
  onToggleMirror: () => void;
  colorGrading: ColorGradingSettings;
  onChangeColor: (patch: Partial<ColorGradingSettings>) => void;
  onResetColor: () => void;
  playbackRate: number;
  onChangeSpeed: (rate: number) => void;
  onStepFrame: (dir: -1 | 1) => void;
  loopA: number | null;
  loopB: number | null;
  onSetLoopA: () => void;
  onSetLoopB: () => void;
  onClearLoop: () => void;
  // Sleep Timer
  sleepRemainingSec: number | null;
  sleepEndOfVideo: boolean;
  onSetSleepTimer: (minutes: number | 'end' | null) => void;
  // Bookmarks
  bookmarks: TimelineBookmark[];
  onAddBookmark: (label: string) => void;
  onJumpBookmark: (time: number) => void;
  onRemoveBookmark: (id: string) => void;
  // Info
  videoMeta: {
    width: number;
    height: number;
    duration: number;
    droppedFrames: number;
    totalFrames: number;
    bufferedSeconds: number;
  };
}

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3, 4];
const ASPECT_OPTIONS: Array<{ id: AspectMode; label: string }> = [
  { id: 'fit', label: 'Fit' },
  { id: 'fill', label: 'Fill' },
  { id: 'stretch', label: 'Stretch' },
  { id: '16:9', label: '16:9' },
  { id: '4:3', label: '4:3' },
  { id: '21:9', label: '21:9' },
];

const COLOR_PRESETS: Array<{ label: string; values: ColorGradingSettings }> = [
  { label: 'Standard', values: { brightness: 1, contrast: 1, saturation: 1, hue: 0, warmth: 0, sharpness: 0 } },
  { label: 'Cinema', values: { brightness: 0.96, contrast: 1.14, saturation: 1.08, hue: 0, warmth: 8, sharpness: 12 } },
  { label: 'Vivid', values: { brightness: 1.04, contrast: 1.18, saturation: 1.35, hue: 0, warmth: 0, sharpness: 15 } },
  { label: 'Night', values: { brightness: 0.85, contrast: 1.0, saturation: 0.85, hue: 0, warmth: 38, sharpness: 0 } },
  { label: 'SD Boost', values: { brightness: 1.02, contrast: 1.12, saturation: 1.15, hue: 0, warmth: 0, sharpness: 35 } },
  { label: 'B&W', values: { brightness: 1.02, contrast: 1.2, saturation: 0, hue: 0, warmth: 0, sharpness: 10 } },
];

export function PlayerInspectorDrawer(props: PlayerInspectorDrawerProps) {
  const subInputRef = useRef<HTMLInputElement>(null);
  const extAudioInputRef = useRef<HTMLInputElement>(null);
  const [bookmarkInput, setBookmarkInput] = useState('');
  const codecs = useMemo(() => (props.open && props.activeTab === 'info' ? probeVideoCodecs() : []), [props.open, props.activeTab]);

  if (!props.open) return null;

  const tabs: Array<{ id: InspectorTab; label: string; icon: typeof Subtitles }> = [
    { id: 'hdr', label: 'HDR', icon: Sparkles },
    { id: 'motion', label: 'FPS', icon: Sparkles },
    { id: 'audio', label: 'Sound', icon: Volume2 },
    { id: 'subtitles', label: 'Subs', icon: Subtitles },
    { id: 'video', label: 'Pro', icon: SlidersHorizontal },
    { id: 'playlist', label: 'Queue', icon: ListVideo },
    { id: 'info', label: 'Info', icon: Info },
  ];

  return (
    <aside
      aria-label="Player controls panel"
      className="mx-drawer-in w-full lg:w-[372px] shrink-0 bg-[#121721] border-t lg:border-t-0 lg:border-l border-white/10 flex flex-col max-h-[56vh] lg:max-h-full overflow-hidden z-40"
    >
      <div className="flex items-center justify-between border-b border-white/10 px-2 py-1.5 shrink-0">
        <div className="flex items-center gap-0.5 overflow-x-auto" role="tablist">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = props.activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => props.onTabChange(tab.id)}
                className={`mx-press inline-flex items-center gap-1 px-2 py-2 text-[12px] font-medium rounded-sm whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-[#2196F3]/20 text-[#2196F3]' : 'text-[#8E9BAE] hover:text-white hover:bg-white/5'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={props.onClose}
          aria-label="Close panel"
          className="mx-press w-8 h-8 flex items-center justify-center text-[#8E9BAE] hover:text-white hover:bg-white/10 rounded-sm shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-[13px] mx-fade-in">
        {props.activeTab === 'hdr' && (
          <>
            <div>
              <p className="font-medium text-white text-[14px]">HDR Video Enhancement</p>
              <p className="text-[12px] text-[#8E9BAE] mt-1 leading-relaxed">
                Real-time S-curve shadow lift, highlight roll-off, vibrance, and clarity.
                {props.performanceTier === 'lite' && ' Lite mode active — using lightweight GPU filters for smooth playback.'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'off', label: 'Off (SDR)', sub: 'Original video' },
                  { id: 'hdr10plus', label: 'HDR10+ Dynamic', sub: 'Balanced depth' },
                  { id: 'dolbyvivid', label: 'Dolby Vivid', sub: 'Punchy contrast' },
                  { id: 'shadowdetail', label: 'Shadow Detail', sub: 'Bright dark scenes' },
                ] as Array<{ id: HdrMode; label: string; sub: string }>
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => props.onSelectHdrPreset(preset.id)}
                  className={`mx-press p-3 rounded-md border text-left transition-colors cursor-pointer ${
                    props.hdr.mode === preset.id
                      ? 'bg-[#2196F3]/18 border-[#2196F3] text-white'
                      : 'bg-[#0A0D12] border-white/10 text-[#D0D7E2] hover:border-white/25'
                  }`}
                >
                  <p className="text-[12px] font-semibold">{preset.label}</p>
                  <p className="text-[11px] text-[#8E9BAE] mt-0.5">{preset.sub}</p>
                </button>
              ))}
            </div>

            <label className="flex items-center justify-between gap-3 p-3 bg-[#0A0D12] border border-white/10 rounded-md cursor-pointer">
              <div>
                <p className="text-[13px] font-medium text-white">Before / After Split Compare</p>
                <p className="text-[11px] text-[#8E9BAE]">Drag divider across video (SDR vs HDR)</p>
              </div>
              <input
                type="checkbox"
                disabled={props.hdr.mode === 'off'}
                checked={props.hdr.compareSplit}
                onChange={(e) => props.onChangeHdr({ compareSplit: e.target.checked })}
                className="w-4 h-4 accent-[#2196F3] cursor-pointer disabled:opacity-40"
              />
            </label>

            <div className="space-y-3 pt-2 border-t border-white/10">
              {(
                [
                  { key: 'intensity', label: 'HDR Intensity' },
                  { key: 'shadowLift', label: 'Shadow Lift' },
                  { key: 'highlights', label: 'Highlight Roll-off' },
                  { key: 'vibrance', label: 'Color Vibrance' },
                  { key: 'clarity', label: 'Micro-Contrast' },
                ] as const
              ).map((slider) => (
                <div key={slider.key} className="space-y-1">
                  <div className="flex justify-between text-[12px]">
                    <span className="text-[#8E9BAE]">{slider.label}</span>
                    <span className="font-mono tabular-nums text-white">{props.hdr[slider.key]}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={props.hdr[slider.key]}
                    onChange={(e) =>
                      props.onChangeHdr({
                        mode: props.hdr.mode === 'off' ? 'custom' : props.hdr.mode,
                        [slider.key]: Number(e.target.value),
                      })
                    }
                    className="w-full mx-slider"
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {props.activeTab === 'motion' && (
          <>
            <div>
              <p className="font-medium text-white text-[14px]">30 → 60 FPS Frame Smoothing</p>
              <p className="text-[12px] text-[#8E9BAE] mt-1 leading-relaxed">
                Smooths 15/24/30 fps clips up to 60–120 Hz while guarding against ghosting, cuts, and lag on older devices.
              </p>
            </div>

            {props.smootherTelemetry.blockedByCors && (
              <div className="p-3 bg-amber-500/12 border border-amber-500/30 rounded-md text-[12px] text-amber-200 leading-relaxed">
                This remote stream blocks frame reading (CORS). Local videos support full 30 → 60 FPS smoothing.
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'off', label: 'Off (Native)', sub: 'Original FPS' },
                  { id: 'smooth30to60', label: '30 → 60 FPS', sub: 'Clean & stable' },
                  { id: 'smooth60', label: '60 FPS Smooth', sub: 'Balanced pans' },
                  { id: 'ultra120', label: '120 FPS Ultra', sub: 'Max display Hz' },
                  { id: 'dejudder', label: 'De-Judder Sharp', sub: 'Light + crisp' },
                ] as Array<{ id: FrameSmoothMode; label: string; sub: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => props.onChangeFrameSmooth({ mode: m.id })}
                  className={`mx-press p-3 rounded-md border text-left transition-colors cursor-pointer ${
                    props.frameSmooth.mode === m.id
                      ? 'bg-[#2196F3]/18 border-[#2196F3] text-white'
                      : 'bg-[#0A0D12] border-white/10 text-[#D0D7E2] hover:border-white/25'
                  }`}
                >
                  <p className="text-[12px] font-semibold">{m.label}</p>
                  <p className="text-[11px] text-[#8E9BAE] mt-0.5">{m.sub}</p>
                </button>
              ))}
            </div>

            <div className="p-3 bg-[#0A0D12] border border-white/10 rounded-md grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="text-[10px] text-[#8E9BAE]">Source</p>
                <p className="font-mono tabular-nums text-[16px] font-medium text-white mt-0.5">
                  {props.frameSmooth.mode === 'off' ? '—' : `${props.smootherTelemetry.sourceFps}`}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-[#8E9BAE]">Output</p>
                <p className="font-mono tabular-nums text-[16px] font-medium text-[#2196F3] mt-0.5">
                  {props.frameSmooth.mode === 'off' ? '—' : `${props.smootherTelemetry.outputFps} fps`}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-[#8E9BAE]">Frame time</p>
                <p className="font-mono tabular-nums text-[16px] font-medium text-white mt-0.5">
                  {props.frameSmooth.mode === 'off' ? '—' : `${props.smootherTelemetry.renderMs}ms`}
                </p>
              </div>
            </div>

            {props.frameSmooth.mode !== 'off' && (
              <p className="text-[11px] text-[#8E9BAE] tabular-nums">
                Buffer: <span className="font-mono text-white">{props.smootherTelemetry.renderWidth}px</span>
                {' · '}Tier: <span className="font-mono text-white capitalize">{props.performanceTier}</span>
                {' · '}
                {props.smootherTelemetry.isSceneCut
                  ? 'Scene cut — sharp'
                  : props.smootherTelemetry.antiGhostActive
                    ? 'Ghost guard active'
                    : 'Smooth'}
              </p>
            )}

            <div className="space-y-2">
              <div className="flex justify-between text-[12px]">
                <span className="text-[#8E9BAE]">Smoothing Strength</span>
                <span className="font-mono tabular-nums text-white">{props.frameSmooth.strength}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={props.frameSmooth.strength}
                disabled={props.frameSmooth.mode === 'off'}
                onChange={(e) => props.onChangeFrameSmooth({ strength: Number(e.target.value) })}
                className="w-full mx-slider disabled:opacity-40"
              />
            </div>

            <div className="space-y-3 pt-2 border-t border-white/10">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-[13px] font-medium text-white">Anti-Ghosting Motion Guard</p>
                  <p className="text-[11px] text-[#8E9BAE]">Prevents double edges in fast scenes</p>
                </div>
                <input
                  type="checkbox"
                  checked={props.frameSmooth.antiGhosting}
                  onChange={(e) => props.onChangeFrameSmooth({ antiGhosting: e.target.checked })}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-[13px] font-medium text-white">Adaptive Scene-Cut Guard</p>
                  <p className="text-[11px] text-[#8E9BAE]">Keeps hard camera cuts crisp</p>
                </div>
                <input
                  type="checkbox"
                  checked={props.frameSmooth.sceneCutGuard}
                  onChange={(e) => props.onChangeFrameSmooth({ sceneCutGuard: e.target.checked })}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-[13px] font-medium text-white">Auto-Scale Resolution</p>
                  <p className="text-[11px] text-[#8E9BAE]">Zero stutter on low-end phones</p>
                </div>
                <input
                  type="checkbox"
                  checked={props.frameSmooth.autoScale}
                  onChange={(e) => props.onChangeFrameSmooth({ autoScale: e.target.checked })}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>
            </div>
          </>
        )}

        {props.activeTab === 'audio' && (
          <>
            {!props.eqAvailable && (
              <div className="p-3 bg-white/6 border border-white/10 rounded-md text-[12px] text-[#8E9BAE]">
                Studio 10-band EQ, Night Mode compressor, Bass Boost, lip-sync delay, and 300% boost run automatically on local files from your device.
              </div>
            )}

            {props.detectedAudioSummary && (
              <div className="p-2.5 bg-[#0A0D12] border border-white/10 rounded-md text-[12px] text-[#D0D7E2]">
                <span className="text-[#8E9BAE]">Detected audio track: </span>
                <span className="font-mono text-white">{props.detectedAudioSummary}</span>
              </div>
            )}

            <div className="flex gap-2">
              <input
                ref={extAudioInputRef}
                type="file"
                accept="audio/*,.mp3,.m4a,.aac,.ogg,.wav,.flac,.opus"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) props.onLoadExternalAudio(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => extAudioInputRef.current?.click()}
                className="mx-press flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-white/8 hover:bg-white/14 text-white text-[12px] font-medium rounded-md cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                {props.externalAudioName ? `Audio: ${props.externalAudioName}` : 'Load Audio Track (.mp3/.m4a)'}
              </button>
              {props.externalAudioName && (
                <button
                  type="button"
                  onClick={props.onClearExternalAudio}
                  aria-label="Remove external audio"
                  className="mx-press px-2.5 py-2 bg-white/8 hover:bg-red-500/20 text-[#8E9BAE] hover:text-red-300 rounded-md cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={props.onToggleAudioOnly}
              className={`mx-press w-full py-2.5 px-3 rounded-md border flex items-center justify-center gap-2 text-[13px] font-medium cursor-pointer ${
                props.audioOnly
                  ? 'bg-[#2196F3]/20 border-[#2196F3] text-white'
                  : 'bg-[#0A0D12] border-white/12 text-[#D0D7E2] hover:border-white/25'
              }`}
            >
              <Headphones className="w-4 h-4" aria-hidden="true" />
              {props.audioOnly ? 'Exit Audio-Only Mode' : 'Play as Audio Only'}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!props.eqAvailable}
                onClick={props.onToggleNightMode}
                className={`mx-press p-2.5 rounded-md border text-left cursor-pointer disabled:opacity-40 ${
                  props.nightMode
                    ? 'bg-[#2196F3]/20 border-[#2196F3] text-white'
                    : 'bg-[#0A0D12] border-white/10 text-[#D0D7E2]'
                }`}
              >
                <p className="text-[12px] font-semibold">Night Mode</p>
                <p className="text-[10px] text-[#8E9BAE] mt-0.5">Auto volume leveler</p>
              </button>
              <button
                type="button"
                disabled={!props.eqAvailable}
                onClick={props.onToggleDialogueClarity}
                className={`mx-press p-2.5 rounded-md border text-left cursor-pointer disabled:opacity-40 ${
                  props.dialogueClarity
                    ? 'bg-[#2196F3]/20 border-[#2196F3] text-white'
                    : 'bg-[#0A0D12] border-white/10 text-[#D0D7E2]'
                }`}
              >
                <p className="text-[12px] font-semibold">Dialogue Clarity</p>
                <p className="text-[10px] text-[#8E9BAE] mt-0.5">Boost voices &amp; cut hum</p>
              </button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <span className="font-medium text-white">Software Boost + Limiter</span>
                  <span className="font-mono tabular-nums text-[12px] text-[#2196F3]">{Math.round(props.volumeBoost * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={3}
                  step={0.05}
                  value={props.volumeBoost}
                  disabled={!props.eqAvailable}
                  onChange={(e) => props.onChangeVolumeBoost(Number(e.target.value))}
                  className="w-full mx-slider disabled:opacity-40"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[12px]">
                  <span className="text-[#8E9BAE]">Bass Boost (80 Hz Shelf)</span>
                  <span className="font-mono tabular-nums text-white">+{props.bassBoost} dB</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={0.5}
                  value={props.bassBoost}
                  disabled={!props.eqAvailable}
                  onChange={(e) => props.onChangeBassBoost(Number(e.target.value))}
                  className="w-full mx-slider disabled:opacity-40"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[12px]">
                  <span className="text-[#8E9BAE]">Audio Lip-Sync Delay</span>
                  <span className="font-mono tabular-nums text-white">{props.audioDelayMs} ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={500}
                  step={10}
                  value={props.audioDelayMs}
                  disabled={!props.eqAvailable}
                  onChange={(e) => props.onChangeAudioDelayMs(Number(e.target.value))}
                  className="w-full mx-slider disabled:opacity-40"
                />
              </div>
            </div>

            <div className="space-y-2 pt-3 border-t border-white/10">
              <div className="flex justify-between text-[12px]">
                <span className="text-[#8E9BAE]">Stereo Balance (L / R)</span>
                <span className="font-mono tabular-nums text-white">
                  {props.stereoPan === 0 ? 'Center' : props.stereoPan < 0 ? `L ${Math.round(-props.stereoPan * 100)}%` : `R ${Math.round(props.stereoPan * 100)}%`}
                </span>
              </div>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={props.stereoPan}
                disabled={!props.eqAvailable}
                onChange={(e) => props.onChangeStereoPan(Number(e.target.value))}
                className="w-full mx-slider disabled:opacity-40"
              />
              <label className="flex items-center justify-between pt-1 cursor-pointer">
                <span className="text-[12px] text-[#8E9BAE]">Downmix to Mono</span>
                <input
                  type="checkbox"
                  checked={props.monoAudio}
                  disabled={!props.eqAvailable}
                  onChange={props.onToggleMono}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2.5">
              <span className="block font-medium text-white">10-Band Studio Equalizer</span>
              <div className="flex flex-wrap gap-1.5">
                {EQ_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={!props.eqAvailable}
                    onClick={() => props.onSelectEqPreset(p.id)}
                    className={`mx-press px-2.5 py-1 text-[11px] rounded-sm cursor-pointer disabled:opacity-40 ${
                      props.eqPresetId === p.id ? 'bg-[#2196F3] text-white font-medium' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5 pt-2">
                {EQ_LABELS.map((label, idx) => (
                  <div key={label} className="grid grid-cols-12 items-center gap-2">
                    <span className="col-span-2 text-[11px] font-mono text-[#8E9BAE]">{label}</span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={props.eqGains[idx]}
                      disabled={!props.eqAvailable}
                      onChange={(e) => props.onChangeEqBand(idx, Number(e.target.value))}
                      className="col-span-8 mx-slider disabled:opacity-40"
                    />
                    <span className="col-span-2 text-right text-[11px] font-mono tabular-nums text-white">
                      {props.eqGains[idx] > 0 ? `+${props.eqGains[idx]}` : props.eqGains[idx]}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {props.activeTab === 'subtitles' && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-white">Subtitles</p>
                <p className="text-[12px] text-[#8E9BAE] truncate max-w-[190px]">
                  {props.subtitleCues.length > 0
                    ? `${props.subtitleLabel} (${props.subtitleCues.length})`
                    : 'No file loaded'}
                </p>
              </div>
              <button
                type="button"
                onClick={props.onToggleSubtitles}
                disabled={props.subtitleCues.length === 0}
                className={`mx-press px-3 py-1.5 text-[12px] font-medium rounded-sm cursor-pointer disabled:opacity-40 ${
                  props.subtitlesEnabled && props.subtitleCues.length > 0
                    ? 'bg-[#2196F3] text-white'
                    : 'bg-white/10 text-white'
                }`}
              >
                {props.subtitlesEnabled && props.subtitleCues.length > 0 ? 'On' : 'Off'}
              </button>
            </div>

            <div className="flex gap-2">
              <input
                ref={subInputRef}
                type="file"
                accept=".srt,.vtt,.ass,.ssa,.sub,text/vtt,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) props.onLoadSubtitleFile(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => subInputRef.current?.click()}
                className="mx-press flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 bg-[#2196F3] hover:bg-[#1976D2] text-white rounded-sm font-medium cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Load SRT / VTT / ASS
              </button>
              {props.subtitleCues.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={props.onExportSubtitles}
                    title="Download synced SRT"
                    aria-label="Download synced SRT"
                    className="mx-press px-2.5 py-2 bg-white/10 hover:bg-white/15 text-white rounded-sm cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={props.onClearSubtitles}
                    aria-label="Clear subtitles"
                    className="mx-press px-2.5 py-2 bg-white/10 hover:bg-red-500/20 text-[#8E9BAE] hover:text-red-300 rounded-sm cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>

            <div className="pt-4 border-t border-white/10 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">Timing Sync</span>
                <span className="font-mono tabular-nums text-[12px] text-[#2196F3]">
                  {props.subtitleOffsetMs >= 0 ? `+${props.subtitleOffsetMs}` : props.subtitleOffsetMs} ms
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[-500, -50, 50, 500].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => props.onAdjustOffset(d)}
                    className="mx-press py-1.5 bg-white/8 hover:bg-white/15 text-white rounded-sm font-mono tabular-nums text-[11px] cursor-pointer inline-flex items-center justify-center"
                  >
                    {d < 0 && <ChevronLeft className="w-3 h-3" aria-hidden="true" />}
                    {d > 0 ? `+${d}` : d}
                    {d > 0 && <ChevronRight className="w-3 h-3" aria-hidden="true" />}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={props.onToggleDialogueLock}
                  disabled={props.subtitleCues.length === 0}
                  className={`mx-press flex-1 py-2 text-[12px] font-medium rounded-sm border cursor-pointer disabled:opacity-40 ${
                    props.dialogueLock
                      ? 'bg-[#2196F3]/20 border-[#2196F3] text-white'
                      : 'border-white/12 text-white hover:bg-white/8'
                  }`}
                >
                  {props.dialogueLock ? 'Looping current line' : 'Dialogue-Lock loop'}
                </button>
                <button
                  type="button"
                  onClick={props.onResetOffset}
                  aria-label="Reset sync"
                  className="mx-press px-3 py-2 border border-white/12 text-[#8E9BAE] hover:text-white rounded-sm cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="pt-4 border-t border-white/10 space-y-3">
              <p className="font-medium text-white">Style</p>
              <div className="grid grid-cols-4 gap-1">
                {(['sm', 'md', 'lg', 'xl'] as SubtitleSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => props.onChangeSubtitleStyle({ size: sz })}
                    className={`py-1.5 uppercase text-[11px] font-medium rounded-sm cursor-pointer ${
                      props.subtitleStyle.size === sz ? 'bg-[#2196F3] text-white' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(['white', 'yellow', 'cyan'] as SubtitleColor[]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => props.onChangeSubtitleStyle({ color: c })}
                    className={`py-1.5 capitalize text-[12px] font-medium rounded-sm cursor-pointer ${
                      props.subtitleStyle.color === c ? 'bg-[#2196F3] text-white' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'none', label: 'Shadow' },
                    { id: 'translucent', label: 'Box' },
                    { id: 'solid', label: 'Solid' },
                  ] as Array<{ id: SubtitleBg; label: string }>
                ).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => props.onChangeSubtitleStyle({ bg: b.id })}
                    className={`py-1.5 text-[12px] font-medium rounded-sm cursor-pointer ${
                      props.subtitleStyle.bg === b.id ? 'bg-[#2196F3] text-white' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {props.activeTab === 'video' && (
          <>
            <div className="space-y-2">
              <div className="flex justify-between">
                <span className="font-medium text-white">Speed</span>
                <span className="font-mono tabular-nums text-[#2196F3]">{props.playbackRate.toFixed(2).replace(/\.00$/, '')}x</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {SPEED_OPTIONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => props.onChangeSpeed(r)}
                    className={`mx-press py-1.5 text-[11px] font-mono rounded-sm cursor-pointer ${
                      props.playbackRate === r ? 'bg-[#2196F3] text-white font-medium' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => props.onStepFrame(-1)}
                  className="mx-press py-1.5 bg-white/8 hover:bg-white/15 text-white rounded-sm text-[12px] cursor-pointer"
                >
                  −1 Frame
                </button>
                <button
                  type="button"
                  onClick={() => props.onStepFrame(1)}
                  className="mx-press py-1.5 bg-white/8 hover:bg-white/15 text-white rounded-sm text-[12px] cursor-pointer"
                >
                  +1 Frame
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2">
              <span className="block font-medium text-white">Aspect, Zoom &amp; Transform</span>
              <div className="grid grid-cols-3 gap-1.5">
                {ASPECT_OPTIONS.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => props.onChangeAspect(o.id)}
                    className={`mx-press py-1.5 text-[12px] rounded-sm cursor-pointer ${
                      props.aspectMode === o.id ? 'bg-[#2196F3] text-white font-medium' : 'bg-white/8 text-[#8E9BAE]'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-[12px] pt-1">
                <span className="text-[#8E9BAE]">Digital Zoom</span>
                <span className="font-mono tabular-nums text-white">{Math.round(props.zoom * 100)}%</span>
              </div>
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={props.zoom}
                onChange={(e) => props.onChangeZoom(Number(e.target.value))}
                className="w-full mx-slider"
              />
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={props.onRotateCw}
                  className="mx-press inline-flex items-center justify-center gap-1.5 py-2 bg-white/8 hover:bg-white/15 text-white rounded-sm text-[12px] cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Rotate ({props.rotation}°)
                </button>
                <button
                  type="button"
                  onClick={props.onToggleMirror}
                  className={`mx-press inline-flex items-center justify-center gap-1.5 py-2 rounded-sm text-[12px] cursor-pointer ${
                    props.mirrored ? 'bg-[#2196F3] text-white' : 'bg-white/8 text-white'
                  }`}
                >
                  <FlipHorizontal2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Mirror
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">Picture &amp; SD Boost</span>
                <button type="button" onClick={props.onResetColor} className="text-[11px] text-[#2196F3] hover:underline cursor-pointer">
                  Reset
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {COLOR_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => props.onChangeColor(p.values)}
                    className="mx-press px-2 py-1 text-[11px] bg-white/8 hover:bg-white/15 text-white rounded-sm cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {(
                [
                  { key: 'brightness', label: 'Brightness', min: 0.3, max: 1.8, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
                  { key: 'contrast', label: 'Contrast', min: 0.5, max: 1.8, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
                  { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
                  { key: 'warmth', label: 'Warmth', min: 0, max: 100, step: 2, fmt: (v: number) => `${v}%` },
                  { key: 'sharpness', label: 'Crispness', min: 0, max: 100, step: 5, fmt: (v: number) => `${v}%` },
                ] as const
              ).map((ctrl) => (
                <div key={ctrl.key} className="grid grid-cols-12 items-center gap-2">
                  <span className="col-span-4 text-[11px] text-[#8E9BAE]">{ctrl.label}</span>
                  <input
                    type="range"
                    min={ctrl.min}
                    max={ctrl.max}
                    step={ctrl.step}
                    value={props.colorGrading[ctrl.key]}
                    onChange={(e) => props.onChangeColor({ [ctrl.key]: Number(e.target.value) })}
                    className="col-span-6 mx-slider"
                  />
                  <span className="col-span-2 text-right text-[11px] font-mono tabular-nums text-white">
                    {ctrl.fmt(props.colorGrading[ctrl.key])}
                  </span>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">A–B Repeat</span>
                {(props.loopA !== null || props.loopB !== null) && (
                  <button type="button" onClick={props.onClearLoop} className="text-[11px] text-[#2196F3] cursor-pointer">
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={props.onSetLoopA} className="mx-press py-1.5 bg-white/8 hover:bg-white/15 rounded-sm text-[12px] font-mono cursor-pointer">
                  A: {props.loopA !== null ? formatTime(props.loopA) : 'Set'}
                </button>
                <button type="button" onClick={props.onSetLoopB} className="mx-press py-1.5 bg-white/8 hover:bg-white/15 rounded-sm text-[12px] font-mono cursor-pointer">
                  B: {props.loopB !== null ? formatTime(props.loopB) : 'Set'}
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white inline-flex items-center gap-1.5">
                  <Moon className="w-3.5 h-3.5 text-[#2196F3]" aria-hidden="true" />
                  Sleep Timer
                </span>
                <span className="text-[11px] font-mono text-[#2196F3]">
                  {props.sleepEndOfVideo
                    ? 'End of video'
                    : props.sleepRemainingSec !== null
                      ? formatTime(props.sleepRemainingSec)
                      : 'Off'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[null, 15, 30, 45, 60, 'end' as const].map((val) => (
                  <button
                    key={String(val)}
                    type="button"
                    onClick={() => props.onSetSleepTimer(val)}
                    className={`mx-press py-1.5 text-[11px] rounded-sm cursor-pointer ${
                      (val === null && props.sleepRemainingSec === null && !props.sleepEndOfVideo) ||
                      (val === 'end' && props.sleepEndOfVideo)
                        ? 'bg-[#2196F3] text-white font-medium'
                        : 'bg-white/8 text-[#8E9BAE] hover:text-white'
                    }`}
                  >
                    {val === null ? 'Off' : val === 'end' ? 'End' : `${val}m`}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-3 border-t border-white/10 space-y-2.5">
              <span className="font-medium text-white inline-flex items-center gap-1.5">
                <Bookmark className="w-3.5 h-3.5 text-[#2196F3]" aria-hidden="true" />
                Timeline Bookmarks ({props.bookmarks.length})
              </span>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onAddBookmark(bookmarkInput.trim());
                  setBookmarkInput('');
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={bookmarkInput}
                  onChange={(e) => setBookmarkInput(e.target.value)}
                  placeholder="Scene note (optional)…"
                  className="flex-1 px-2.5 py-1.5 bg-[#0A0D12] border border-white/12 rounded-sm text-[12px] text-white"
                />
                <button
                  type="submit"
                  className="mx-press px-3 py-1.5 bg-[#2196F3] text-white text-[12px] font-medium rounded-sm cursor-pointer"
                >
                  Save
                </button>
              </form>
              {props.bookmarks.length > 0 && (
                <div className="space-y-1">
                  {props.bookmarks.map((bm) => (
                    <div key={bm.id} className="flex items-center justify-between gap-2 px-2 py-1.5 bg-[#0A0D12] rounded-sm text-[12px]">
                      <button
                        type="button"
                        onClick={() => props.onJumpBookmark(bm.time)}
                        className="flex-1 text-left truncate cursor-pointer text-white hover:text-[#2196F3]"
                      >
                        <span className="font-mono text-[#2196F3] mr-2">{formatTime(bm.time)}</span>
                        {bm.label}
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onRemoveBookmark(bm.id)}
                        aria-label="Remove bookmark"
                        className="text-[#8E9BAE] hover:text-red-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {props.activeTab === 'playlist' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-medium text-white">Queue ({props.playlist.length})</span>
            </div>

            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'off', label: 'Off' },
                  { id: 'one', label: 'One' },
                  { id: 'all', label: 'All' },
                  { id: 'shuffle', label: 'Shuffle' },
                ] as Array<{ id: LoopMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => props.onChangeLoopMode(m.id)}
                  className={`mx-press py-1.5 text-[11px] rounded-sm cursor-pointer ${
                    props.loopMode === m.id ? 'bg-[#2196F3] text-white font-medium' : 'bg-white/8 text-[#8E9BAE]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="divide-y divide-white/8 border-y border-white/10">
              {props.playlist.map((it) => {
                const active = it.id === props.currentItem.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => props.onSelectItem(it)}
                    className={`w-full py-2.5 flex items-center gap-2.5 text-left min-w-0 cursor-pointer transition-colors ${
                      active ? 'text-[#2196F3]' : 'text-[#D0D7E2] hover:text-white'
                    }`}
                  >
                    <span className={`w-7 h-7 rounded-sm flex items-center justify-center shrink-0 ${active ? 'bg-[#2196F3] text-white' : 'bg-white/8'}`}>
                      <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] truncate font-medium">{it.title}</span>
                      <span className="block text-[11px] text-[#8E9BAE]">
                        {it.folder}
                        {it.duration ? ` · ${formatTime(it.duration)}` : ''}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {props.activeTab === 'info' && (
          <div className="space-y-4">
            <div>
              <p className="font-medium text-white break-words">{props.currentItem.title}</p>
              <p className="text-[12px] text-[#8E9BAE] mt-0.5">{props.currentItem.folder} · {props.currentItem.mimeType || 'Video'}</p>
            </div>
            <dl className="divide-y divide-white/10 border-y border-white/10 text-[12px]">
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Playback engine</dt><dd className="font-mono text-[#2196F3]">{props.engineLabel}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Resolution</dt><dd className="font-mono tabular-nums text-white">{props.videoMeta.width > 0 ? `${props.videoMeta.width}×${props.videoMeta.height}` : '—'}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Duration</dt><dd className="font-mono tabular-nums text-white">{props.videoMeta.duration > 0 ? formatTime(props.videoMeta.duration) : '—'}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">File size</dt><dd className="font-mono tabular-nums text-white">{formatBytes(props.currentItem.fileSizeBytes)}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Device tier</dt><dd className="font-mono text-white capitalize">{props.performanceTier}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Smooth FPS</dt><dd className="font-mono tabular-nums text-[#2196F3]">{props.frameSmooth.mode === 'off' ? 'Off' : `${props.smootherTelemetry.outputFps} fps`}</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Buffered</dt><dd className="font-mono tabular-nums text-white">{props.videoMeta.bufferedSeconds.toFixed(1)} s</dd></div>
              <div className="py-2 flex justify-between"><dt className="text-[#8E9BAE]">Dropped frames</dt><dd className="font-mono tabular-nums text-white">{props.videoMeta.droppedFrames} / {props.videoMeta.totalFrames}</dd></div>
            </dl>

            <div className="space-y-2">
              <p className="font-medium text-white text-[13px]">Device Codec Support</p>
              <div className="divide-y divide-white/8 border-y border-white/10 text-[12px]">
                {codecs.map((c) => (
                  <div key={c.label} className="py-2.5 flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <p className="text-white font-medium">{c.label}</p>
                      <p className="text-[10.5px] leading-snug text-[#8E9BAE] mt-0.5">{c.category} · {c.detail}</p>
                    </div>
                    <span
                      className={`font-mono text-[11px] shrink-0 pt-0.5 ${
                        c.level === 'Full'
                          ? 'text-emerald-400'
                          : c.level === 'Partial'
                            ? 'text-amber-300'
                            : 'text-amber-300/80'
                      }`}
                    >
                      {c.level === 'No' ? 'Browser limit' : c.level}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
