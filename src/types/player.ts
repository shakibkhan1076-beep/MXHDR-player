export type MediaSourceKind = 'local' | 'stream';

export interface MediaItem {
  id: string;
  title: string;
  folder: string; // e.g., "Movies", "Downloads", "Streams", or actual folder name
  url: string;
  nativeUri?: string;
  kind: MediaSourceKind;
  fileSizeBytes?: number;
  mimeType?: string;
  duration?: number;
  width?: number;
  height?: number;
  thumbnail?: string;
  favorite?: boolean;
  isPrivate?: boolean;
  isHls?: boolean;
  addedAt: number;
}

export interface CustomPlaylist {
  id: string;
  name: string;
  itemIds: string[];
  createdAt: number;
}

export interface TimelineBookmark {
  id: string;
  time: number;
  label: string;
}

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

export type SubtitleSize = 'sm' | 'md' | 'lg' | 'xl';
export type SubtitleColor = 'white' | 'yellow' | 'cyan';
export type SubtitleBg = 'none' | 'translucent' | 'solid';

export interface SubtitleStyle {
  size: SubtitleSize;
  color: SubtitleColor;
  bg: SubtitleBg;
  raised: boolean;
}

export type AspectMode = 'fit' | 'fill' | 'stretch' | '16:9' | '4:3' | '21:9';
export type LoopMode = 'off' | 'one' | 'all' | 'shuffle';
export type DecoderMode = 'HW' | 'HW+' | 'SW';

export type PerformanceMode = 'auto' | 'lite' | 'balanced' | 'ultra';
export type ResolvedPerformanceTier = 'lite' | 'balanced' | 'ultra';

export type FrameSmoothMode = 'off' | 'smooth30to60' | 'smooth60' | 'ultra120' | 'dejudder';

export interface FrameSmoothSettings {
  mode: FrameSmoothMode;
  strength: number; // 0..100
  sceneCutGuard: boolean;
  antiGhosting: boolean;
  autoScale: boolean;
}

export type HdrMode = 'off' | 'hdr10plus' | 'dolbyvivid' | 'shadowdetail' | 'custom';

export interface HdrSettings {
  mode: HdrMode;
  intensity: number;   // 0..100
  shadowLift: number;  // 0..100
  highlights: number;  // 0..100
  vibrance: number;    // 0..100
  clarity: number;     // 0..100
  compareSplit: boolean;
}

export interface ColorGradingSettings {
  brightness: number; // 0.3..1.8
  contrast: number;   // 0.5..1.8
  saturation: number; // 0..2
  hue: number;        // -180..180
  warmth: number;     // 0..100 sepia night filter
  sharpness: number;  // 0..100 crispness boost
}

export type EqGains10 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface EqPreset {
  id: string;
  label: string;
  gains: EqGains10;
}

export interface WatchHistoryEntry {
  key: string;
  title: string;
  folder: string;
  url?: string;
  kind: MediaSourceKind;
  currentTime: number;
  duration: number;
  playbackRate: number;
  subtitleOffsetMs: number;
  updatedAt: number;
}

export type ThemeMode = 'dark' | 'light';

export interface AppSettings {
  theme: ThemeMode;
  defaultSpeed: number;
  autoPlayNext: boolean;
  autoResume: boolean;
  defaultFrameSmooth: FrameSmoothMode;
  performanceMode: PerformanceMode;
  vaultPin: string | null; // simple 4-digit client-side privacy PIN
  showRemainingTime: boolean;
}
