import type { PerformanceMode, ResolvedPerformanceTier } from '../types/player';
import { getNativeCapabilities, isNativeAndroidApp } from './nativeBridge';

export interface DeviceProfile {
  cores: number;
  memoryGb: number | null;
  reducedMotion: boolean;
  recommendedTier: ResolvedPerformanceTier;
  summaryLabel: string;
}

export interface CodecSupportRow {
  label: string;
  category: 'Video' | 'Audio' | 'Container';
  level: 'Full' | 'Partial' | 'No';
  detail: string;
}

/**
 * Inspects lightweight browser hardware hints to pick the safest default performance tier
 * so older/low-RAM phones stay cool and stutter-free without manual tuning.
 */
export function detectDeviceProfile(): DeviceProfile {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  const memoryGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let recommendedTier: ResolvedPerformanceTier = 'balanced';
  if ((memoryGb !== null && memoryGb <= 3) || cores <= 2) {
    recommendedTier = 'lite';
  } else if ((memoryGb === null || memoryGb >= 8) && cores >= 8) {
    recommendedTier = 'ultra';
  }

  const memText = memoryGb !== null ? ` · ${memoryGb} GB RAM` : '';
  return {
    cores,
    memoryGb,
    reducedMotion,
    recommendedTier,
    summaryLabel: `${cores} cores${memText} (${recommendedTier.toUpperCase()})`,
  };
}

export function resolvePerformanceTier(mode: PerformanceMode): ResolvedPerformanceTier {
  if (mode === 'auto') {
    return detectDeviceProfile().recommendedTier;
  }
  return mode;
}

let cachedCodecRows: CodecSupportRow[] | null = null;

/**
 * Runs real browser codec capability checks via HTMLMediaElement.canPlayType
 * and MediaSource.isTypeSupported — zero fake/hardcoded claims.
 * Results are cached per session because browser decoders do not change at runtime.
 */
export function probeVideoCodecs(): CodecSupportRow[] {
  if (cachedCodecRows) return cachedCodecRows;

  const video = document.createElement('video');
  const mse = typeof window !== 'undefined' && 'MediaSource' in window ? window.MediaSource : null;

  const check = (mime: string): 'Full' | 'Partial' | 'No' => {
    const native = video.canPlayType(mime);
    const mseOk = mse && typeof mse.isTypeSupported === 'function' ? mse.isTypeSupported(mime) : false;
    if (native === 'probably' || mseOk) return 'Full';
    if (native === 'maybe') return 'Partial';
    return 'No';
  };

  const checkAny = (mimes: string[]): 'Full' | 'Partial' | 'No' => {
    let best: 'Full' | 'Partial' | 'No' = 'No';
    for (const mime of mimes) {
      const level = check(mime);
      if (level === 'Full') return 'Full';
      if (level === 'Partial') best = 'Partial';
    }
    return best;
  };

  const nativeCaps = isNativeAndroidApp() ? getNativeCapabilities() : null;
  const dolbyLevel = nativeCaps?.dolbyAc3
    ? 'Full'
    : checkAny([
        'audio/mp4; codecs="ec-3"',
        'audio/mp4; codecs="ac-3"',
        'video/mp4; codecs="avc1.640028, ec-3"',
        'video/mp4; codecs="avc1.640028, ac-3"',
        'audio/eac3',
        'audio/ac3',
      ]);

  cachedCodecRows = [
    {
      label: 'H.264 / AVC',
      category: 'Video',
      level: check('video/mp4; codecs="avc1.640028"'),
      detail: 'Hardware accelerated on almost all devices',
    },
    {
      label: 'H.265 / HEVC',
      category: 'Video',
      level: checkAny(['video/mp4; codecs="hvc1.1.6.L120.90"', 'video/mp4; codecs="hev1.1.6.L120.90"']),
      detail: '4K & HDR efficient codec (device hardware dependent)',
    },
    {
      label: 'VP9',
      category: 'Video',
      level: check('video/webm; codecs="vp9"'),
      detail: 'Smooth 1080p–4K streaming & WebM video',
    },
    {
      label: 'AV1',
      category: 'Video',
      level: check('video/mp4; codecs="av01.0.08M.08"'),
      detail: 'Next-gen high-efficiency codec',
    },
    {
      label: 'MKV Container',
      category: 'Container',
      level: check('video/x-matroska; codecs="avc1.640028"'),
      detail: 'Depends on browser & embedded audio track',
    },
    {
      label: 'HLS (.m3u8)',
      category: 'Container',
      level: video.canPlayType('application/vnd.apple.mpegurl') !== '' || mse !== null ? 'Full' : 'No',
      detail: 'Adaptive streaming via HLS.js / native engine',
    },
    {
      label: 'AAC Audio',
      category: 'Audio',
      level: check('audio/mp4; codecs="mp4a.40.2"'),
      detail: 'Universal MP4 movie audio track',
    },
    {
      label: 'Opus Audio',
      category: 'Audio',
      level: check('audio/webm; codecs="opus"'),
      detail: 'Ultra-clean low-latency WebM audio',
    },
    {
      label: 'FLAC Lossless',
      category: 'Audio',
      level: check('audio/flac'),
      detail: 'Studio lossless audio playback',
    },
    {
      label: 'Dolby AC-3 / E-AC-3',
      category: 'Audio',
      level: dolbyLevel,
      detail: nativeCaps?.dolbyAc3
        ? `Decoded natively via ${nativeCaps.engineName} in APK`
        : dolbyLevel === 'No'
          ? 'Browser limit (licensed codec). APK bridge to LibVLC is ready — or load .mp3/.m4a in Sound.'
          : 'Surround movie audio supported on this device',
    },
  ];

  return cachedCodecRows;
}
