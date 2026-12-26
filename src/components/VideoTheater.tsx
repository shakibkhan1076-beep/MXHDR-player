import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Camera,
  FastForward,
  Headphones,
  Keyboard,
  ListVideo,
  Lock,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Sun,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from 'react';
import type {
  AspectMode,
  ColorGradingSettings,
  DecoderMode,
  EqGains10,
  FrameSmoothSettings,
  HdrMode,
  HdrSettings,
  LoopMode,
  MediaItem,
  ResolvedPerformanceTier,
  SubtitleCue,
  SubtitleStyle,
  TimelineBookmark,
  WatchHistoryEntry,
} from '../types/player';
import { sniffAudioCodecsFromUrl, type DetectedAudioInfo } from '../utils/audioCodecSniffer';
import { DEFAULT_EQ_GAINS, EQ_PRESETS, VideoAudioEngine } from '../utils/audioEngine';
import { FrameSmootherEngine, type SmootherTelemetry } from '../utils/frameSmoother';
import { isNativeAndroidApp, playInNativeEngine } from '../utils/nativeBridge';
import { isSupportedVideoFile } from '../utils/storageScanner';
import {
  exportSrtWithOffset,
  findActiveCue,
  formatTime,
  readSubtitleFile,
} from '../utils/subtitleParser';
import { HdrFilterDefs } from './HdrFilterDefs';
import { PlayerInspectorDrawer, type InspectorTab } from './PlayerInspectorDrawer';

interface VideoTheaterProps {
  item: MediaItem;
  playlist: MediaItem[];
  resumeEntry?: WatchHistoryEntry;
  defaultSpeed: number;
  defaultFrameSmooth: FrameSmoothSettings['mode'];
  performanceTier: ResolvedPerformanceTier;
  subtitleStyle: SubtitleStyle;
  onChangeSubtitleStyle: (patch: Partial<SubtitleStyle>) => void;
  onBackToLibrary: () => void;
  onSelectItem: (item: MediaItem) => void;
  onAddLocalFiles: (files: FileList) => void;
  onSaveProgress: (entry: WatchHistoryEntry) => void;
  onPlayingStateChange: (playing: boolean) => void;
  externalVideoRef?: (el: HTMLVideoElement | null) => void;
}

const DEFAULT_COLOR: ColorGradingSettings = {
  brightness: 1,
  contrast: 1,
  saturation: 1,
  hue: 0,
  warmth: 0,
  sharpness: 0,
};

const HDR_PRESETS: Record<Exclude<HdrMode, 'custom'>, Omit<HdrSettings, 'compareSplit'>> = {
  off: { mode: 'off', intensity: 0, shadowLift: 0, highlights: 0, vibrance: 0, clarity: 0 },
  hdr10plus: { mode: 'hdr10plus', intensity: 82, shadowLift: 62, highlights: 72, vibrance: 54, clarity: 36 },
  dolbyvivid: { mode: 'dolbyvivid', intensity: 90, shadowLift: 48, highlights: 82, vibrance: 72, clarity: 44 },
  shadowdetail: { mode: 'shadowdetail', intensity: 88, shadowLift: 92, highlights: 56, vibrance: 42, clarity: 32 },
};

const MIME_FALLBACK_CANDIDATES = ['video/mp4', 'video/webm', 'video/ogg'] as const;

type WakeLockSentinelLike = { release: () => Promise<void> };

export function VideoTheater({
  item,
  playlist,
  resumeEntry,
  defaultSpeed,
  defaultFrameSmooth,
  performanceTier,
  subtitleStyle,
  onChangeSubtitleStyle,
  onBackToLibrary,
  onSelectItem,
  onAddLocalFiles,
  onSaveProgress,
  onPlayingStateChange,
  externalVideoRef,
}: VideoTheaterProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const smoothCanvasRef = useRef<HTMLCanvasElement>(null);
  const compareCanvasRef = useRef<HTMLCanvasElement>(null);
  const smootherRef = useRef<FrameSmootherEngine | null>(null);
  const audioEngineRef = useRef<VideoAudioEngine | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const fallbackBlobUrlRef = useRef<string | null>(null);
  const mimeRetryIdxRef = useRef(0);
  const hideTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const holdSpeedTimerRef = useRef<number | null>(null);
  const speedBeforeHoldRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' | 'center' }>({ time: 0, side: 'center' });
  const gestureRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    mode: 'none' | 'brightness' | 'volume' | 'seek';
    startVal: number;
  }>({ active: false, pointerId: -1, startX: 0, startY: 0, mode: 'none', startVal: 0 });

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [engineLabel, setEngineLabel] = useState('Native HW');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(item.duration ?? 0);
  const [showRemaining, setShowRemaining] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(defaultSpeed);
  const [hold2xActive, setHold2xActive] = useState(false);
  const [aspectMode, setAspectMode] = useState<AspectMode>('fit');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [mirrored, setMirrored] = useState(false);
  const [locked, setLocked] = useState(false);
  const [decoderMode, setDecoderMode] = useState<DecoderMode>('HW+');
  const [audioOnly, setAudioOnly] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>('all');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<InspectorTab>('audio');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [gestureHud, setGestureHud] = useState<{
    kind: 'brightness' | 'volume' | 'seek' | 'skip';
    label: string;
    pct?: number;
  } | null>(null);
  const [ripple, setRipple] = useState<{ side: 'left' | 'right'; key: number } | null>(null);
  const [playPop, setPlayPop] = useState<{ kind: 'play' | 'pause'; key: number } | null>(null);
  const [resumeBannerTime, setResumeBannerTime] = useState<number | null>(null);
  const [nextCountdown, setNextCountdown] = useState<{ target: MediaItem; seconds: number } | null>(null);
  const [audioWarning, setAudioWarning] = useState<'codec' | 'suspended' | null>(null);
  const [detectedAudio, setDetectedAudio] = useState<DetectedAudioInfo | null>(null);
  const [externalAudio, setExternalAudio] = useState<{ url: string; name: string } | null>(null);
  const extAudioElRef = useRef<HTMLAudioElement | null>(null);

  // HDR Enhancement Filter
  const [hdr, setHdr] = useState<HdrSettings>({
    ...HDR_PRESETS.off,
    compareSplit: false,
  });
  const [comparePos, setComparePos] = useState(50);

  // Frame Generation / Smooth FPS
  const [frameSmooth, setFrameSmooth] = useState<FrameSmoothSettings>({
    mode: defaultFrameSmooth,
    strength: 70,
    sceneCutGuard: true,
    antiGhosting: true,
    autoScale: true,
  });
  const frameSmoothRef = useRef(frameSmooth);
  frameSmoothRef.current = frameSmooth;
  const [smootherTelemetry, setSmootherTelemetry] = useState<SmootherTelemetry>({
    outputFps: 0,
    sourceFps: 0,
    renderMs: 0,
    renderWidth: 0,
    isSceneCut: false,
    antiGhostActive: false,
    ready: false,
    blockedByCors: false,
  });

  // Color Grading
  const [colorGrading, setColorGrading] = useState<ColorGradingSettings>(DEFAULT_COLOR);

  // Studio Audio Controls (10-Band EQ + Night Mode + Dialogue Clarity + Bass + Delay + 300% Boost)
  const eqAvailable = item.kind === 'local';
  const [eqGains, setEqGains] = useState<EqGains10>(DEFAULT_EQ_GAINS);
  const [eqPresetId, setEqPresetId] = useState('flat');
  const [bassBoost, setBassBoost] = useState(0);
  const [nightMode, setNightMode] = useState(false);
  const [dialogueClarity, setDialogueClarity] = useState(false);
  const [audioDelayMs, setAudioDelayMs] = useState(0);
  const [volumeBoost, setVolumeBoost] = useState(1);
  const [stereoPan, setStereoPan] = useState(0);
  const [monoAudio, setMonoAudio] = useState(false);

  // Subtitles
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subtitleLabel, setSubtitleLabel] = useState('');
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [subtitleOffsetMs, setSubtitleOffsetMs] = useState(0);
  const [dialogueLock, setDialogueLock] = useState(false);
  const [lockedRange, setLockedRange] = useState<{ start: number; end: number } | null>(null);

  // A–B Loop & Bookmarks
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [bookmarks, setBookmarks] = useState<TimelineBookmark[]>([]);

  // Sleep Timer
  const [sleepRemainingSec, setSleepRemainingSec] = useState<number | null>(null);
  const [sleepEndOfVideo, setSleepEndOfVideo] = useState(false);

  // Media Meta
  const [videoMeta, setVideoMeta] = useState({
    width: item.width ?? 0,
    height: item.height ?? 0,
    duration: item.duration ?? 0,
    droppedFrames: 0,
    totalFrames: 0,
    bufferedSeconds: 0,
  });

  const setVideoElement = useCallback(
    (el: HTMLVideoElement | null) => {
      videoRef.current = el;
      externalVideoRef?.(el);
    },
    [externalVideoRef]
  );

  const flashToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2200);
  }, []);

  const flashGestureHud = useCallback(
    (kind: 'brightness' | 'volume' | 'seek' | 'skip', label: string, pct?: number, ms = 850) => {
      setGestureHud({ kind, label, pct });
      window.setTimeout(() => setGestureHud((prev) => (prev?.label === label ? null : prev)), ms);
    },
    []
  );

  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setShowControls(true);
    if (isPlaying && !drawerOpen && !showShortcuts && !audioOnly && !nextCountdown) {
      hideTimerRef.current = window.setTimeout(() => setShowControls(false), 2800);
    }
  }, [isPlaying, drawerOpen, showShortcuts, audioOnly, nextCountdown]);

  const cleanupSecondaryEngines = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // ignore
      }
      mpegtsRef.current = null;
    }
    if (fallbackBlobUrlRef.current) {
      URL.revokeObjectURL(fallbackBlobUrlRef.current);
      fallbackBlobUrlRef.current = null;
    }
  }, []);

  // Load media source across Native HW, HLS.js, and mpegts.js (for TS/M2TS/FLV)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    cleanupSecondaryEngines();
    mimeRetryIdxRef.current = 0;
    setErrorMsg(null);
    setIsBuffering(true);
    setCurrentTime(0);
    setDuration(item.duration ?? 0);
    setLoopA(null);
    setLoopB(null);
    setDialogueLock(false);
    setLockedRange(null);
    setNextCountdown(null);
    setAudioWarning(null);
    setDetectedAudio(null);
    setExternalAudio((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    video.defaultMuted = false;
    video.muted = muted;

    if (item.kind === 'local') {
      void sniffAudioCodecsFromUrl(item.url).then((info) => {
        if (info) setDetectedAudio(info);
      });
    }

    try {
      const savedBm = localStorage.getItem(`clearframe_bm_${item.title}_${item.fileSizeBytes ?? 0}`);
      setBookmarks(savedBm ? (JSON.parse(savedBm) as TimelineBookmark[]) : []);
    } catch {
      setBookmarks([]);
    }

    if (
      resumeEntry &&
      resumeEntry.currentTime > 5 &&
      (!resumeEntry.duration || resumeEntry.currentTime < resumeEntry.duration - 15)
    ) {
      setResumeBannerTime(resumeEntry.currentTime);
    } else {
      setResumeBannerTime(null);
    }

    const isHlsSource = item.isHls || /\.m3u8(\?|$)/i.test(item.url);
    const isFlv = /\.(flv|f4v)(\?|$)/i.test(item.title) || /\.(flv|f4v)(\?|$)/i.test(item.url);
    const isMpegTs = /\.(ts|m2ts|mts)(\?|$)/i.test(item.title) || /\.(ts|m2ts|mts)(\?|$)/i.test(item.url);

    if (isHlsSource && Hls.isSupported()) {
      setEngineLabel('HLS.js Adaptive');
      const hls = new Hls({ enableWorker: true, backBufferLength: performanceTier === 'lite' ? 30 : 90 });
      hlsRef.current = hls;
      hls.loadSource(item.url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => void video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setErrorMsg(`Could not load this HLS stream (${data.details}). Confirm the URL is valid and accessible.`);
            setIsBuffering(false);
          }
        }
      });
    } else if ((isFlv || isMpegTs) && mpegts.isSupported()) {
      setEngineLabel(isFlv ? 'MPEG-TS/FLV Engine' : 'MPEG-TS Engine');
      try {
        const player = mpegts.createPlayer(
          { type: isFlv ? 'flv' : 'mpegts', url: item.url },
          { enableWorker: true, lazyLoadMaxDuration: performanceTier === 'lite' ? 60 : 180 }
        );
        mpegtsRef.current = player;
        player.attachMediaElement(video);
        player.load();
        void player.play();
        player.on(mpegts.Events.ERROR, () => {
          // Graceful fallback to native video src
          cleanupSecondaryEngines();
          setEngineLabel('Native HW');
          video.src = item.url;
          video.load();
          void video.play().catch(() => {});
        });
      } catch {
        setEngineLabel('Native HW');
        video.src = item.url;
        video.load();
        void video.play().catch(() => {});
      }
    } else {
      setEngineLabel('Native HW');
      video.src = item.url;
      video.load();
      void video.play().catch(() => {});
    }

    return cleanupSecondaryEngines;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.url, performanceTier]);

  // Screen Wake Lock keeps mobile displays awake while actively watching video
  useEffect(() => {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock) return;

    if (isPlaying && !audioOnly) {
      void nav.wakeLock
        .request('screen')
        .then((sentinel) => {
          wakeLockRef.current = sentinel;
        })
        .catch(() => {});
    } else if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }

    return () => {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [isPlaying, audioOnly]);

  // Auto-play next video countdown tick
  useEffect(() => {
    if (!nextCountdown) return;
    if (nextCountdown.seconds <= 0) {
      const target = nextCountdown.target;
      setNextCountdown(null);
      onSelectItem(target);
      return;
    }
    const id = window.setTimeout(() => {
      setNextCountdown((prev) => (prev ? { ...prev, seconds: prev.seconds - 1 } : null));
    }, 1000);
    return () => window.clearTimeout(id);
  }, [nextCountdown, onSelectItem]);

  // Persist bookmarks per video
  useEffect(() => {
    try {
      localStorage.setItem(`clearframe_bm_${item.title}_${item.fileSizeBytes ?? 0}`, JSON.stringify(bookmarks));
    } catch {
      // Ignore storage error
    }
  }, [bookmarks, item.title, item.fileSizeBytes]);

  // Start / Stop real-time Frame Generation Engine
  useEffect(() => {
    const video = videoRef.current;
    const canvas = smoothCanvasRef.current;
    if (!video || !canvas || audioOnly) return;

    if (!smootherRef.current) {
      smootherRef.current = new FrameSmootherEngine();
    }

    if (frameSmooth.mode === 'off') {
      smootherRef.current.stop();
      setSmootherTelemetry({
        outputFps: 0,
        sourceFps: 0,
        renderMs: 0,
        renderWidth: 0,
        isSceneCut: false,
        antiGhostActive: false,
        ready: false,
        blockedByCors: false,
      });
      return;
    }

    smootherRef.current.start(video, canvas, () => frameSmoothRef.current, setSmootherTelemetry, performanceTier);
    return () => {
      smootherRef.current?.stop();
    };
  }, [frameSmooth.mode, item.id, audioOnly, performanceTier]);

  // Paint HDR Compare canvas directly from native <video> so the HDR side is always opaque, crisp, and bright
  useEffect(() => {
    if (!hdr.compareSplit || hdr.mode === 'off' || audioOnly) return;
    let raf = 0;
    const paint = () => {
      const src = videoRef.current;
      const dest = compareCanvasRef.current;
      if (src && dest && src.readyState >= 2) {
        const w = src.videoWidth;
        const h = src.videoHeight;
        if (w > 0 && h > 0) {
          const cap = Math.min(w, performanceTier === 'lite' ? 720 : 1280);
          const ch = Math.max(2, Math.round((h / w) * cap));
          if (dest.width !== cap || dest.height !== ch) {
            dest.width = cap;
            dest.height = ch;
          }
          let ctx: CanvasRenderingContext2D | null = null;
          try {
            ctx = dest.getContext('2d', { colorSpace: 'srgb' });
          } catch {
            ctx = dest.getContext('2d');
          }
          if (ctx) {
            try {
              ctx.globalCompositeOperation = 'copy';
              ctx.drawImage(src, 0, 0, cap, ch);
            } catch {
              // CORS stream
            }
          }
        }
      }
      raf = window.requestAnimationFrame(paint);
    };
    raf = window.requestAnimationFrame(paint);
    return () => window.cancelAnimationFrame(raf);
  }, [hdr.compareSplit, hdr.mode, audioOnly, performanceTier]);

  // Determine if any Web Audio effect is actually requested.
  // Keeping native <video> audio un-hijacked when effects are default guarantees sound
  // even in autoplay/iframe contexts where AudioContext starts suspended.
  const needsWebAudio =
    eqAvailable &&
    (eqPresetId !== 'flat' ||
      eqGains.some((g) => g !== 0) ||
      bassBoost > 0 ||
      nightMode ||
      dialogueClarity ||
      audioDelayMs > 0 ||
      stereoPan !== 0 ||
      monoAudio ||
      volumeBoost > 1.001);

  // Lazy-attach Studio 10-Band Web Audio Engine only when needed
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !eqAvailable) return;
    if (!needsWebAudio && !audioEngineRef.current?.ready) return;

    if (!audioEngineRef.current) {
      audioEngineRef.current = new VideoAudioEngine();
    }
    const engine = audioEngineRef.current;
    if (!engine.ready) {
      const ok = engine.attach(video);
      if (!ok) return;
    }
    engine.resume();
    engine.setGains(eqGains);
    engine.setBassBoost(bassBoost);
    engine.setNightMode(nightMode);
    engine.setDialogueClarity(dialogueClarity);
    engine.setAudioDelayMs(audioDelayMs);
    engine.setPan(stereoPan);
    engine.setMono(monoAudio);
    engine.setBoost(muted ? 0 : volume * volumeBoost);
  }, [
    eqAvailable,
    needsWebAudio,
    eqGains,
    bassBoost,
    nightMode,
    dialogueClarity,
    audioDelayMs,
    stereoPan,
    monoAudio,
    item.id,
    muted,
    volume,
    volumeBoost,
  ]);

  useEffect(() => {
    return () => {
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
      smootherRef.current?.stop();
    };
  }, []);

  // Sync speed & volume cleanly across native audio vs Web Audio boost
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = playbackRate;
    if (eqAvailable && audioEngineRef.current?.ready) {
      video.volume = 1;
      video.muted = muted;
      audioEngineRef.current.resume();
      audioEngineRef.current.setBoost(muted ? 0 : volume * volumeBoost);
    } else {
      video.volume = Math.max(0, Math.min(1, volume * Math.min(1, volumeBoost)));
      video.muted = muted;
    }
  }, [playbackRate, volume, muted, volumeBoost, eqAvailable]);

  // Sync optional external audio track (.mp3/.m4a/.aac/.ogg/.flac) tightly to video timeline
  useEffect(() => {
    const a = extAudioElRef.current;
    const v = videoRef.current;
    if (!a || !externalAudio || !v) return;
    a.volume = Math.max(0, Math.min(1, volume * Math.min(1, volumeBoost)));
    a.muted = muted;
    a.playbackRate = playbackRate;
    if (isPlaying && a.paused) {
      a.currentTime = Math.max(0, v.currentTime - audioDelayMs / 1000);
      void a.play().catch(() => {});
    } else if (!isPlaying && !a.paused) {
      a.pause();
    }
  }, [externalAudio, isPlaying, volume, volumeBoost, muted, playbackRate, audioDelayMs]);

  useEffect(() => {
    if (!externalAudio) return;
    const syncId = window.setInterval(() => {
      const a = extAudioElRef.current;
      const v = videoRef.current;
      if (!a || !v || v.paused) return;
      const target = Math.max(0, v.currentTime - audioDelayMs / 1000);
      if (Math.abs(a.currentTime - target) > 0.25) {
        a.currentTime = target;
      }
    }, 600);
    return () => window.clearInterval(syncId);
  }, [externalAudio, audioDelayMs]);

  // Detect unsupported audio codecs (AC-3 / DTS / E-AC-3) or suspended Web Audio during playback
  useEffect(() => {
    if (!isPlaying || muted || volume === 0 || volumeBoost === 0 || errorMsg || externalAudio) {
      setAudioWarning(null);
      return;
    }
    const checkId = window.setTimeout(() => {
      const v = videoRef.current as (HTMLVideoElement & { webkitAudioDecodedByteCount?: number; mozHasAudio?: boolean }) | null;
      if (!v || v.paused || v.currentTime < 1.2) return;

      if (audioEngineRef.current?.ready && !audioEngineRef.current.isRunning()) {
        setAudioWarning('suspended');
        return;
      }

      const decoded = v.webkitAudioDecodedByteCount;
      if (typeof decoded === 'number' && decoded === 0) {
        setAudioWarning('codec');
      } else if (v.mozHasAudio === false) {
        setAudioWarning('codec');
      } else {
        setAudioWarning(null);
      }
    }, 2000);
    return () => window.clearTimeout(checkId);
  }, [isPlaying, muted, volume, volumeBoost, errorMsg, item.id, externalAudio]);

  // Sleep timer countdown
  useEffect(() => {
    if (sleepRemainingSec === null) return;
    if (sleepRemainingSec <= 0) {
      videoRef.current?.pause();
      setSleepRemainingSec(null);
      flashToast('Sleep timer ended — paused playback');
      return;
    }
    const id = window.setTimeout(() => {
      setSleepRemainingSec((s) => (s === null ? null : s - 1));
    }, 1000);
    return () => window.clearTimeout(id);
  }, [sleepRemainingSec, flashToast]);

  // Save watch progress
  useEffect(() => {
    const id = window.setInterval(() => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0 || v.currentTime < 1) return;
      onSaveProgress({
        key: `${item.kind}:${item.title}:${item.fileSizeBytes ?? 0}`,
        title: item.title,
        folder: item.folder,
        url: item.kind === 'stream' ? item.url : undefined,
        kind: item.kind,
        currentTime: v.currentTime,
        duration: v.duration,
        playbackRate,
        subtitleOffsetMs,
        updatedAt: Date.now(),
      });
    }, 4000);
    return () => window.clearInterval(id);
  }, [item, playbackRate, subtitleOffsetMs, onSaveProgress]);

  useEffect(() => {
    onPlayingStateChange(isPlaying);
  }, [isPlaying, onPlayingStateChange]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (!isPlaying || drawerOpen || showShortcuts || audioOnly || nextCountdown) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setShowControls(true);
    } else {
      scheduleHideControls();
    }
  }, [isPlaying, drawerOpen, showShortcuts, audioOnly, nextCountdown, scheduleHideControls]);

  const currentIdx = playlist.findIndex((p) => p.id === item.id);
  const prevItem = currentIdx > 0 ? playlist[currentIdx - 1] : null;
  const nextItem = currentIdx >= 0 && currentIdx < playlist.length - 1 ? playlist[currentIdx + 1] : null;

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    audioEngineRef.current?.resume();
    if (v.paused || v.ended) {
      setPlayPop({ kind: 'play', key: Date.now() });
      void v.play().catch(() => {});
    } else {
      setPlayPop({ kind: 'pause', key: Date.now() });
      v.pause();
    }
    window.setTimeout(() => setPlayPop((prev) => (prev && Date.now() - prev.key >= 440 ? null : prev)), 470);
  }, []);

  const skipBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const next = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta));
      v.currentTime = next;
      setCurrentTime(next);
      setRipple({ side: delta < 0 ? 'left' : 'right', key: Date.now() });
      window.setTimeout(() => setRipple((prev) => (prev && Date.now() - prev.key >= 520 ? null : prev)), 560);
      flashGestureHud('skip', `${delta > 0 ? '+' : ''}${delta}s`, undefined, 620);
    },
    [flashGestureHud]
  );

  // Native Media Session API for lock screen, Bluetooth headsets, and keyboard media keys
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: item.title,
        artist: item.folder,
        album: 'MXHDR Player',
        artwork: item.thumbnail ? [{ src: item.thumbnail, sizes: '320x180', type: 'image/jpeg' }] : [],
      });
      ms.setActionHandler('play', () => {
        audioEngineRef.current?.resume();
        void videoRef.current?.play().catch(() => {});
      });
      ms.setActionHandler('pause', () => videoRef.current?.pause());
      ms.setActionHandler('seekbackward', () => skipBy(-10));
      ms.setActionHandler('seekforward', () => skipBy(10));
      ms.setActionHandler('previoustrack', prevItem ? () => onSelectItem(prevItem) : null);
      ms.setActionHandler('nexttrack', nextItem ? () => onSelectItem(nextItem) : null);
    } catch {
      // Ignore partial MediaSession support
    }
    return () => {
      try {
        ms.setActionHandler('play', null);
        ms.setActionHandler('pause', null);
        ms.setActionHandler('seekbackward', null);
        ms.setActionHandler('seekforward', null);
        ms.setActionHandler('previoustrack', null);
        ms.setActionHandler('nexttrack', null);
      } catch {
        // ignore
      }
    };
  }, [item.title, item.folder, item.thumbnail, prevItem, nextItem, onSelectItem, skipBy]);

  const handleEnded = () => {
    if (sleepEndOfVideo) {
      setSleepEndOfVideo(false);
      setIsPlaying(false);
      flashToast('Sleep timer stopped at end of video');
      return;
    }
    if (loopMode === 'one' && videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play().catch(() => {});
      return;
    }
    if (loopMode === 'shuffle' && playlist.length > 1) {
      const candidates = playlist.filter((p) => p.id !== item.id);
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      if (pick) {
        setNextCountdown({ target: pick, seconds: 5 });
        return;
      }
    }
    if (nextItem) {
      setNextCountdown({ target: nextItem, seconds: 5 });
    } else if (loopMode === 'all' && playlist.length > 1) {
      setNextCountdown({ target: playlist[0], seconds: 5 });
    } else {
      setIsPlaying(false);
    }
  };

  // Automatic MIME container re-wrap retry for local files (.mkv/.mov/.m4v/.avi/.3gp)
  // whose codec (H.264/VP9) is browser-supported but blocked by extension sniffing
  const handleMediaError = async () => {
    const video = videoRef.current;
    if (item.kind === 'local' && video && mimeRetryIdxRef.current < MIME_FALLBACK_CANDIDATES.length) {
      const nextMime = MIME_FALLBACK_CANDIDATES[mimeRetryIdxRef.current];
      mimeRetryIdxRef.current += 1;
      try {
        const res = await fetch(item.url);
        const rawBlob = await res.blob();
        const rewrapped = new Blob([rawBlob], { type: nextMime });
        if (fallbackBlobUrlRef.current) URL.revokeObjectURL(fallbackBlobUrlRef.current);
        const nextUrl = URL.createObjectURL(rewrapped);
        fallbackBlobUrlRef.current = nextUrl;
        setEngineLabel(`Compat (${nextMime.split('/')[1].toUpperCase()})`);
        video.src = nextUrl;
        video.load();
        await video.play();
        return;
      } catch {
        // Continue to next candidate or show clear error below
      }
    }

    const ext = item.title.split('.').pop()?.toUpperCase() || 'video';
    setIsBuffering(false);
    setErrorMsg(
      `This browser lacks a built-in decoder for this ${ext} file's audio or video track (common with proprietary AC-3/DTS/DivX/RMVB tracks). Try opening it directly in your device's native media app or convert it to MP4 (H.264/AAC).`
    );
  };

  const stepFrame = useCallback(
    (dir: -1 | 1) => {
      const v = videoRef.current;
      if (!v) return;
      v.pause();
      const next = Math.max(0, Math.min(v.duration || 0, v.currentTime + dir * (1 / 30)));
      v.currentTime = next;
      setCurrentTime(next);
      flashToast(dir > 0 ? '+1 frame' : '−1 frame');
    },
    [flashToast]
  );

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      flashToast('Fullscreen blocked in this window.');
    }
  }, [flashToast]);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && v.requestPictureInPicture) await v.requestPictureInPicture();
      else flashToast('Picture-in-Picture unavailable.');
    } catch {
      flashToast('Unable to start Picture-in-Picture.');
    }
  }, [flashToast]);

  const captureScreenshot = useCallback(() => {
    const v = videoRef.current;
    if (!v || v.videoWidth === 0) return;
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, c.width, c.height);
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = `${item.title.replace(/[^\w-]+/g, '_')}_${Math.floor(v.currentTime)}s.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      flashToast('Screenshot saved');
    } catch {
      flashToast('Screenshot blocked by stream CORS policy.');
    }
  }, [item.title, flashToast]);

  const activeCue = useMemo(
    () => (subtitlesEnabled ? findActiveCue(subtitleCues, currentTime, subtitleOffsetMs) : null),
    [subtitlesEnabled, subtitleCues, currentTime, subtitleOffsetMs]
  );

  const toggleDialogueLock = useCallback(() => {
    if (dialogueLock) {
      setDialogueLock(false);
      setLockedRange(null);
      return;
    }
    const cue = findActiveCue(subtitleCues, currentTime, subtitleOffsetMs);
    if (cue) {
      setLockedRange({ start: cue.start + subtitleOffsetMs / 1000, end: cue.end + subtitleOffsetMs / 1000 });
      setDialogueLock(true);
      flashToast('Looping current line');
    } else {
      setLockedRange({ start: Math.max(0, currentTime - 3), end: currentTime + 1 });
      setDialogueLock(true);
      flashToast('Looping 4-second phrase');
    }
  }, [dialogueLock, subtitleCues, currentTime, subtitleOffsetMs, flashToast]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'Escape' && showShortcuts) {
        setShowShortcuts(false);
        return;
      }
      if (locked) return;
      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          scheduleHideControls();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          skipBy(-10);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          skipBy(10);
          break;
        case ',':
          stepFrame(-1);
          break;
        case '.':
          stepFrame(1);
          break;
        case '[':
          setPlaybackRate((r) => {
            const next = Math.max(0.25, Number((r - 0.25).toFixed(2)));
            flashToast(`Speed ${next}×`);
            return next;
          });
          break;
        case ']':
          setPlaybackRate((r) => {
            const next = Math.min(4, Number((r + 0.25).toFixed(2)));
            flashToast(`Speed ${next}×`);
            return next;
          });
          break;
        case 'm':
          setMuted((m) => !m);
          break;
        case 'f':
          void toggleFullscreen();
          break;
        case 'p':
          void togglePiP();
          break;
        case 'b':
          setBookmarks((prev) => [
            ...prev,
            { id: `bm-${Date.now()}`, time: currentTime, label: `Marker ${prev.length + 1}` },
          ]);
          flashToast(`Bookmark saved at ${formatTime(currentTime)}`);
          break;
        case 's':
          captureScreenshot();
          break;
        case '?':
          setShowShortcuts((s) => !s);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locked, togglePlay, skipBy, stepFrame, toggleFullscreen, togglePiP, currentTime, flashToast, captureScreenshot, showShortcuts, scheduleHideControls]);

  const handleLoadSubFile = async (file: File) => {
    try {
      const { cues, label } = await readSubtitleFile(file);
      setSubtitleCues(cues);
      setSubtitleLabel(label);
      setSubtitlesEnabled(true);
      setSubtitleOffsetMs(0);
      flashToast(`Loaded ${cues.length} subtitle lines`);
    } catch (err) {
      flashToast(err instanceof Error ? err.message : 'Invalid subtitle file.');
    }
  };

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;
    const subFile = Array.from(files).find((f) => /\.(srt|vtt|ass|ssa|sub)$/i.test(f.name));
    if (subFile) await handleLoadSubFile(subFile);
    const videos = Array.from(files).filter((f) => isSupportedVideoFile(f));
    if (videos.length > 0) {
      const dt = new DataTransfer();
      videos.forEach((f) => dt.items.add(f));
      onAddLocalFiles(dt.files);
    }
  };

  const releaseHoldSpeed = () => {
    if (holdSpeedTimerRef.current) {
      window.clearTimeout(holdSpeedTimerRef.current);
      holdSpeedTimerRef.current = null;
    }
    if (speedBeforeHoldRef.current !== null) {
      setPlaybackRate(speedBeforeHoldRef.current);
      speedBeforeHoldRef.current = null;
      setHold2xActive(false);
    }
  };

  // MX gestures + Hold-to-2x speed
  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (locked) {
      scheduleHideControls();
      return;
    }
    gestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      mode: 'none',
      startVal: 0,
    };

    if (isPlaying) {
      holdSpeedTimerRef.current = window.setTimeout(() => {
        if (gestureRef.current.active && gestureRef.current.mode === 'none') {
          speedBeforeHoldRef.current = playbackRate;
          setPlaybackRate(2);
          setHold2xActive(true);
        }
      }, 450);
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (locked) return;
    scheduleHideControls();
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (g.mode === 'none') {
      if (Math.hypot(dx, dy) < 15) return;
      releaseHoldSpeed();
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (g.startX - rect.left) / rect.width;
      if (Math.abs(dy) > Math.abs(dx)) {
        if (relX < 0.45) {
          g.mode = 'brightness';
          g.startVal = colorGrading.brightness;
        } else if (relX > 0.55) {
          g.mode = 'volume';
          g.startVal = eqAvailable ? volumeBoost : volume;
        }
      } else {
        g.mode = 'seek';
        g.startVal = currentTime;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    if (g.mode === 'brightness') {
      const next = Math.max(0.3, Math.min(1.8, g.startVal - dy / 220));
      setColorGrading((c) => ({ ...c, brightness: next }));
      setGestureHud({
        kind: 'brightness',
        label: `${Math.round(next * 100)}%`,
        pct: ((next - 0.3) / 1.5) * 100,
      });
    } else if (g.mode === 'volume') {
      if (eqAvailable) {
        const next = Math.max(0, Math.min(3, g.startVal - dy / 180));
        setVolumeBoost(next);
        setMuted(next === 0);
        setGestureHud({
          kind: 'volume',
          label: `${Math.round(next * 100)}%`,
          pct: (next / 3) * 100,
        });
      } else {
        const next = Math.max(0, Math.min(1, g.startVal - dy / 220));
        setVolume(next);
        setMuted(next === 0);
        setGestureHud({
          kind: 'volume',
          label: `${Math.round(next * 100)}%`,
          pct: next * 100,
        });
      }
    } else if (g.mode === 'seek' && duration > 0) {
      const delta = dx / 11;
      const next = Math.max(0, Math.min(duration, g.startVal + delta));
      if (videoRef.current) videoRef.current.currentTime = next;
      setCurrentTime(next);
      setGestureHud({
        kind: 'seek',
        label: `${formatTime(next)} (${delta >= 0 ? '+' : '−'}${Math.abs(Math.round(delta))}s)`,
        pct: (next / duration) * 100,
      });
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const wasHold2x = speedBeforeHoldRef.current !== null;
    releaseHoldSpeed();
    const g = gestureRef.current;
    const wasGesture = g.mode !== 'none';
    gestureRef.current = { active: false, pointerId: -1, startX: 0, startY: 0, mode: 'none', startVal: 0 };
    if (wasHold2x) return;
    if (wasGesture) {
      window.setTimeout(() => setGestureHud(null), 420);
      return;
    }
    if (locked) {
      scheduleHideControls();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const side: 'left' | 'right' | 'center' = relX < 0.32 ? 'left' : relX > 0.68 ? 'right' : 'center';
    const now = Date.now();
    const isDouble = now - lastTapRef.current.time < 280 && lastTapRef.current.side === side;
    lastTapRef.current = { time: now, side };

    if (isDouble && side === 'left') skipBy(-10);
    else if (isDouble && side === 'right') skipBy(10);
    else if (isDouble && side === 'center') void toggleFullscreen();
    else if (e.pointerType === 'mouse') togglePlay();
    else setShowControls((s) => !s);
  };

  const smoothActive =
    frameSmooth.mode !== 'off' &&
    smootherTelemetry.ready &&
    !smootherTelemetry.blockedByCors &&
    !audioOnly;

  const hdrActive = hdr.mode !== 'off' && hdr.intensity > 0;
  const splitActive = hdrActive && hdr.compareSplit && !audioOnly;

  // Optimized single-pass HDR & color filter pipeline (shared across video + transparent FPS overlay)
  const sharpBoost = (colorGrading.sharpness + (frameSmooth.mode === 'dejudder' ? 14 : 0)) / 420;
  const hdrK = hdrActive ? hdr.intensity / 100 : 0;
  const liteHdrBright =
    hdrActive && performanceTier === 'lite'
      ? (hdr.shadowLift / 100) * 0.08 * hdrK + 0.04 * hdrK
      : 0;
  const liteHdrContrast =
    hdrActive && performanceTier === 'lite'
      ? (hdr.highlights / 100) * 0.14 * hdrK + (hdr.clarity / 100) * 0.08 * hdrK
      : 0;
  const liteHdrSat =
    hdrActive && performanceTier === 'lite'
      ? (hdr.vibrance / 100) * 0.34 * hdrK
      : 0;
  const baseColorFilter = `brightness(${(colorGrading.brightness + liteHdrBright).toFixed(3)}) contrast(${(colorGrading.contrast + sharpBoost + liteHdrContrast).toFixed(3)}) saturate(${(colorGrading.saturation + sharpBoost * 0.35 + liteHdrSat).toFixed(3)}) hue-rotate(${colorGrading.hue}deg) sepia(${colorGrading.warmth}%)`;
  const hdrSvgRef = hdrActive && performanceTier !== 'lite' ? ' url(#clearframe-hdr-filter)' : '';
  const activeVideoFilter = splitActive ? baseColorFilter : `${baseColorFilter}${hdrSvgRef}`;
  const enhancedFilter = `${baseColorFilter}${hdrSvgRef}`;

  const videoClass =
    aspectMode === 'fill'
      ? 'w-full h-full object-cover'
      : aspectMode === 'stretch'
        ? 'w-full h-full object-fill'
        : aspectMode === 'fit'
          ? 'max-w-full max-h-full w-full h-full object-contain'
          : 'max-w-full max-h-full object-cover';

  const aspectBoxStyle =
    aspectMode === '16:9'
      ? { aspectRatio: '16 / 9', width: '100%', maxHeight: '100%' }
      : aspectMode === '4:3'
        ? { aspectRatio: '4 / 3', height: '100%', maxWidth: '100%' }
        : aspectMode === '21:9'
          ? { aspectRatio: '21 / 9', width: '100%', maxHeight: '100%' }
          : undefined;

  const isSideways = rotation === 90 || rotation === 270;
  const videoTransform = `rotate(${rotation}deg) scale(${(isSideways ? 0.62 : 1) * zoom}) scaleX(${mirrored ? -1 : 1})`;

  const subSizeClass =
    subtitleStyle.size === 'sm' ? 'text-[14px] md:text-[16px]' : subtitleStyle.size === 'lg' ? 'text-[22px] md:text-[28px]' : subtitleStyle.size === 'xl' ? 'text-[28px] md:text-[36px]' : 'text-[17px] md:text-[22px]';
  const subColorClass =
    subtitleStyle.color === 'yellow' ? 'text-[#FDE047]' : subtitleStyle.color === 'cyan' ? 'text-[#67E8F9]' : 'text-white';
  const subBgClass =
    subtitleStyle.bg === 'solid' ? 'bg-black px-3 py-1 rounded-sm' : subtitleStyle.bg === 'translucent' ? 'bg-black/72 px-3 py-1 rounded-sm' : '[text-shadow:0_2px_6px_rgba(0,0,0,0.95)] px-2';

  const bufferedPct = duration > 0 ? Math.min(100, (videoMeta.bufferedSeconds / duration) * 100) : 0;
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      className={`mx-theater-enter h-screen w-full bg-[#040608] text-[#F4F6FA] flex flex-col lg:flex-row overflow-hidden no-select ${performanceTier === 'lite' ? 'mx-lite' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Inline SVG HDR Tone-Mapping Filter (skipped automatically in Lite mode) */}
      <HdrFilterDefs hdr={hdr} performanceTier={performanceTier} />

      {/* Main Video Stage */}
      <div className="relative flex-1 min-w-0 min-h-0 flex items-center justify-center bg-black overflow-hidden">
        {/* Single-pass filtered wrapper keeps <video> and transparent FPS overlay brightness 100% locked */}
        <div
          className={`relative w-full h-full flex items-center justify-center ${audioOnly ? 'opacity-0' : 'opacity-100'}`}
          style={{
            filter: activeVideoFilter,
            transform: videoTransform,
          }}
        >
          <video
            ref={setVideoElement}
            playsInline
            style={aspectBoxStyle}
            className={videoClass}
            onPlay={() => {
              audioEngineRef.current?.resume();
              setIsPlaying(true);
            }}
            onPause={() => setIsPlaying(false)}
            onWaiting={() => setIsBuffering(true)}
            onPlaying={() => {
              audioEngineRef.current?.resume();
              setIsBuffering(false);
            }}
            onCanPlay={() => setIsBuffering(false)}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
              setVideoMeta((p) => ({
                ...p,
                width: v.videoWidth,
                height: v.videoHeight,
                duration: Number.isFinite(v.duration) ? v.duration : 0,
              }));
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              const t = v.currentTime;
              setCurrentTime(t);
              if (dialogueLock && lockedRange && t >= lockedRange.end) {
                v.currentTime = Math.max(0, lockedRange.start);
              } else if (loopA !== null && loopB !== null && loopB > loopA && t >= loopB) {
                v.currentTime = loopA;
              }
              const bufEnd = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0;
              if (drawerOpen && drawerTab === 'info') {
                const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
                setVideoMeta({
                  width: v.videoWidth,
                  height: v.videoHeight,
                  duration: Number.isFinite(v.duration) ? v.duration : 0,
                  droppedFrames: q?.droppedVideoFrames ?? 0,
                  totalFrames: q?.totalVideoFrames ?? 0,
                  bufferedSeconds: bufEnd,
                });
              } else {
                setVideoMeta((p) =>
                  Math.abs(p.bufferedSeconds - bufEnd) > 0.75 || p.width !== v.videoWidth
                    ? {
                        ...p,
                        width: v.videoWidth,
                        height: v.videoHeight,
                        duration: Number.isFinite(v.duration) ? v.duration : p.duration,
                        bufferedSeconds: bufEnd,
                      }
                    : p
                );
              }
            }}
            onEnded={handleEnded}
            onError={() => void handleMediaError()}
          />

          {/* Transparent inter-frame motion overlay — cleared automatically during pauses, cuts, and seeks */}
          <canvas
            ref={smoothCanvasRef}
            style={aspectBoxStyle}
            className={`pointer-events-none absolute ${videoClass} ${frameSmooth.mode !== 'off' && !audioOnly ? 'opacity-100' : 'opacity-0'}`}
          />
        </div>

        {/* HDR Before/After Split-Compare Overlay */}
        {splitActive && (
          <>
            <canvas
              ref={compareCanvasRef}
              style={{
                ...aspectBoxStyle,
                filter: enhancedFilter,
                transform: videoTransform,
                clipPath: `inset(0 0 0 ${comparePos}%)`,
              }}
              className={`pointer-events-none absolute z-[12] ${videoClass}`}
            />
            <div
              className="pointer-events-none absolute inset-y-0 z-[25] w-[2px] bg-white/90"
              style={{ left: `${comparePos}%` }}
            >
              <span className="absolute top-16 -left-12 px-2 py-0.5 bg-black/75 text-[10px] font-mono text-white rounded-xs">
                SDR
              </span>
              <span className="absolute top-16 left-2 px-2 py-0.5 bg-[#2196F3] text-[10px] font-mono text-white rounded-xs">
                HDR
              </span>
            </div>
            <input
              type="range"
              aria-label="HDR before and after split position"
              min={5}
              max={95}
              value={comparePos}
              onChange={(e) => setComparePos(Number(e.target.value))}
              className="absolute inset-x-0 top-1/2 -translate-y-1/2 z-[26] opacity-0 h-16 cursor-ew-resize"
            />
          </>
        )}

        {/* Background Audio-Only Screen with Live Equalizer Bars */}
        {audioOnly && (
          <div className="mx-fade-in absolute inset-0 z-15 bg-[#0A0D12] flex flex-col items-center justify-center p-6 text-center">
            <div className="w-20 h-20 rounded-full bg-[#2196F3]/15 border border-[#2196F3]/35 flex items-center justify-center text-[#2196F3] mb-4">
              <Headphones className="w-9 h-9" aria-hidden="true" />
            </div>
            <div className="flex items-end gap-1 h-6 mb-4" aria-hidden="true">
              {[0, 120, 240, 80, 180].map((delay, i) => (
                <span
                  key={i}
                  className={`w-1 rounded-full bg-[#2196F3] ${isPlaying ? 'mx-eq-bar' : 'opacity-40'}`}
                  style={{ height: '100%', animationDelay: `${delay}ms` }}
                />
              ))}
            </div>
            <p className="font-display text-[19px] font-semibold text-white max-w-md truncate">{item.title}</p>
            <p className="text-[13px] text-[#8E9BAE] mt-1">Audio-only mode active</p>
            <button
              type="button"
              onClick={() => setAudioOnly(false)}
              className="mx-press mt-5 px-4 py-2 bg-[#2196F3] text-white text-[13px] font-medium rounded-md cursor-pointer"
            >
              Show Video
            </button>
          </div>
        )}

        {/* Center Play/Pause Pop Burst */}
        {playPop && !isBuffering && (
          <div
            key={playPop.key}
            className="pointer-events-none absolute inset-0 z-[19] flex items-center justify-center"
          >
            <div className="mx-play-pop w-20 h-20 rounded-full bg-black/55 border border-white/20 flex items-center justify-center text-white">
              {playPop.kind === 'play' ? (
                <Play className="w-8 h-8 fill-current ml-1" aria-hidden="true" />
              ) : (
                <Pause className="w-8 h-8 fill-current" aria-hidden="true" />
              )}
            </div>
          </div>
        )}

        {/* Double-tap Edge Ripple Arcs + Radial Glow */}
        {ripple && (
          <div
            key={ripple.key}
            className={`pointer-events-none absolute inset-y-0 w-[38%] z-[18] flex items-center justify-center ${
              ripple.side === 'left' ? 'left-0 mx-edge-glow-left' : 'right-0 mx-edge-glow-right'
            }`}
          >
            <div className="mx-skip-ripple w-24 h-24 rounded-full bg-white/15 border border-white/25 flex flex-col items-center justify-center text-white text-[13px] font-mono font-semibold">
              {ripple.side === 'left' ? <RotateCcw className="w-5 h-5 mb-0.5" /> : <RotateCw className="w-5 h-5 mb-0.5" />}
              {ripple.side === 'left' ? '−10s' : '+10s'}
            </div>
          </div>
        )}

        {/* Hold-to-2x Speed Pill */}
        {hold2xActive && (
          <div className="mx-hud-pop pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-1.5 bg-black/85 border border-[#2196F3]/70 rounded-full text-[12px] font-mono text-white">
            2.0× speed
          </div>
        )}

        {/* Gesture Surface */}
        <div
          className="absolute inset-0 z-10 touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            releaseHoldSpeed();
            gestureRef.current.active = false;
            gestureRef.current.mode = 'none';
            setGestureHud(null);
          }}
        />

        {isBuffering && !errorMsg && !audioOnly && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div className="w-11 h-11 rounded-full border-2 border-white/25 border-t-[#2196F3] animate-spin" />
          </div>
        )}

        {gestureHud && (
          <>
            {gestureHud.kind === 'brightness' && typeof gestureHud.pct === 'number' && (
              <div
                aria-hidden="true"
                className="mx-fade-in pointer-events-none fixed sm:absolute left-4 sm:left-6 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2.5 px-2 py-3 rounded-full bg-black/70 border border-white/15 backdrop-blur-sm"
              >
                <span className="text-[11px] font-mono font-semibold tabular-nums text-[#FDE047]">
                  {Math.round(Math.max(0, Math.min(100, gestureHud.pct)))}%
                </span>
                <div className="relative w-1.5 h-32 sm:h-40 rounded-full bg-white/20 overflow-hidden flex items-end">
                  <div
                    className="w-full rounded-full bg-[#FDE047] transition-[height] duration-75"
                    style={{ height: `${Math.max(0, Math.min(100, gestureHud.pct))}%` }}
                  />
                </div>
                <Sun className="w-4 h-4 text-[#FDE047]" />
              </div>
            )}

            {gestureHud.kind === 'volume' && typeof gestureHud.pct === 'number' && (
              <div
                aria-hidden="true"
                className="mx-fade-in pointer-events-none fixed sm:absolute right-4 sm:right-6 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2.5 px-2 py-3 rounded-full bg-black/70 border border-white/15 backdrop-blur-sm"
              >
                <span className="text-[11px] font-mono font-semibold tabular-nums text-[#2196F3]">
                  {Math.round(Math.max(0, Math.min(100, gestureHud.pct)))}%
                </span>
                <div className="relative w-1.5 h-32 sm:h-40 rounded-full bg-white/20 overflow-hidden flex items-end">
                  <div
                    className="w-full rounded-full bg-[#2196F3] transition-[height] duration-75"
                    style={{ height: `${Math.max(0, Math.min(100, gestureHud.pct))}%` }}
                  />
                </div>
                <Volume2 className="w-4 h-4 text-[#2196F3]" />
              </div>
            )}

            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
              <div className="mx-hud-pop min-w-[152px] px-4 py-2.5 bg-black/80 border border-white/15 backdrop-blur-sm rounded-lg flex flex-col gap-2 text-[14px] font-mono tabular-nums text-white">
                <div className="flex items-center justify-center gap-2">
                  {gestureHud.kind === 'brightness' && <Sun className="w-4 h-4 text-[#FDE047]" aria-hidden="true" />}
                  {gestureHud.kind === 'volume' && <Volume2 className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />}
                  <span>{gestureHud.label}</span>
                </div>
                {typeof gestureHud.pct === 'number' && (
                  <div className="w-full h-1.5 bg-white/18 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-[width] duration-75 ${
                        gestureHud.kind === 'brightness' ? 'bg-[#FDE047]' : 'bg-[#2196F3]'
                      }`}
                      style={{ width: `${Math.max(0, Math.min(100, gestureHud.pct))}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {toast && (
          <div role="status" className="mx-hud-pop pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-2 bg-black/85 border border-white/15 rounded-md text-[13px] text-white">
            {toast}
          </div>
        )}

        {externalAudio && (
          <audio ref={extAudioElRef} src={externalAudio.url} preload="auto" className="hidden" />
        )}

        {audioWarning && !errorMsg && (
          <div className="mx-rise-in absolute top-14 sm:top-16 left-1/2 -translate-x-1/2 z-40 max-w-lg w-[calc(100%-1.5rem)] px-3 py-2 bg-[#121721]/95 backdrop-blur-sm border border-amber-500/40 rounded-md shadow-lg flex items-center justify-between gap-2.5 text-[11.5px] sm:text-[12px] text-amber-100">
            <span className="leading-snug min-w-0 truncate sm:whitespace-normal">
              {audioWarning === 'suspended'
                ? 'Browser paused audio output. Tap Enable Sound.'
                : detectedAudio?.hasUnsupportedCodec
                  ? `${detectedAudio.summary} audio isn't supported by browsers.`
                  : 'No decodable browser audio (may be AC-3 / DTS).'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {audioWarning === 'suspended' ? (
                <button
                  type="button"
                  onClick={() => {
                    audioEngineRef.current?.resume();
                    setMuted(false);
                    if (volume === 0) setVolume(1);
                    if (volumeBoost === 0) setVolumeBoost(1);
                    setAudioWarning(null);
                  }}
                  className="mx-press px-2.5 py-1 bg-[#2196F3] hover:bg-[#1976D2] text-white rounded-sm font-medium cursor-pointer"
                >
                  Enable Sound
                </button>
              ) : (
                <>
                  {isNativeAndroidApp() && (
                    <button
                      type="button"
                      onClick={() => {
                        const launched = playInNativeEngine({
                          uri: item.nativeUri || item.url,
                          title: item.title,
                          startMs: Math.floor(currentTime * 1000),
                          playbackRate,
                        });
                        if (launched) setAudioWarning(null);
                      }}
                      className="mx-press px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-sm font-medium cursor-pointer"
                    >
                      Play Native
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab('audio');
                      setDrawerOpen(true);
                    }}
                    className="mx-press px-2.5 py-1 bg-[#2196F3] hover:bg-[#1976D2] text-white rounded-sm font-medium cursor-pointer"
                  >
                    Load Audio
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioWarning(null)}
                    aria-label="Dismiss audio notice"
                    className="p-0.5 text-amber-200/80 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {activeCue && !errorMsg && !audioOnly && (
          <div
            className={`pointer-events-none absolute left-4 right-4 z-20 flex justify-center text-center transition-[bottom] duration-150 ${
              subtitleStyle.raised || showControls ? 'bottom-28 md:bottom-32' : 'bottom-8'
            }`}
          >
            <p className={`max-w-3xl leading-snug whitespace-pre-line font-medium ${subSizeClass} ${subColorClass} ${subBgClass}`}>
              {activeCue.text}
            </p>
          </div>
        )}

        {/* Auto-Play Next Countdown */}
        {nextCountdown && !errorMsg && (
          <div className="mx-modal-in absolute bottom-28 right-4 z-40 w-72 bg-[#121721]/95 border border-white/15 rounded-lg p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-[#2196F3] font-medium">Up next in {nextCountdown.seconds}s</p>
                <p className="text-[13px] font-medium text-white truncate mt-0.5">{nextCountdown.target.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setNextCountdown(null)}
                aria-label="Cancel auto-play"
                className="text-[#8E9BAE] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="w-full h-1 bg-white/15 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#2196F3] transition-transform duration-1000 linear origin-left"
                style={{ transform: `scaleX(${nextCountdown.seconds / 5})` }}
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const t = nextCountdown.target;
                  setNextCountdown(null);
                  onSelectItem(t);
                }}
                className="mx-press flex-1 py-1.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[12px] font-medium rounded-sm cursor-pointer"
              >
                Play Now
              </button>
              <button
                type="button"
                onClick={() => setNextCountdown(null)}
                className="mx-press px-3 py-1.5 bg-white/10 hover:bg-white/15 text-white text-[12px] rounded-sm cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mx-fade-in absolute inset-0 z-40 bg-[#0A0D12]/96 flex items-center justify-center p-6">
            <div className="mx-modal-in max-w-md w-full bg-[#121721] border border-white/12 rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="font-display text-[18px] font-semibold text-white">Codec not supported in browser</h2>
                  <p className="text-[13px] text-[#8E9BAE] mt-1.5 leading-relaxed">{errorMsg}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {isNativeAndroidApp() && (
                  <button
                    type="button"
                    onClick={() => {
                      playInNativeEngine({
                        uri: item.nativeUri || item.url,
                        title: item.title,
                        startMs: Math.floor(currentTime * 1000),
                        playbackRate,
                      });
                    }}
                    className="mx-press px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-medium rounded-md cursor-pointer"
                  >
                    Play in Native Engine
                  </button>
                )}
                <button
                  type="button"
                  onClick={onBackToLibrary}
                  className="mx-press px-4 py-2 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[13px] font-medium rounded-md cursor-pointer"
                >
                  Back to Library
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setDrawerTab('info');
                    setDrawerOpen(true);
                  }}
                  className="mx-press px-4 py-2 bg-white/10 hover:bg-white/15 text-white text-[13px] font-medium rounded-md cursor-pointer"
                >
                  Check Device Codecs
                </button>
              </div>
            </div>
          </div>
        )}

        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-50 bg-[#2196F3]/20 border-4 border-dashed border-[#2196F3] flex flex-col items-center justify-center gap-2">
            <Upload className="w-9 h-9 text-white" aria-hidden="true" />
            <p className="font-display text-[20px] font-bold text-white">Drop video or .SRT / .VTT / .ASS subtitle</p>
          </div>
        )}

        {locked && showControls && (
          <div className="mx-fade-in absolute top-5 left-5 z-40">
            <button
              type="button"
              onClick={() => {
                setLocked(false);
                scheduleHideControls();
              }}
              className="mx-press inline-flex items-center gap-2 px-4 py-2 bg-black/85 border border-[#2196F3] text-white text-[13px] font-medium rounded-md cursor-pointer"
            >
              <Unlock className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
              Unlock
            </button>
          </div>
        )}

        {/* Classic MX Player Top Bar */}
        {!locked && (
          <div
            className={`absolute top-0 inset-x-0 z-30 bg-gradient-to-b from-black/90 via-black/50 to-transparent pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] md:pl-[max(1.25rem,env(safe-area-inset-left,0px))] md:pr-[max(1.25rem,env(safe-area-inset-right,0px))] pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-10 flex items-center justify-between gap-2.5 sm:gap-3 transition-opacity duration-200 ${
              showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onBackToLibrary}
                aria-label="Back to library"
                className="mx-press w-9 h-9 flex items-center justify-center text-white hover:bg-white/15 rounded-md shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h1 className="font-display text-[15px] md:text-[17px] font-semibold text-white truncate">
                  {item.title}
                </h1>
                <p className="text-[11px] font-mono tabular-nums text-white/65 truncate">
                  {videoMeta.width > 0 ? `${videoMeta.width}×${videoMeta.height}` : item.folder}
                  {smoothActive ? ` · ${smootherTelemetry.outputFps} FPS` : ''}
                  {sleepRemainingSec !== null ? ` · Sleep ${formatTime(sleepRemainingSec)}` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const next: DecoderMode = decoderMode === 'HW' ? 'HW+' : decoderMode === 'HW+' ? 'SW' : 'HW';
                  setDecoderMode(next);
                  flashToast(`Decoder: ${next} (${engineLabel})`);
                }}
                title="Decoder mode"
                className="mx-press px-2 py-1 text-[11px] font-mono font-semibold border border-white/30 hover:border-[#2196F3] text-white rounded-sm cursor-pointer"
              >
                {decoderMode}
              </button>

              <button
                type="button"
                onClick={() => {
                  if (drawerOpen && drawerTab === 'hdr') {
                    setDrawerOpen(false);
                  } else {
                    setDrawerTab('hdr');
                    setDrawerOpen(true);
                  }
                }}
                title="HDR Enhancement Filter"
                className={`mx-press inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-sm border cursor-pointer ${
                  hdrActive
                    ? 'bg-[#2196F3] border-[#2196F3] text-white'
                    : 'border-white/25 text-white hover:bg-white/12'
                }`}
              >
                HDR
              </button>

              <button
                type="button"
                onClick={() => {
                  if (drawerOpen && drawerTab === 'motion') {
                    setDrawerOpen(false);
                  } else {
                    setDrawerTab('motion');
                    setDrawerOpen(true);
                  }
                }}
                title="30 → 60 FPS Frame Smoothing"
                className={`mx-press inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-sm border cursor-pointer ${
                  frameSmooth.mode !== 'off'
                    ? 'bg-[#2196F3] border-[#2196F3] text-white'
                    : 'border-white/25 text-white hover:bg-white/12'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">FPS</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setBookmarks((prev) => [
                    ...prev,
                    { id: `bm-${Date.now()}`, time: currentTime, label: `Marker ${prev.length + 1}` },
                  ]);
                  flashToast(`Saved bookmark at ${formatTime(currentTime)}`);
                }}
                title="Add timeline bookmark (B)"
                aria-label="Add bookmark"
                className="mx-press hidden sm:flex w-8 h-8 items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
              >
                <Bookmark className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => skipBy(85)}
                title="Skip intro (+85s)"
                aria-label="Skip intro 85 seconds"
                className="mx-press inline-flex items-center gap-0.5 sm:gap-1 px-1.5 sm:px-2 py-1 text-[10.5px] sm:text-[11px] font-mono font-medium border border-white/25 hover:border-[#2196F3] text-white/90 hover:text-white rounded-sm cursor-pointer"
              >
                <FastForward className="w-3 h-3" aria-hidden="true" />
                +85s
              </button>

              <button
                type="button"
                onClick={captureScreenshot}
                title="Save frame screenshot (S)"
                aria-label="Save screenshot"
                className="mx-press hidden sm:flex w-8 h-8 items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
              >
                <Camera className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowShortcuts(true)}
                title="Shortcuts (?)"
                aria-label="Keyboard shortcuts"
                className="mx-press hidden md:flex w-8 h-8 items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
              >
                <Keyboard className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Resume Prompt */}
        {!locked && resumeBannerTime !== null && showControls && (
          <div className="mx-rise-in absolute bottom-28 md:bottom-32 left-4 z-30 flex items-center gap-3 px-4 py-2 bg-[#121721]/95 border border-white/15 rounded-md text-[13px]">
            <span className="tabular-nums">
              Resume from <strong className="font-mono text-[#2196F3]">{formatTime(resumeBannerTime)}</strong>?
            </span>
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) {
                  videoRef.current.currentTime = resumeBannerTime;
                  setCurrentTime(resumeBannerTime);
                }
                setResumeBannerTime(null);
              }}
              className="text-[#2196F3] font-semibold hover:underline cursor-pointer"
            >
              Yes
            </button>
            <button
              type="button"
              onClick={() => setResumeBannerTime(null)}
              aria-label="Dismiss"
              className="text-[#8E9BAE] hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* MX Player Bottom Transport Controls */}
        {!locked && (
          <div
            className={`absolute bottom-0 inset-x-0 z-30 bg-gradient-to-t from-black/95 via-black/65 to-transparent pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] md:pl-[max(1.25rem,env(safe-area-inset-left,0px))] md:pr-[max(1.25rem,env(safe-area-inset-right,0px))] pt-12 pb-[calc(0.875rem+env(safe-area-inset-bottom,0px))] transition-opacity duration-200 ${
              showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* Seekbar + Bookmark Dots */}
            <div className="flex items-center gap-3 mb-2.5">
              <span className="text-[12px] font-mono tabular-nums text-white w-12 shrink-0">
                {formatTime(currentTime)}
              </span>
              <div className="relative flex-1 h-5 flex items-center">
                <div className="absolute inset-x-0 h-[3.5px] bg-white/22 rounded-full overflow-hidden pointer-events-none">
                  <div className="h-full bg-white/30" style={{ width: `${bufferedPct}%` }} />
                  <div className="h-full bg-[#2196F3] absolute top-0 left-0" style={{ width: `${progressPct}%` }} />
                </div>
                {duration > 0 &&
                  bookmarks.map((bm) => (
                    <span
                      key={bm.id}
                      style={{ left: `${Math.min(100, (bm.time / duration) * 100)}%` }}
                      className="pointer-events-none absolute w-1.5 h-1.5 rounded-full bg-amber-400 -translate-x-1/2 z-10"
                      title={bm.label}
                    />
                  ))}
                <input
                  type="range"
                  aria-label="Seek timeline"
                  min={0}
                  max={duration || 100}
                  step={0.1}
                  value={Math.min(currentTime, duration || 100)}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    if (videoRef.current) videoRef.current.currentTime = next;
                    setCurrentTime(next);
                  }}
                  className="relative z-10 w-full mx-slider"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowRemaining((r) => !r)}
                title="Toggle remaining time"
                className="text-[12px] font-mono tabular-nums text-white/80 hover:text-white w-14 text-right shrink-0 cursor-pointer"
              >
                {duration > 0
                  ? showRemaining
                    ? `-${formatTime(Math.max(0, duration - currentTime))}`
                    : formatTime(duration)
                  : '--:--'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 md:gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setLocked(true);
                    setDrawerOpen(false);
                  }}
                  aria-label="Lock controls"
                  title="Lock screen"
                  className="mx-press w-9 h-9 flex items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
                >
                  <Lock className="w-4 h-4" />
                </button>
                {prevItem && (
                  <button
                    type="button"
                    onClick={() => onSelectItem(prevItem)}
                    aria-label="Previous video"
                    className="mx-press w-9 h-9 flex items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="mx-press w-10 h-10 flex items-center justify-center bg-[#2196F3] hover:bg-[#1976D2] text-white rounded-full cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
                </button>
                {nextItem && (
                  <button
                    type="button"
                    onClick={() => onSelectItem(nextItem)}
                    aria-label="Next video"
                    className="mx-press w-9 h-9 flex items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => skipBy(-10)}
                  aria-label="Rewind 10s"
                  className="mx-press hidden sm:flex w-8 h-8 items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => skipBy(10)}
                  aria-label="Forward 10s"
                  className="mx-press hidden sm:flex w-8 h-8 items-center justify-center text-white/85 hover:text-white hover:bg-white/12 rounded-sm cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
                <div className="hidden md:flex items-center gap-1.5 ml-1">
                  <button
                    type="button"
                    onClick={() => {
                      audioEngineRef.current?.resume();
                      if (muted || volume === 0 || volumeBoost === 0) {
                        setMuted(false);
                        if (volume === 0) setVolume(1);
                        if (volumeBoost === 0) setVolumeBoost(1);
                      } else {
                        setMuted(true);
                      }
                    }}
                    aria-label={muted || volume === 0 || volumeBoost === 0 ? 'Unmute' : 'Mute'}
                    className="w-8 h-8 flex items-center justify-center text-white/85 hover:text-white cursor-pointer"
                  >
                    {muted || volume === 0 || volumeBoost === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    aria-label="Volume"
                    min={0}
                    max={eqAvailable ? 3 : 1}
                    step={0.05}
                    value={muted ? 0 : eqAvailable ? volumeBoost : volume}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setMuted(val === 0);
                      if (eqAvailable) setVolumeBoost(val);
                      else setVolume(val);
                    }}
                    className="w-20 mx-slider"
                  />
                </div>
              </div>

              <div className="flex items-center gap-0.5 sm:gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (drawerOpen && drawerTab === 'audio') setDrawerOpen(false);
                    else {
                      setDrawerTab('audio');
                      setDrawerOpen(true);
                    }
                  }}
                  className={`mx-press px-2 py-1.5 rounded-sm inline-flex items-center gap-1 text-[12px] font-medium cursor-pointer ${
                    drawerOpen && drawerTab === 'audio' ? 'bg-[#2196F3] text-white' : 'text-white/90 hover:bg-white/12'
                  }`}
                >
                  <Volume2 className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden md:inline">Sound</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (drawerOpen && drawerTab === 'subtitles') setDrawerOpen(false);
                    else {
                      setDrawerTab('subtitles');
                      setDrawerOpen(true);
                    }
                  }}
                  className={`mx-press px-2 py-1.5 rounded-sm inline-flex items-center gap-1 text-[12px] font-medium cursor-pointer ${
                    drawerOpen && drawerTab === 'subtitles' ? 'bg-[#2196F3] text-white' : 'text-white/90 hover:bg-white/12'
                  }`}
                >
                  <Subtitles className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Subs</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (drawerOpen && drawerTab === 'video') setDrawerOpen(false);
                    else {
                      setDrawerTab('video');
                      setDrawerOpen(true);
                    }
                  }}
                  className={`mx-press px-2 py-1.5 rounded-sm inline-flex items-center gap-1 text-[12px] font-medium cursor-pointer ${
                    drawerOpen && drawerTab === 'video' ? 'bg-[#2196F3] text-white' : 'text-white/90 hover:bg-white/12'
                  }`}
                >
                  <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline font-mono tabular-nums">{playbackRate}x</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const order: AspectMode[] = ['fit', 'fill', '16:9', '21:9', 'stretch'];
                    const idx = order.indexOf(aspectMode);
                    const next = order[(idx + 1) % order.length];
                    setAspectMode(next);
                    const labels: Record<AspectMode, string> = {
                      fit: 'Fit',
                      fill: 'Fill (Crop)',
                      stretch: 'Stretch',
                      '16:9': '16:9',
                      '4:3': '4:3',
                      '21:9': '21:9 Cinema',
                    };
                    flashToast(`Aspect ratio: ${labels[next]}`);
                  }}
                  title="Cycle aspect ratio"
                  aria-label="Cycle aspect ratio"
                  className="mx-press px-2 py-1.5 rounded-sm text-[11px] font-mono font-semibold text-white/90 hover:bg-white/12 cursor-pointer uppercase"
                >
                  {aspectMode === 'stretch' ? 'STR' : aspectMode.toUpperCase()}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (drawerOpen && drawerTab === 'playlist') setDrawerOpen(false);
                    else {
                      setDrawerTab('playlist');
                      setDrawerOpen(true);
                    }
                  }}
                  aria-label="Queue"
                  className={`mx-press w-9 h-9 flex items-center justify-center rounded-sm cursor-pointer ${
                    drawerOpen && drawerTab === 'playlist' ? 'bg-[#2196F3] text-white' : 'text-white/90 hover:bg-white/12'
                  }`}
                >
                  <ListVideo className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void togglePiP()}
                  aria-label="Picture in Picture"
                  className="mx-press hidden sm:flex w-9 h-9 items-center justify-center text-white/90 hover:bg-white/12 rounded-sm cursor-pointer"
                >
                  <PictureInPicture2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void toggleFullscreen()}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  className="mx-press w-9 h-9 flex items-center justify-center text-white/90 hover:bg-white/12 rounded-sm cursor-pointer"
                >
                  {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Pro Inspector Panel */}
      <PlayerInspectorDrawer
        open={drawerOpen}
        activeTab={drawerTab}
        onTabChange={setDrawerTab}
        onClose={() => setDrawerOpen(false)}
        currentItem={item}
        playlist={playlist}
        loopMode={loopMode}
        onChangeLoopMode={setLoopMode}
        onSelectItem={onSelectItem}
        performanceTier={performanceTier}
        engineLabel={engineLabel}
        hdr={hdr}
        onChangeHdr={(patch) => setHdr((prev) => ({ ...prev, ...patch }))}
        onSelectHdrPreset={(mode) => {
          if (mode === 'custom') {
            setHdr((prev) => ({ ...prev, mode: 'custom' }));
          } else {
            setHdr((prev) => ({ ...HDR_PRESETS[mode], compareSplit: mode === 'off' ? false : prev.compareSplit }));
            flashToast(mode === 'off' ? 'HDR filter off' : `HDR preset: ${mode === 'hdr10plus' ? 'HDR10+ Dynamic' : mode === 'dolbyvivid' ? 'Dolby Vivid' : 'Shadow Detail'}`);
          }
        }}
        frameSmooth={frameSmooth}
        onChangeFrameSmooth={(patch) => setFrameSmooth((prev) => ({ ...prev, ...patch }))}
        smootherTelemetry={smootherTelemetry}
        subtitlesEnabled={subtitlesEnabled}
        onToggleSubtitles={() => setSubtitlesEnabled((s) => !s)}
        subtitleLabel={subtitleLabel}
        subtitleCues={subtitleCues}
        subtitleOffsetMs={subtitleOffsetMs}
        onAdjustOffset={(d) => setSubtitleOffsetMs((o) => o + d)}
        onResetOffset={() => setSubtitleOffsetMs(0)}
        onLoadSubtitleFile={(f) => void handleLoadSubFile(f)}
        onExportSubtitles={() => exportSrtWithOffset(subtitleCues, subtitleOffsetMs, subtitleLabel || item.title)}
        onClearSubtitles={() => {
          setSubtitleCues([]);
          setSubtitleLabel('');
          setDialogueLock(false);
          setLockedRange(null);
        }}
        subtitleStyle={subtitleStyle}
        onChangeSubtitleStyle={onChangeSubtitleStyle}
        dialogueLock={dialogueLock}
        onToggleDialogueLock={toggleDialogueLock}
        eqAvailable={eqAvailable}
        eqGains={eqGains}
        eqPresetId={eqPresetId}
        onSelectEqPreset={(id) => {
          const p = EQ_PRESETS.find((x) => x.id === id);
          if (!p) return;
          setEqPresetId(id);
          setEqGains([...p.gains] as EqGains10);
        }}
        onChangeEqBand={(idx, db) => {
          setEqPresetId('custom');
          setEqGains((prev) => {
            const next = [...prev] as EqGains10;
            next[idx] = db;
            return next;
          });
        }}
        bassBoost={bassBoost}
        onChangeBassBoost={setBassBoost}
        nightMode={nightMode}
        onToggleNightMode={() => setNightMode((n) => !n)}
        dialogueClarity={dialogueClarity}
        onToggleDialogueClarity={() => setDialogueClarity((d) => !d)}
        audioDelayMs={audioDelayMs}
        onChangeAudioDelayMs={setAudioDelayMs}
        volumeBoost={volumeBoost}
        onChangeVolumeBoost={setVolumeBoost}
        stereoPan={stereoPan}
        onChangeStereoPan={setStereoPan}
        monoAudio={monoAudio}
        onToggleMono={() => setMonoAudio((m) => !m)}
        audioOnly={audioOnly}
        onToggleAudioOnly={() => setAudioOnly((a) => !a)}
        externalAudioName={externalAudio?.name ?? null}
        onLoadExternalAudio={(file) => {
          const url = URL.createObjectURL(file);
          setExternalAudio((prev) => {
            if (prev) URL.revokeObjectURL(prev.url);
            return { url, name: file.name };
          });
          setAudioWarning(null);
          flashToast(`Synced audio: ${file.name}`);
        }}
        onClearExternalAudio={() => {
          setExternalAudio((prev) => {
            if (prev) URL.revokeObjectURL(prev.url);
            return null;
          });
        }}
        detectedAudioSummary={detectedAudio?.summary ?? null}
        aspectMode={aspectMode}
        onChangeAspect={setAspectMode}
        zoom={zoom}
        onChangeZoom={setZoom}
        rotation={rotation}
        onRotateCw={() => setRotation((r) => (r + 90) % 360)}
        mirrored={mirrored}
        onToggleMirror={() => setMirrored((m) => !m)}
        colorGrading={colorGrading}
        onChangeColor={(patch) => setColorGrading((prev) => ({ ...prev, ...patch }))}
        onResetColor={() => setColorGrading(DEFAULT_COLOR)}
        playbackRate={playbackRate}
        onChangeSpeed={setPlaybackRate}
        onStepFrame={stepFrame}
        loopA={loopA}
        loopB={loopB}
        onSetLoopA={() => setLoopA(currentTime)}
        onSetLoopB={() => {
          if (loopA === null) setLoopA(Math.max(0, currentTime - 5));
          setLoopB(currentTime);
        }}
        onClearLoop={() => {
          setLoopA(null);
          setLoopB(null);
        }}
        sleepRemainingSec={sleepRemainingSec}
        sleepEndOfVideo={sleepEndOfVideo}
        onSetSleepTimer={(val) => {
          if (val === null) {
            setSleepRemainingSec(null);
            setSleepEndOfVideo(false);
          } else if (val === 'end') {
            setSleepRemainingSec(null);
            setSleepEndOfVideo(true);
            flashToast('Will stop at end of video');
          } else {
            setSleepEndOfVideo(false);
            setSleepRemainingSec(val * 60);
            flashToast(`Sleep timer set for ${val} min`);
          }
        }}
        bookmarks={bookmarks}
        onAddBookmark={(label) => {
          setBookmarks((prev) => [
            ...prev,
            { id: `bm-${Date.now()}`, time: currentTime, label: label || `Marker ${prev.length + 1}` },
          ]);
          flashToast(`Bookmark saved at ${formatTime(currentTime)}`);
        }}
        onJumpBookmark={(t) => {
          if (videoRef.current) {
            videoRef.current.currentTime = t;
            setCurrentTime(t);
          }
        }}
        onRemoveBookmark={(id) => setBookmarks((prev) => prev.filter((b) => b.id !== id))}
        videoMeta={videoMeta}
      />

      {showShortcuts && (
        <div
          className="mx-fade-in fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowShortcuts(false)}
        >
          <div
            className="mx-modal-in w-full max-w-md bg-[#121721] border border-white/12 rounded-lg p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <h2 className="font-display text-[17px] font-semibold text-white">Shortcuts &amp; Gestures</h2>
              <button type="button" onClick={() => setShowShortcuts(false)} className="p-1 text-[#8E9BAE] hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <dl className="mt-3 divide-y divide-white/8 text-[13px]">
              {[
                ['Space / K', 'Play / Pause'],
                ['← / → or J / L', 'Skip −10s / +10s'],
                [', / .', 'Step −1 / +1 Frame'],
                ['[ / ]', 'Speed −0.25× / +0.25×'],
                ['Hold Screen', 'Temporary 2.0× Speed'],
                ['Drag Left / Right', 'Brightness / Volume'],
                ['Drag Horizontal', 'Scrub timeline'],
                ['Double-tap Edges', 'Jump −10s / +10s'],
                ['B', 'Add timeline bookmark'],
                ['S', 'Save frame screenshot'],
                ['F', 'Fullscreen'],
                ['P', 'Picture-in-Picture'],
                ['M', 'Mute / Unmute'],
              ].map(([k, d]) => (
                <div key={k} className="py-2 flex justify-between gap-4">
                  <dt className="font-mono text-[#2196F3]">{k}</dt>
                  <dd className="text-[#F4F6FA]">{d}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
