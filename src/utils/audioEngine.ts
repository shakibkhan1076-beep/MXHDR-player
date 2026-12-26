import type { EqGains10, EqPreset } from '../types/player';

export const EQ_FREQUENCIES = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_LABELS = ['31', '63', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const;

export const DEFAULT_EQ_GAINS: EqGains10 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: 'Flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'cinema', label: 'Cinema', gains: [4, 5, 3, 1, -1, 0, 2, 4, 4, 3] },
  { id: 'dialogue', label: 'Night Voice', gains: [-6, -5, -3, 0, 3, 5, 6, 4, 1, -1] },
  { id: 'bass', label: 'Bass Boost', gains: [7, 8, 6, 3, 0, -1, -1, 1, 2, 2] },
  { id: 'action', label: 'Action', gains: [6, 7, 4, 1, -2, -1, 2, 5, 6, 4] },
  { id: 'vocal', label: 'Vocal', gains: [-3, -2, 0, 2, 5, 6, 5, 3, 1, 0] },
  { id: 'headphones', label: 'Headphones', gains: [3, 4, 2, -1, 0, 1, 3, 4, 5, 4] },
  { id: 'surround', label: 'Wide', gains: [3, 2, 0, -1, 0, 2, 4, 5, 6, 5] },
];

/**
 * Studio-grade client-side Web Audio processing graph:
 *   source -> rumble high-pass -> bass shelf -> dialogue peaking -> 10-band EQ
 *          -> lip-sync delay -> night-mode dynamics compressor -> stereo panner
 *          -> gain boost (up to 300%) -> soft peak limiter -> destination
 *
 * Uses smooth exponential/target ramps to avoid audible pops or crackles while adjusting sliders.
 * Attaches only to local blob URLs so non-CORS network streams never lose audio.
 */
export class VideoAudioEngine {
  private ctx: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private bassShelf: BiquadFilterNode | null = null;
  private vocalPeak: BiquadFilterNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private delayNode: DelayNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private panner: StereoPannerNode | null = null;
  private gainNode: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private attachedEl: HTMLVideoElement | null = null;
  public ready = false;
  public failed = false;

  attach(videoEl: HTMLVideoElement): boolean {
    if (this.attachedEl === videoEl && this.ready) return true;
    if (this.failed) return false;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        this.failed = true;
        return false;
      }

      if (!this.ctx) {
        try {
          this.ctx = new AudioCtx({ latencyHint: 'playback' });
        } catch {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }

      if (!this.source) {
        this.source = this.ctx.createMediaElementSource(videoEl);

        // High-pass rumble filter (active gently when dialogue clarity is enabled)
        this.highpass = this.ctx.createBiquadFilter();
        this.highpass.type = 'highpass';
        this.highpass.frequency.value = 20;
        this.highpass.Q.value = 0.7;

        // Dedicated sub-bass shelf for punch on small phone/laptop speakers
        this.bassShelf = this.ctx.createBiquadFilter();
        this.bassShelf.type = 'lowshelf';
        this.bassShelf.frequency.value = 80;
        this.bassShelf.gain.value = 0;

        // Presence boost around 2.6 kHz for crisp movie speech
        this.vocalPeak = this.ctx.createBiquadFilter();
        this.vocalPeak.type = 'peaking';
        this.vocalPeak.frequency.value = 2600;
        this.vocalPeak.Q.value = 1.1;
        this.vocalPeak.gain.value = 0;

        // 10-band Graphic Equalizer
        this.filters = EQ_FREQUENCIES.map((freq, index) => {
          const filter = this.ctx!.createBiquadFilter();
          filter.type =
            index === 0 ? 'lowshelf' : index === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
          filter.frequency.value = freq;
          filter.Q.value = index === 0 || index === EQ_FREQUENCIES.length - 1 ? 0.7 : 1.35;
          filter.gain.value = 0;
          return filter;
        });

        // Audio lip-sync delay node (0..500 ms)
        this.delayNode = this.ctx.createDelay(0.6);
        this.delayNode.delayTime.value = 0;

        // Night Mode / Dynamics Compressor (lifts whispers, tames explosions)
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = 0;
        this.compressor.knee.value = 24;
        this.compressor.ratio.value = 1;
        this.compressor.attack.value = 0.008;
        this.compressor.release.value = 0.22;

        // Stereo Balance / Pan
        this.panner = this.ctx.createStereoPanner();
        this.panner.pan.value = 0;

        // Volume Boost (0..300%)
        this.gainNode = this.ctx.createGain();
        this.gainNode.gain.value = 1;

        // Transparent Peak Limiter prevents harsh clipping during 200-300% boost
        this.limiter = this.ctx.createDynamicsCompressor();
        this.limiter.threshold.value = -1.0;
        this.limiter.knee.value = 6;
        this.limiter.ratio.value = 14;
        this.limiter.attack.value = 0.003;
        this.limiter.release.value = 0.1;

        let node: AudioNode = this.source;
        node.connect(this.highpass);
        node = this.highpass;
        node.connect(this.bassShelf);
        node = this.bassShelf;
        node.connect(this.vocalPeak);
        node = this.vocalPeak;

        for (const filter of this.filters) {
          node.connect(filter);
          node = filter;
        }

        node.connect(this.delayNode);
        this.delayNode.connect(this.compressor);
        this.compressor.connect(this.panner);
        this.panner.connect(this.gainNode);
        this.gainNode.connect(this.limiter);
        this.limiter.connect(this.ctx.destination);
      }

      this.attachedEl = videoEl;
      this.ready = true;
      return true;
    } catch {
      this.failed = true;
      return false;
    }
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  private smoothSet(param: AudioParam, value: number, tc = 0.025) {
    if (!this.ctx || this.ctx.state !== 'running') {
      param.value = value;
      return;
    }
    param.setTargetAtTime(value, this.ctx.currentTime, tc);
  }

  setGains(gains: EqGains10) {
    if (!this.ready || this.filters.length !== 10) return;
    gains.forEach((db, i) => {
      this.smoothSet(this.filters[i].gain, Math.max(-12, Math.min(12, db)));
    });
  }

  setBassBoost(db: number) {
    if (!this.bassShelf) return;
    this.smoothSet(this.bassShelf.gain, Math.max(0, Math.min(10, db)));
  }

  setDialogueClarity(enabled: boolean) {
    if (!this.highpass || !this.vocalPeak) return;
    this.smoothSet(this.highpass.frequency, enabled ? 90 : 20);
    this.smoothSet(this.vocalPeak.gain, enabled ? 4.5 : 0);
  }

  setNightMode(enabled: boolean) {
    if (!this.compressor) return;
    this.smoothSet(this.compressor.threshold, enabled ? -26 : 0);
    this.smoothSet(this.compressor.ratio, enabled ? 6 : 1);
    this.smoothSet(this.compressor.knee, enabled ? 30 : 24);
  }

  setAudioDelayMs(ms: number) {
    if (!this.delayNode) return;
    const clampedSec = Math.max(0, Math.min(0.5, ms / 1000));
    this.smoothSet(this.delayNode.delayTime, clampedSec, 0.04);
  }

  setPan(pan: number) {
    if (!this.panner) return;
    this.smoothSet(this.panner.pan, Math.max(-1, Math.min(1, pan)));
  }

  setMono(mono: boolean) {
    if (!this.gainNode) return;
    this.gainNode.channelCountMode = mono ? 'explicit' : 'max';
    this.gainNode.channelCount = mono ? 1 : 2;
  }

  setBoost(multiplier: number) {
    if (!this.gainNode) return;
    this.smoothSet(this.gainNode.gain, Math.max(0, Math.min(3, multiplier)), 0.015);
  }

  dispose() {
    try {
      this.source?.disconnect();
      this.highpass?.disconnect();
      this.bassShelf?.disconnect();
      this.vocalPeak?.disconnect();
      this.filters.forEach((f) => f.disconnect());
      this.delayNode?.disconnect();
      this.compressor?.disconnect();
      this.panner?.disconnect();
      this.gainNode?.disconnect();
      this.limiter?.disconnect();
      if (this.ctx) void this.ctx.close();
    } catch {
      // Ignore teardown errors
    }
    this.ctx = null;
    this.source = null;
    this.highpass = null;
    this.bassShelf = null;
    this.vocalPeak = null;
    this.filters = [];
    this.delayNode = null;
    this.compressor = null;
    this.panner = null;
    this.gainNode = null;
    this.limiter = null;
    this.attachedEl = null;
    this.ready = false;
  }
}
