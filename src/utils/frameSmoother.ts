import type { FrameSmoothSettings, ResolvedPerformanceTier } from '../types/player';

export interface SmootherTelemetry {
  outputFps: number;
  sourceFps: number;
  renderMs: number;
  renderWidth: number;
  isSceneCut: boolean;
  antiGhostActive: boolean;
  ready: boolean;
  blockedByCors: boolean;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    cb: (now: number, meta: { mediaTime: number; presentedFrames: number }) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const TIER_BUDGET: Record<
  ResolvedPerformanceTier,
  { startCap: number; minCap: number; maxCap: number; targetMs: number }
> = {
  lite: { startCap: 640, minCap: 384, maxCap: 960, targetMs: 7.5 },
  balanced: { startCap: 1280, minCap: 640, maxCap: 1600, targetMs: 9.0 },
  ultra: { startCap: 1600, minCap: 854, maxCap: 1920, targetMs: 11.0 },
};

function getSrgb2DContext(
  canvas: HTMLCanvasElement,
  opts: CanvasRenderingContext2DSettings = {}
): CanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext('2d', { colorSpace: 'srgb', ...opts });
    if (ctx) return ctx;
  } catch {
    // Older browsers without colorSpace option support
  }
  return canvas.getContext('2d', opts);
}

/**
 * Bright, zero-darkening real-time temporal frame smoothing engine (15/24/30 fps -> 60/120 Hz).
 *
 * Key design choices:
 * - Keeps the native <video> element 100% opaque and hardware-decoded underneath so video
 *   brightness, sharpness, and OS/GPU color tone-mapping are NEVER lost.
 * - Draws ONLY the translucent previous frame onto the transparent overlay canvas during
 *   inter-frame intervals (and clears completely on pauses, cuts, and seek transitions).
 * - Rejects corrupted/black decoder frames before they can pollute blending.
 * - Scales internal resolution dynamically based on device tier for smooth low-end playback.
 */
export class FrameSmootherEngine {
  private prevCanvas: HTMLCanvasElement;
  private prevCtx: CanvasRenderingContext2D | null;
  private currCanvas: HTMLCanvasElement;
  private currCtx: CanvasRenderingContext2D | null;
  private probeCanvas: HTMLCanvasElement;
  private probeCtx: CanvasRenderingContext2D | null;
  private prevLuma: Float32Array | null = null;
  private prevMeanLuma = -1;

  private lastVideoTime = -1;
  private lastPresentedFrames = -1;
  private lastNewFrameAt = 0;
  private avgFrameIntervalMs = 1000 / 30;
  private lastGlobalMotion = 0;
  private isSceneCut = false;
  private antiGhostActive = false;
  private framesCaptured = 0;
  private blockedByCors = false;
  private hasDrawnOverlay = false;

  private adaptiveMaxWidth = 1280;
  private avgRenderMs = 2.0;
  private rafId: number | null = null;
  private rvfcId: number | null = null;
  private activeVideo: VideoWithRVFC | null = null;

  private outputTimestamps: number[] = [];
  private sourceTimestamps: number[] = [];
  private lastReportAt = 0;
  private pendingNewFrame = false;

  constructor() {
    this.prevCanvas = document.createElement('canvas');
    this.prevCtx = getSrgb2DContext(this.prevCanvas);
    this.currCanvas = document.createElement('canvas');
    this.currCtx = getSrgb2DContext(this.currCanvas);

    this.probeCanvas = document.createElement('canvas');
    this.probeCanvas.width = 32;
    this.probeCanvas.height = 18;
    this.probeCtx = getSrgb2DContext(this.probeCanvas, { willReadFrequently: true });
  }

  private sampleMotionStats(video: HTMLVideoElement): {
    meanLuma: number;
    meanDiff: number;
    highDiffRatio: number;
  } {
    if (!this.probeCtx) return { meanLuma: 128, meanDiff: 0, highDiffRatio: 0 };
    try {
      this.probeCtx.drawImage(video, 0, 0, 32, 18);
      const data = this.probeCtx.getImageData(0, 0, 32, 18).data;
      const len = 32 * 18;
      const luma = new Float32Array(len);
      let lumaSum = 0;
      let diffSum = 0;
      let highBlocks = 0;

      for (let i = 0; i < len; i++) {
        const idx = i * 4;
        const y = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
        luma[i] = y;
        lumaSum += y;
        if (this.prevLuma) {
          const d = Math.abs(y - this.prevLuma[i]);
          diffSum += d;
          if (d > 26) highBlocks++;
        }
      }

      const meanLuma = lumaSum / len;
      this.prevLuma = luma;
      return {
        meanLuma,
        meanDiff: diffSum / len,
        highDiffRatio: highBlocks / len,
      };
    } catch {
      this.blockedByCors = true;
      return { meanLuma: 128, meanDiff: 0, highDiffRatio: 0 };
    }
  }

  private clearOverlay(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) {
    if (!this.hasDrawnOverlay) return;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.hasDrawnOverlay = false;
  }

  start(
    video: HTMLVideoElement,
    outputCanvas: HTMLCanvasElement,
    getSettings: () => FrameSmoothSettings,
    onTelemetry: (t: SmootherTelemetry) => void,
    tier: ResolvedPerformanceTier = 'balanced'
  ) {
    this.stop();
    const budget = TIER_BUDGET[tier];
    const v = video as VideoWithRVFC;
    this.activeVideo = v;
    this.blockedByCors = false;
    this.framesCaptured = 0;
    this.lastVideoTime = -1;
    this.lastPresentedFrames = -1;
    this.prevMeanLuma = -1;
    this.outputTimestamps = [];
    this.sourceTimestamps = [];
    this.adaptiveMaxWidth = budget.startCap;
    this.avgRenderMs = 2.0;
    this.pendingNewFrame = false;
    this.hasDrawnOverlay = false;

    const outCtx = getSrgb2DContext(outputCanvas, { alpha: true });
    if (!outCtx) return;

    const quality: ImageSmoothingQuality = tier === 'lite' ? 'medium' : 'high';
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = quality;
    if (this.currCtx) {
      this.currCtx.imageSmoothingEnabled = true;
      this.currCtx.imageSmoothingQuality = quality;
    }
    if (this.prevCtx) {
      this.prevCtx.imageSmoothingEnabled = true;
      this.prevCtx.imageSmoothingQuality = quality;
    }

    const hasRVFC = typeof v.requestVideoFrameCallback === 'function';

    const scheduleRVFC = () => {
      if (!hasRVFC || !this.activeVideo) return;
      this.rvfcId = this.activeVideo.requestVideoFrameCallback!((now, meta) => {
        if (getSettings().mode === 'off') return;
        const isFreshFrame =
          meta.presentedFrames !== this.lastPresentedFrames ||
          Math.abs(meta.mediaTime - this.lastVideoTime) > 0.004;
        if (isFreshFrame) {
          this.pendingNewFrame = true;
          if (this.lastNewFrameAt > 0) {
            const dt = now - this.lastNewFrameAt;
            if (dt > 8 && dt < 250) {
              this.avgFrameIntervalMs = this.avgFrameIntervalMs * 0.78 + dt * 0.22;
            }
          }
          this.lastNewFrameAt = now;
          this.lastVideoTime = meta.mediaTime;
          this.lastPresentedFrames = meta.presentedFrames;
          this.sourceTimestamps.push(now);
        }
        scheduleRVFC();
      });
    };

    if (hasRVFC) scheduleRVFC();

    const tick = (now: number) => {
      const settings = getSettings();
      if (settings.mode === 'off') {
        this.clearOverlay(outCtx, outputCanvas);
        this.rafId = null;
        return;
      }

      const renderStart = performance.now();
      const vw = video.videoWidth;
      const vh = video.videoHeight;

      if (vw > 0 && vh > 0 && video.readyState >= 2 && !video.ended) {
        const capW = settings.autoScale ? this.adaptiveMaxWidth : budget.maxCap;
        const scale = vw > capW ? capW / vw : 1;
        const targetW = Math.max(2, Math.round(vw * scale));
        const targetH = Math.max(2, Math.round(vh * scale));

        if (outputCanvas.width !== targetW || outputCanvas.height !== targetH) {
          outputCanvas.width = targetW;
          outputCanvas.height = targetH;
          this.prevCanvas.width = targetW;
          this.prevCanvas.height = targetH;
          this.currCanvas.width = targetW;
          this.currCanvas.height = targetH;
          outCtx.imageSmoothingEnabled = true;
          outCtx.imageSmoothingQuality = quality;
          this.framesCaptured = 0;
          this.hasDrawnOverlay = false;
        }

        let captureFrame = this.pendingNewFrame;
        if (!hasRVFC) {
          const vt = video.currentTime;
          if (Math.abs(vt - this.lastVideoTime) > 0.004) {
            captureFrame = true;
            if (this.lastNewFrameAt > 0) {
              const dt = now - this.lastNewFrameAt;
              if (dt > 8 && dt < 250) {
                this.avgFrameIntervalMs = this.avgFrameIntervalMs * 0.78 + dt * 0.22;
              }
            }
            this.lastNewFrameAt = now;
            this.lastVideoTime = vt;
            this.sourceTimestamps.push(now);
          }
        }
        this.pendingNewFrame = false;

        if ((captureFrame || this.framesCaptured === 0) && !this.blockedByCors) {
          const stats = this.sampleMotionStats(video);
          // Reject black/glitched decoder frames so they never darken inter-frame blending
          const isGlitchBlackFrame =
            this.framesCaptured > 0 && this.prevMeanLuma > 14 && stats.meanLuma < 1.8;

          if (!this.blockedByCors && !isGlitchBlackFrame) {
            this.lastGlobalMotion = stats.meanDiff;
            this.isSceneCut = settings.sceneCutGuard && stats.meanDiff > 28;
            this.antiGhostActive =
              settings.antiGhosting &&
              !this.isSceneCut &&
              (stats.highDiffRatio > 0.22 || stats.meanDiff > 15);
            this.prevMeanLuma = stats.meanLuma;

            if (this.framesCaptured > 0 && this.prevCtx) {
              this.prevCtx.globalCompositeOperation = 'copy';
              this.prevCtx.drawImage(this.currCanvas, 0, 0);
            }
            if (this.currCtx) {
              try {
                this.currCtx.globalCompositeOperation = 'copy';
                this.currCtx.drawImage(video, 0, 0, targetW, targetH);
                this.framesCaptured++;
              } catch {
                this.blockedByCors = true;
              }
            }
          }
        }

        if (this.framesCaptured >= 2 && !this.blockedByCors && !video.paused && !video.seeking) {
          const elapsed = now - this.lastNewFrameAt;
          const interval = Math.max(12, this.avgFrameIntervalMs);
          const rawPhase = Math.max(0, Math.min(1, elapsed / interval));
          // Smoothstep interpolation curve fades out the previous frame cleanly across the interval
          const phase = rawPhase * rawPhase * (3 - 2 * rawPhase);

          const userStrength = settings.strength / 100;
          let modeCap = 0.48;
          if (settings.mode === 'smooth30to60') modeCap = 0.44;
          else if (settings.mode === 'ultra120') modeCap = 0.52;
          else if (settings.mode === 'dejudder') modeCap = 0.34;

          let motionAttenuation = 1.0;
          if (settings.antiGhosting) {
            if (this.lastGlobalMotion > 22) motionAttenuation = 0.24;
            else if (this.lastGlobalMotion > 14) motionAttenuation = 0.52;
            else if (this.lastGlobalMotion > 9) motionAttenuation = 0.78;
          }

          const showPrevWeight = this.isSceneCut
            ? 0
            : Math.max(0, Math.min(modeCap, (1 - phase) * userStrength * motionAttenuation));

          if (showPrevWeight > 0.025) {
            outCtx.globalCompositeOperation = 'source-over';
            outCtx.globalAlpha = 1;
            outCtx.clearRect(0, 0, targetW, targetH);
            outCtx.globalAlpha = showPrevWeight;
            outCtx.drawImage(this.prevCanvas, 0, 0);
            outCtx.globalAlpha = 1;
            this.hasDrawnOverlay = true;
          } else {
            this.clearOverlay(outCtx, outputCanvas);
          }

          this.outputTimestamps.push(now);
        } else {
          // Pure 100% native <video> brightness during pause, seek, startup, or scene cut
          this.clearOverlay(outCtx, outputCanvas);
        }
      } else {
        this.clearOverlay(outCtx, outputCanvas);
      }

      const renderMs = performance.now() - renderStart;
      this.avgRenderMs = this.avgRenderMs * 0.85 + renderMs * 0.15;
      if (settings.autoScale && !video.paused && this.framesCaptured > 12) {
        if (this.avgRenderMs > budget.targetMs && this.adaptiveMaxWidth > budget.minCap) {
          this.adaptiveMaxWidth = Math.max(budget.minCap, this.adaptiveMaxWidth - 140);
        } else if (
          this.avgRenderMs < budget.targetMs * 0.45 &&
          this.adaptiveMaxWidth < budget.maxCap
        ) {
          this.adaptiveMaxWidth = Math.min(budget.maxCap, this.adaptiveMaxWidth + 80);
        }
      }

      const cutoff = now - 1000;
      while (this.outputTimestamps.length && this.outputTimestamps[0] < cutoff) {
        this.outputTimestamps.shift();
      }
      while (this.sourceTimestamps.length && this.sourceTimestamps[0] < cutoff) {
        this.sourceTimestamps.shift();
      }

      if (now - this.lastReportAt > 250) {
        this.lastReportAt = now;
        onTelemetry({
          outputFps: this.outputTimestamps.length,
          sourceFps: this.sourceTimestamps.length,
          renderMs: Number(this.avgRenderMs.toFixed(1)),
          renderWidth: outputCanvas.width,
          isSceneCut: this.isSceneCut,
          antiGhostActive: this.antiGhostActive,
          ready: this.framesCaptured >= 2 && !this.blockedByCors,
          blockedByCors: this.blockedByCors,
        });
      }

      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.rvfcId !== null && this.activeVideo?.cancelVideoFrameCallback) {
      try {
        this.activeVideo.cancelVideoFrameCallback(this.rvfcId);
      } catch {
        // ignore
      }
      this.rvfcId = null;
    }
    this.activeVideo = null;
    this.framesCaptured = 0;
    this.prevLuma = null;
    this.prevMeanLuma = -1;
    this.pendingNewFrame = false;
    this.hasDrawnOverlay = false;
  }
}
