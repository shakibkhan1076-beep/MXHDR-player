export interface NativeVideoRecord {
  id: string;
  title: string;
  folder: string;
  uri: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  width?: number;
  height?: number;
  dateModifiedMs?: number;
}

export interface NativeCapabilities {
  engineName: string;
  dolbyAc3: boolean;
  dolbyEac3: boolean;
  dts: boolean;
  trueHd: boolean;
  autoScanStorage: boolean;
}

interface ClearframeNativeInterface {
  getCapabilities?: () => string;
  scanVideos?: () => string;
  requestAndScanVideos?: () => void;
  playNative?: (uri: string, title: string, startMs: number, playbackRate: number) => boolean;
}

declare global {
  interface Window {
    ClearframeNative?: ClearframeNativeInterface;
    __clearframeOnNativeVideos?: (jsonPayload: string) => void;
  }
}

const DEFAULT_WEB_CAPABILITIES: NativeCapabilities = {
  engineName: 'Web Engine',
  dolbyAc3: false,
  dolbyEac3: false,
  dts: false,
  trueHd: false,
  autoScanStorage: false,
};

export function isNativeAndroidApp(): boolean {
  return typeof window !== 'undefined' && typeof window.ClearframeNative !== 'undefined';
}

export function getNativeCapabilities(): NativeCapabilities {
  if (!isNativeAndroidApp() || typeof window.ClearframeNative?.getCapabilities !== 'function') {
    return DEFAULT_WEB_CAPABILITIES;
  }
  try {
    const raw = window.ClearframeNative.getCapabilities();
    const parsed = JSON.parse(raw) as Partial<NativeCapabilities>;
    return {
      engineName: parsed.engineName || 'LibVLC + Media3',
      dolbyAc3: Boolean(parsed.dolbyAc3),
      dolbyEac3: Boolean(parsed.dolbyEac3),
      dts: Boolean(parsed.dts),
      trueHd: Boolean(parsed.trueHd),
      autoScanStorage: Boolean(parsed.autoScanStorage),
    };
  } catch {
    return {
      engineName: 'LibVLC + Media3',
      dolbyAc3: true,
      dolbyEac3: true,
      dts: true,
      trueHd: true,
      autoScanStorage: true,
    };
  }
}

/**
 * Triggers Android MediaStore scanning via the native APK bridge.
 * Supports both synchronous scanVideos() and async permission-prompt callback requestAndScanVideos().
 */
export function scanNativeDeviceVideos(): Promise<NativeVideoRecord[]> {
  if (!isNativeAndroidApp()) return Promise.resolve([]);

  const bridge = window.ClearframeNative!;
  if (typeof bridge.scanVideos === 'function') {
    try {
      const parsed = JSON.parse(bridge.scanVideos()) as NativeVideoRecord[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return Promise.resolve(parsed);
      }
    } catch {
      // fall through to async permission request
    }
  }

  if (typeof bridge.requestAndScanVideos !== 'function') {
    return Promise.resolve([]);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (rows: NativeVideoRecord[]) => {
      if (settled) return;
      settled = true;
      window.__clearframeOnNativeVideos = undefined;
      resolve(rows);
    };

    const timer = window.setTimeout(() => finish([]), 15000);
    window.__clearframeOnNativeVideos = (jsonPayload: string) => {
      window.clearTimeout(timer);
      try {
        const parsed = JSON.parse(jsonPayload) as NativeVideoRecord[];
        finish(Array.isArray(parsed) ? parsed : []);
      } catch {
        finish([]);
      }
    };

    try {
      bridge.requestAndScanVideos!();
    } catch {
      window.clearTimeout(timer);
      finish([]);
    }
  });
}

/**
 * Launches playback directly inside the native Android LibVLC / Media3 player activity
 * for full hardware video decoding and Dolby AC-3 / E-AC-3 / DTS / TrueHD surround sound.
 */
export function playInNativeEngine(opts: {
  uri: string;
  title: string;
  startMs?: number;
  playbackRate?: number;
}): boolean {
  if (!isNativeAndroidApp() || typeof window.ClearframeNative?.playNative !== 'function') {
    return false;
  }
  try {
    return Boolean(
      window.ClearframeNative.playNative(
        opts.uri,
        opts.title,
        Math.max(0, Math.floor(opts.startMs ?? 0)),
        opts.playbackRate ?? 1
      )
    );
  } catch {
    return false;
  }
}
