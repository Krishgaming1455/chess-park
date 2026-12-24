/**
 * Browser-native SpeechSynthesis wrapper for Teacher Voice coaching.
 * Zero server load, zero external audio assets.
 */

const PIECE_NAMES: Record<string, string> = {
  K: 'King',
  Q: 'Queen',
  R: 'Rook',
  B: 'Bishop',
  N: 'Knight',
};

export function sanToSpoken(san: string): string {
  const isCheckmate = san.endsWith('#');
  const isCheck = !isCheckmate && san.endsWith('+');
  let clean = san.replace(/[+#!?]+$/g, '');

  let promoSuffix = '';
  const promoMatch = /=([QRBN])$/.exec(clean);
  if (promoMatch) {
    const promoPiece = PIECE_NAMES[promoMatch[1]] ?? promoMatch[1];
    promoSuffix = ` promotes to ${promoPiece}`;
    clean = clean.slice(0, -2);
  }

  let base = '';
  if (clean === 'O-O') {
    base = 'castles kingside';
  } else if (clean === 'O-O-O') {
    base = 'castles queenside';
  } else {
    const piece = PIECE_NAMES[clean[0]];
    if (piece) {
      const rest = clean.slice(1);
      const captureIdx = rest.indexOf('x');
      if (captureIdx >= 0) {
        const disambig = rest.slice(0, captureIdx);
        const dest = rest.slice(captureIdx + 1);
        base = disambig
          ? `${piece} ${disambig} takes ${dest}`
          : `${piece} takes ${dest}`;
      } else if (rest.length > 2) {
        const disambig = rest.slice(0, rest.length - 2);
        const dest = rest.slice(-2);
        base = `${piece} ${disambig} to ${dest}`;
      } else {
        base = `${piece} to ${rest}`;
      }
    } else if (clean.includes('x')) {
      const [file, dest] = clean.split('x');
      base = `${file} takes ${dest}`;
    } else {
      base = clean;
    }
  }

  const spoken = `${base}${promoSuffix}`.replace(/\s+/g, ' ').trim();
  if (isCheckmate) return `${spoken}, checkmate`;
  if (isCheck) return `${spoken}, check`;
  return spoken;
}

const PREFERRED_VOICE_KEYWORDS = [
  'google us english',
  'google uk english',
  'natural',
  'neural',
  'aria',
  'jenny',
  'guy',
  'samantha',
  'daniel',
  'serena',
];

function pickBestEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const enVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
  if (enVoices.length === 0) return voices[0];

  for (const kw of PREFERRED_VOICE_KEYWORDS) {
    const match = enVoices.find((v) => v.name.toLowerCase().includes(kw));
    if (match) return match;
  }

  // Avoid robotic espeak/mbrola if a non-espeak voice exists
  const nonEspeak = enVoices.find(
    (v) => !v.name.toLowerCase().includes('espeak') && !v.name.toLowerCase().includes('mbrola'),
  );
  return nonEspeak ?? enVoices[0];
}

export type NeuralVoiceId =
  | 'en-US-AndrewNeural'
  | 'en-US-AriaNeural'
  | 'en-GB-RyanNeural'
  | 'en-GB-SoniaNeural';

export const NEURAL_VOICES: { id: NeuralVoiceId; label: string }[] = [
  { id: 'en-US-AndrewNeural', label: 'Andrew — Warm Coach' },
  { id: 'en-US-AriaNeural', label: 'Aria — Clear Tutor' },
  { id: 'en-GB-RyanNeural', label: 'Ryan — British Master' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia — British Coach' },
];

class CoachVoiceService {
  private enabled = false;
  private rate = 1.0;
  private voiceId: NeuralVoiceId = 'en-US-AndrewNeural';
  private neuralAvailable: boolean | null = null;
  private primed = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedVoice: SpeechSynthesisVoice | null = null;
  private activeAudio: HTMLAudioElement | null = null;
  private fetchAbort: AbortController | null = null;
  private blobCache = new Map<string, string>();

  constructor() {
    try {
      if (this.isBrowserSpeechSupported()) {
        const refresh = () => {
          try {
            const voices = window.speechSynthesis.getVoices();
            if (voices.length > 0) {
              this.cachedVoice = pickBestEnglishVoice(voices) ?? null;
            }
          } catch {
            // Ignore speechSynthesis voice enumeration errors
          }
        };
        refresh();
        window.speechSynthesis.addEventListener?.('voiceschanged', refresh);
      }
      if (typeof window !== 'undefined') {
        void fetch('/api/v1/tts/voices', { credentials: 'include' })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { neuralAvailable?: boolean } | null) => {
            if (d && typeof d.neuralAvailable === 'boolean') {
              this.neuralAvailable = d.neuralAvailable;
            }
          })
          .catch(() => {});
      }
    } catch {
      // Ignore initialization errors
    }
  }

  private isBrowserSpeechSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      Boolean(window.speechSynthesis) &&
      typeof window.speechSynthesis.getVoices === 'function'
    );
  }

  public isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      (this.neuralAvailable === true ||
        typeof Audio !== 'undefined' ||
        this.isBrowserSpeechSupported())
    );
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.stop();
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setRate(rate: number): void {
    this.rate = Math.max(0.75, Math.min(1.35, rate));
  }

  public setVoiceId(voiceId: NeuralVoiceId): void {
    this.voiceId = voiceId;
  }

  /**
   * Call inside a user gesture handler (e.g. toggling Teacher Voice on)
   * so mobile Safari/Android allows subsequent async audio/speech playback.
   */
  public prime(): void {
    if (this.primed || typeof window === 'undefined') return;
    this.primed = true;
    try {
      if (this.isBrowserSpeechSupported()) {
        const utterance = new SpeechSynthesisUtterance('');
        utterance.volume = 0;
        window.speechSynthesis.speak(utterance);
      }
    } catch {
      // Ignore mobile autoplay restrictions
    }
  }

  public stop(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.fetchAbort) {
      this.fetchAbort.abort();
      this.fetchAbort = null;
    }
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
      } catch {
        // ignore
      }
      this.activeAudio = null;
    }
    if (this.isBrowserSpeechSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speechSynthesis errors
      }
    }
  }

  private playAudioUrl(url: string): void {
    try {
      const audio = new Audio(url);
      audio.volume = 0.95;
      this.activeAudio = audio;
      void audio.play().catch(() => {});
    } catch {
      // ignore
    }
  }

  private speakBrowserFallback(trimmed: string): void {
    if (!this.isBrowserSpeechSupported()) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(trimmed);
      utterance.rate = this.rate;
      utterance.pitch = 1.02;
      utterance.volume = 0.95;

      const voice =
        this.cachedVoice ?? pickBestEnglishVoice(window.speechSynthesis.getVoices());
      if (voice) {
        this.cachedVoice = voice;
        utterance.voice = voice;
      }

      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore autoplay / synthesis restrictions
    }
  }

  public speak(text: string, force = false): void {
    if (!this.isSupported()) return;
    if (!this.enabled && !force) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    this.stop();

    if (this.neuralAvailable === false) {
      this.speakBrowserFallback(trimmed);
      return;
    }

    const clipped = trimmed.slice(0, 320);
    const cacheKey = `${this.voiceId}|${this.rate.toFixed(2)}|${clipped}`;
    const cachedUrl = this.blobCache.get(cacheKey);
    if (cachedUrl) {
      this.playAudioUrl(cachedUrl);
      return;
    }

    const controller = new AbortController();
    this.fetchAbort = controller;
    const qs = new URLSearchParams({
      text: clipped,
      voice: this.voiceId,
      rate: this.rate.toFixed(2),
    });

    void fetch(`/api/v1/tts?${qs.toString()}`, {
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 404) this.neuralAvailable = false;
          throw new Error(`TTS HTTP ${res.status}`);
        }
        const blob = await res.blob();
        if (controller.signal.aborted) return;
        this.neuralAvailable = true;
        const url = URL.createObjectURL(blob);
        if (this.blobCache.size >= 80) {
          const oldestKey = this.blobCache.keys().next().value;
          if (oldestKey) {
            const oldUrl = this.blobCache.get(oldestKey);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
            this.blobCache.delete(oldestKey);
          }
        }
        this.blobCache.set(cacheKey, url);
        this.playAudioUrl(url);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        this.speakBrowserFallback(clipped);
      });
  }

  public speakDebounced(text: string, delayMs = 110, force = false): void {
    if (!this.isSupported()) return;
    if (!this.enabled && !force) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.speak(trimmed, force);
    }, Math.max(0, delayMs));
  }
}

export const coachVoice = new CoachVoiceService();
