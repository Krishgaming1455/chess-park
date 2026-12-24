export type SoundEffect =
  | 'move'
  | 'capture'
  | 'check'
  | 'castle'
  | 'promote'
  | 'gameStart'
  | 'gameEnd'
  | 'lowTime'
  | 'challenge'
  | 'offer'
  | 'premove';

export type SoundTheme = 'wood' | 'glass' | 'tournament';
export type SoundThemePreference = 'auto' | SoundTheme;

const MAX_RESUME_WAIT_MS = 250;

type StandardSampleKey = 'move' | 'capture' | 'lowTime' | 'challenge';

const STANDARD_SOUND_FILES: Record<StandardSampleKey, string> = {
  move: '/sounds/standard/Move.mp3',
  capture: '/sounds/standard/Capture.mp3',
  lowTime: '/sounds/standard/LowTime.mp3',
  challenge: '/sounds/standard/GenericNotify.mp3',
};

class SoundService {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseCache = new Map<string, AudioBuffer>();
  private sampleBuffers = new Map<StandardSampleKey, AudioBuffer>();
  private samplesPreloaded = false;
  private enabled = true;
  private volume = 0.8;
  private soundTheme: SoundTheme = 'tournament';
  private themePreference: SoundThemePreference = 'auto';
  private boardTheme = 'emerald';
  private unlockAttached = false;

  constructor() {
    if (typeof window !== 'undefined' && !this.unlockAttached) {
      this.unlockAttached = true;
      const unlock = () => {
        const ctx = this.ensureContext();
        if (ctx && ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
      };
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock, { passive: true });
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public setVolume(volumePercent: number): void {
    const clamped = Math.max(0, Math.min(100, volumePercent));
    this.volume = clamped / 100;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    }
  }

  public setBoardTheme(boardTheme: string): void {
    this.boardTheme = boardTheme;
    if (this.themePreference === 'auto') {
      this.soundTheme = this.resolveBoardTheme(boardTheme);
    }
  }

  public setSoundTheme(theme: SoundTheme): void {
    this.themePreference = theme;
    this.soundTheme = theme;
  }

  public setSoundThemePreference(
    themePref: SoundThemePreference,
    boardTheme?: string,
  ): void {
    this.themePreference = themePref;
    if (boardTheme !== undefined) {
      this.boardTheme = boardTheme;
    }
    this.soundTheme =
      themePref === 'auto'
        ? this.resolveBoardTheme(this.boardTheme)
        : themePref;
  }

  private resolveBoardTheme(boardTheme: string): SoundTheme {
    switch (boardTheme) {
      case 'brown':
      case 'custom':
        return 'wood';
      case 'slate':
        return 'glass';
      case 'emerald':
      default:
        return 'tournament';
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx && !this.samplesPreloaded) {
      this.samplesPreloaded = true;
      void this.preloadSamples(this.ctx);
    }
    return this.ctx;
  }

  private async preloadSamples(ctx: AudioContext): Promise<void> {
    const entries = Object.entries(STANDARD_SOUND_FILES) as [
      StandardSampleKey,
      string,
    ][];
    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arrayBuf = await res.arrayBuffer();
          const audioBuf = await ctx.decodeAudioData(arrayBuf);
          this.sampleBuffers.set(key, audioBuf);
        } catch {
          // Fallback to Web Audio synthesis if offline or decode fails
        }
      }),
    );
  }

  private playSample(
    ctx: AudioContext,
    out: AudioNode,
    key: StandardSampleKey,
    delaySec = 0,
    gainScale = 1,
  ): boolean {
    const buffer = this.sampleBuffers.get(key);
    if (!buffer) return false;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      if (gainScale !== 1) {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(gainScale, ctx.currentTime + delaySec);
        source.connect(gain);
        gain.connect(out);
      } else {
        source.connect(out);
      }
      source.start(ctx.currentTime + delaySec);
      return true;
    } catch {
      return false;
    }
  }

  private getNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const key = `${ctx.sampleRate}:${durationSec.toFixed(3)}`;
    const cached = this.noiseCache.get(key);
    if (cached) return cached;

    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleCount * 0.28));
    }
    this.noiseCache.set(key, buffer);
    return buffer;
  }

  private tone(
    ctx: AudioContext,
    out: AudioNode,
    freq: number,
    durationSec: number,
    type: OscillatorType = 'triangle',
    gainPeak = 0.12,
    delaySec = 0,
  ): void {
    try {
      const start = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.002, gainPeak), start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durationSec);

      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + durationSec + 0.015);
    } catch {
      // Ignore Web Audio errors
    }
  }

  private woodThud(
    ctx: AudioContext,
    out: AudioNode,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    gainPeak = 0.16,
    delaySec = 0,
  ): void {
    try {
      const start = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(startFreq, start);
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(40, endFreq),
        start + durationSec,
      );

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(Math.max(0.002, gainPeak), start + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durationSec);

      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + durationSec + 0.015);
    } catch {
      // Ignore Web Audio errors
    }
  }

  private woodSnap(
    ctx: AudioContext,
    out: AudioNode,
    filterFreq: number,
    durationSec: number,
    gainPeak = 0.14,
    delaySec = 0,
  ): void {
    try {
      const start = ctx.currentTime + delaySec;
      const buffer = this.getNoiseBuffer(ctx, durationSec);
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(filterFreq, start);
      filter.Q.setValueAtTime(1.4, start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0.002, gainPeak), start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durationSec);

      source.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      source.start(start);
    } catch {
      // Ignore Web Audio errors
    }
  }

  public play(effect: SoundEffect): void {
    if (!this.enabled || this.volume <= 0) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    if (ctx.state === 'suspended') {
      const requestedAt = performance.now();
      void ctx
        .resume()
        .then(() => {
          if (
            performance.now() - requestedAt <= MAX_RESUME_WAIT_MS &&
            ctx.state === 'running' &&
            this.masterGain
          ) {
            this.dispatchEffect(ctx, this.masterGain, effect);
          }
        })
        .catch(() => {});
      return;
    }

    this.dispatchEffect(ctx, this.masterGain, effect);
  }

  private dispatchEffect(
    ctx: AudioContext,
    out: AudioNode,
    effect: SoundEffect,
  ): void {
    const theme = this.soundTheme;
    switch (effect) {
      case 'move':
        if (theme === 'glass') {
          this.woodSnap(ctx, out, 3200, 0.018, 0.06);
          this.tone(ctx, out, 1320, 0.06, 'sine', 0.09);
          this.tone(ctx, out, 1980, 0.045, 'sine', 0.045, 0.005);
        } else if (this.playSample(ctx, out, 'move')) {
          break;
        } else if (theme === 'wood') {
          this.woodSnap(ctx, out, 900, 0.024, 0.085);
          this.woodThud(ctx, out, 260, 115, 0.055, 0.17);
          this.woodThud(ctx, out, 150, 75, 0.04, 0.09, 0.004);
        } else {
          this.woodSnap(ctx, out, 1250, 0.02, 0.06);
          this.woodThud(ctx, out, 310, 140, 0.052, 0.15);
        }
        break;
      case 'capture':
        if (theme === 'glass') {
          this.woodSnap(ctx, out, 3800, 0.036, 0.13);
          this.tone(ctx, out, 1560, 0.085, 'sine', 0.11);
          this.tone(ctx, out, 2340, 0.07, 'sine', 0.07, 0.015);
        } else if (this.playSample(ctx, out, 'capture')) {
          break;
        } else if (theme === 'wood') {
          this.woodSnap(ctx, out, 1200, 0.045, 0.18);
          this.woodThud(ctx, out, 210, 80, 0.072, 0.21);
          this.woodThud(ctx, out, 125, 58, 0.05, 0.11, 0.008);
        } else {
          this.woodSnap(ctx, out, 1550, 0.04, 0.16);
          this.woodThud(ctx, out, 265, 100, 0.062, 0.17);
        }
        break;
      case 'castle':
        if (theme === 'glass') {
          this.woodSnap(ctx, out, 3000, 0.016, 0.05);
          this.tone(ctx, out, 1240, 0.06, 'sine', 0.085);
          this.tone(ctx, out, 1660, 0.075, 'sine', 0.095, 0.075);
        } else if (
          this.playSample(ctx, out, 'move') &&
          this.playSample(ctx, out, 'move', 0.08, 0.9)
        ) {
          break;
        } else if (theme === 'wood') {
          this.woodSnap(ctx, out, 880, 0.02, 0.07);
          this.woodThud(ctx, out, 250, 110, 0.05, 0.15);
          this.woodSnap(ctx, out, 960, 0.02, 0.07, 0.075);
          this.woodThud(ctx, out, 300, 130, 0.055, 0.16, 0.075);
        } else {
          this.woodThud(ctx, out, 290, 140, 0.048, 0.13);
          this.woodThud(ctx, out, 360, 170, 0.058, 0.14, 0.072);
        }
        break;
      case 'promote':
        if (theme === 'glass') {
          this.tone(ctx, out, 1175, 0.07, 'sine', 0.08);
          this.tone(ctx, out, 1568, 0.08, 'sine', 0.09, 0.055);
          this.tone(ctx, out, 2093, 0.12, 'sine', 0.1, 0.11);
        } else if (theme === 'wood') {
          this.woodThud(ctx, out, 270, 120, 0.045, 0.12);
          this.tone(ctx, out, 523, 0.07, 'triangle', 0.085, 0.02);
          this.tone(ctx, out, 659, 0.08, 'triangle', 0.09, 0.075);
          this.tone(ctx, out, 784, 0.12, 'triangle', 0.095, 0.13);
        } else {
          this.tone(ctx, out, 587, 0.065, 'triangle', 0.085);
          this.tone(ctx, out, 784, 0.08, 'triangle', 0.09, 0.06);
          this.tone(ctx, out, 1046, 0.12, 'sine', 0.1, 0.12);
        }
        break;
      case 'check':
        if (theme === 'glass') {
          this.tone(ctx, out, 1046, 0.11, 'sine', 0.09);
          this.tone(ctx, out, 1568, 0.13, 'sine', 0.07, 0.055);
        } else if (theme === 'wood') {
          this.woodThud(ctx, out, 240, 110, 0.045, 0.11);
          this.tone(ctx, out, 440, 0.075, 'triangle', 0.08, 0.015);
          this.tone(ctx, out, 554, 0.095, 'triangle', 0.07, 0.065);
        } else {
          this.woodThud(ctx, out, 280, 130, 0.04, 0.1);
          this.tone(ctx, out, 523, 0.07, 'triangle', 0.075, 0.015);
          this.tone(ctx, out, 659, 0.09, 'triangle', 0.065, 0.065);
        }
        break;
      case 'premove':
        this.woodSnap(ctx, out, 2100, 0.014, 0.045);
        this.tone(ctx, out, 620, 0.032, 'sine', 0.05);
        break;
      case 'offer':
        this.tone(ctx, out, 523, 0.07, 'sine', 0.08);
        this.tone(ctx, out, 659, 0.1, 'sine', 0.08, 0.065);
        break;
      case 'gameStart': {
        // Staggered wooden piece cascade landing on the board + punchy opening accent
        const drops =
          theme === 'glass'
            ? [
                { delay: 0.0, thudHi: 340, thudLo: 140, snapFreq: 3100, gain: 0.16 },
                { delay: 0.052, thudHi: 410, thudLo: 165, snapFreq: 3600, gain: 0.14 },
                { delay: 0.098, thudHi: 310, thudLo: 130, snapFreq: 2800, gain: 0.18 },
                { delay: 0.155, thudHi: 460, thudLo: 190, snapFreq: 4000, gain: 0.13 },
                { delay: 0.215, thudHi: 260, thudLo: 95, snapFreq: 3400, gain: 0.24 },
              ]
            : [
                { delay: 0.0, thudHi: 270, thudLo: 95, snapFreq: 950, gain: 0.2 },
                { delay: 0.048, thudHi: 320, thudLo: 120, snapFreq: 1350, gain: 0.17 },
                { delay: 0.095, thudHi: 230, thudLo: 82, snapFreq: 1100, gain: 0.22 },
                { delay: 0.15, thudHi: 360, thudLo: 135, snapFreq: 1550, gain: 0.16 },
                { delay: 0.21, thudHi: 195, thudLo: 65, snapFreq: 1250, gain: 0.28 },
              ];
        for (const d of drops) {
          this.woodSnap(ctx, out, d.snapFreq, 0.042, d.gain * 0.85, d.delay);
          this.woodThud(ctx, out, d.thudHi, d.thudLo, 0.075, d.gain, d.delay);
        }
        this.tone(ctx, out, 293.66, 0.16, 'triangle', 0.11, 0.21);
        this.tone(ctx, out, 440, 0.22, 'triangle', 0.12, 0.24);
        break;
      }
      case 'gameEnd':
        this.tone(ctx, out, 440, 0.12, 'sine', 0.1);
        this.tone(ctx, out, 349, 0.18, 'sine', 0.1, 0.11);
        break;
      case 'lowTime':
        if (theme !== 'glass' && this.playSample(ctx, out, 'lowTime')) break;
        this.tone(ctx, out, 740, 0.06, 'square', 0.06);
        break;
      case 'challenge':
        if (theme !== 'glass' && this.playSample(ctx, out, 'challenge')) break;
        this.tone(ctx, out, 587, 0.09, 'triangle', 0.13);
        this.tone(ctx, out, 880, 0.15, 'triangle', 0.12, 0.085);
        break;
    }
  }
}

export const soundService = new SoundService();
