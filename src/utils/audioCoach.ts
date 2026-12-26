import { DIRECTOR_VOICE_MANIFEST } from '@/src/data/directorVoiceManifest';

export const SPEECH_CHUNK_MAX_CHARS = 120;
export const SPEECH_WATCHDOG_MS = 12_000;
export const AUDIO_FETCH_TIMEOUT_MS = 4_000;
export const AUDIO_RESUME_TIMEOUT_MS = 400;
export const PLAYBACK_WATCHDOG_GRACE_MS = 2_500;
export const DEFAULT_SEQUENCE_GAP_MS = 150;
export const INTER_CUE_GAP_MS = 600;
export const DEFERRED_CUE_MAX_AGE_MS = 4_000;
export const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA';

export type AudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record';

export interface AudioSessionLike {
  type?: AudioSessionType | string;
}

export interface NavigatorWithAudioSession {
  audioSession?: AudioSessionLike;
  onLine?: boolean;
}

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike | void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType | string;
  frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioBufferLike {
  readonly duration?: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  onended?: ((event?: unknown) => void) | null;
  start(when?: number): void;
  stop?(when?: number): void;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType | string;
  frequency: AudioParamLike;
  Q: AudioParamLike;
}

export type AudioContextStateLike = AudioContextState | 'interrupted';

export interface AudioContextLike {
  readonly state: AudioContextStateLike | string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  close?(): Promise<void>;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  createBuffer(numOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  decodeAudioData?(audioData: ArrayBuffer): Promise<AudioBufferLike>;
}

export type AudioContextConstructorLike = new () => AudioContextLike;

export interface SpeechSynthesisVoiceLike {
  readonly name?: string;
  readonly lang?: string;
}

export interface SpeechSynthesisUtteranceLike {
  text: string;
  rate: number;
  pitch: number;
  volume: number;
  voice?: SpeechSynthesisVoiceLike | null;
  onend: ((event?: unknown) => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

export type SpeechSynthesisUtteranceConstructorLike = new (text: string) => SpeechSynthesisUtteranceLike;

export interface SpeechSynthesisLike {
  readonly speaking?: boolean;
  readonly pending?: boolean;
  cancel(): void;
  speak(utterance: SpeechSynthesisUtteranceLike): void;
  getVoices?(): SpeechSynthesisVoiceLike[];
}

export interface KeepAliveAudioElementLike {
  src: string;
  loop: boolean;
  playsInline: boolean;
  volume: number;
  setAttribute?(name: string, value: string): void;
  play(): Promise<void>;
  pause?(): void;
}

export interface AudioCoachWindowLike {
  AudioContext?: AudioContextConstructorLike;
  webkitAudioContext?: AudioContextConstructorLike;
  speechSynthesis?: SpeechSynthesisLike;
  SpeechSynthesisUtterance?: SpeechSynthesisUtteranceConstructorLike;
  HTMLAudioElement?: unknown;
  Audio?: new (src?: string) => KeepAliveAudioElementLike;
  document?: {
    createElement?(tagName: string): KeepAliveAudioElementLike;
  };
  fetch?: typeof fetch;
  dispatchEvent?: (event: Event) => boolean;
}

export interface AudioCoachDiagnostics {
  audioSessionSupported: boolean;
  audioSessionType: string | null;
  audioContextState: AudioContextStateLike | string | 'unsupported';
  primed: boolean;
  speechSupported: boolean;
  voiceCount: number;
}

export interface AudioCoachDeps {
  window?: AudioCoachWindowLike | null;
  navigator?: NavigatorWithAudioSession | null;
  speechSynthesis?: SpeechSynthesisLike | null;
  SpeechSynthesisUtterance?: SpeechSynthesisUtteranceConstructorLike | null;
  createKeepAliveAudio?: () => KeepAliveAudioElementLike | null;
  studioVoiceManifest?: Record<string, string> | null;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

interface GlobalAudioTargets {
  window?: AudioCoachWindowLike;
  navigator?: NavigatorWithAudioSession;
  AudioContext?: AudioContextConstructorLike;
  webkitAudioContext?: AudioContextConstructorLike;
  speechSynthesis?: SpeechSynthesisLike;
  SpeechSynthesisUtterance?: SpeechSynthesisUtteranceConstructorLike;
  HTMLAudioElement?: unknown;
  Audio?: new (src?: string) => KeepAliveAudioElementLike;
  document?: {
    createElement?(tagName: string): KeepAliveAudioElementLike;
  };
  fetch?: typeof fetch;
}

export function normalizeCueKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

const PREFERRED_VOICE_PATTERNS: ReadonlyArray<{ pattern: RegExp; weight: number }> = [
  { pattern: /\bsamantha\b|\bava\b|\ballison\b|\bserena\b|\bzoe\b|\bkaren\b|\bfiona\b/i, weight: 90 },
  { pattern: /\baria\b|\bjenny\b|\bsonia\b|\blibby\b|\bnatural\b|\bneural\b/i, weight: 80 },
  { pattern: /\bgoogle\s+us\s+english\b|\bgoogle\s+uk\s+english\s+female\b/i, weight: 75 },
  { pattern: /\bfemale\b|\bwoman\b|\bemily\b|\bolivia\b|\bellie\b/i, weight: 45 },
  { pattern: /\benhanced\b|\bpremium\b|\bwavenet\b|\bstudio\b/i, weight: 35 },
];

const PENALIZED_VOICE_PATTERNS = /\bespeak\b|\bcompact\b|\brobot\b|\bzarvox\b|\bmale\b/i;

export function selectPreferredVoice(
  voices: readonly SpeechSynthesisVoiceLike[] | null | undefined
): SpeechSynthesisVoiceLike | null {
  if (!voices || voices.length === 0) return null;
  let best: SpeechSynthesisVoiceLike | null = null;
  let bestScore = -Infinity;

  for (const voice of voices) {
    const name = voice.name ?? '';
    const lang = (voice.lang ?? '').toLowerCase();
    let score = 0;

    if (!lang || lang.startsWith('en-us')) score += 25;
    else if (lang.startsWith('en')) score += 15;
    else score -= 50;

    for (const rule of PREFERRED_VOICE_PATTERNS) {
      if (rule.pattern.test(name)) {
        score += rule.weight;
      }
    }
    if (PENALIZED_VOICE_PATTERNS.test(name)) {
      score -= 40;
    }

    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }

  return best;
}

function getGlobalTargets(): GlobalAudioTargets {
  return typeof globalThis !== 'undefined' ? (globalThis as unknown as GlobalAudioTargets) : {};
}

function splitSegmentAtWordBoundary(segment: string, maxLength: number): string[] {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxLength) {
        chunks.push(word.slice(i, i + maxLength));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxLength) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = word;
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks;
}

export function splitSpeechChunks(text: string, maxLength = SPEECH_CHUNK_MAX_CHARS): string[] {
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized) return [];
  if (normalized.length <= maxLength) return [normalized];

  // Split into sentence/clause segments while retaining trailing punctuation
  const rawSegments = normalized.split(/(?<=[.!?;,:—])\s+/);
  const chunks: string[] = [];
  let current = '';

  for (const segment of rawSegments) {
    const trimmed = segment.trim();
    if (!trimmed) continue;

    if (trimmed.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(...splitSegmentAtWordBoundary(trimmed, maxLength));
      continue;
    }

    const candidate = current ? `${current} ${trimmed}` : trimmed;
    if (candidate.length <= maxLength) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = trimmed;
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

export class StudioAudioCoach {
  private readonly deps: AudioCoachDeps;
  private audioCtx: AudioContextLike | null = null;
  private resumePromise: Promise<void> | null = null;
  private lastSpokenAt = 0;
  private lastSpokenText = '';
  private lastSonarAt = 0;
  private primed = false;
  private speechPrimed = false;
  private keepAliveAudio: KeepAliveAudioElementLike | null = null;
  private speechQueue: string[] = [];
  private speechGeneration = 0;
  private activeSequenceUrgent = false;
  private activeSequencePlaying = false;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private sequenceGapTimer: ReturnType<typeof setTimeout> | null = null;
  private deferred: { clips: string[]; gapMs: number; enqueuedAt: number } | null = null;
  private deferredTimer: ReturnType<typeof setTimeout> | null = null;
  private studioBuffers = new Map<string, AudioBufferLike>();
  private inflightLoads = new Map<string, Promise<AudioBufferLike | null>>();
  private pendingWaiters = new Set<() => void>();
  private activeClipSource: AudioBufferSourceNodeLike | null = null;
  private activeClipPlaying = false;

  constructor(deps: AudioCoachDeps = {}) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.nowFn ? this.deps.nowFn() : Date.now();
  }

  private resolveWindow(): AudioCoachWindowLike | undefined {
    const globals = getGlobalTargets();
    return 'window' in this.deps ? (this.deps.window ?? undefined) : globals.window;
  }

  private resolveNavigator(): NavigatorWithAudioSession | undefined {
    const globals = getGlobalTargets();
    return 'navigator' in this.deps ? (this.deps.navigator ?? undefined) : globals.navigator;
  }

  private resolveSpeechSynthesis(): SpeechSynthesisLike | undefined {
    if ('speechSynthesis' in this.deps) {
      return this.deps.speechSynthesis ?? undefined;
    }
    const win = this.resolveWindow();
    if (win && 'speechSynthesis' in win && win.speechSynthesis) {
      return win.speechSynthesis;
    }
    const globals = getGlobalTargets();
    if (win === undefined && globals.speechSynthesis) {
      return globals.speechSynthesis;
    }
    return undefined;
  }

  private resolveUtteranceConstructor(): SpeechSynthesisUtteranceConstructorLike | undefined {
    if ('SpeechSynthesisUtterance' in this.deps) {
      return this.deps.SpeechSynthesisUtterance ?? undefined;
    }
    const win = this.resolveWindow();
    if (win?.SpeechSynthesisUtterance) {
      return win.SpeechSynthesisUtterance;
    }
    const globals = getGlobalTargets();
    return globals.SpeechSynthesisUtterance;
  }

  private resolveAudioContextConstructor(): AudioContextConstructorLike | undefined {
    const win = this.resolveWindow();
    const globals = getGlobalTargets();
    return (
      win?.AudioContext ||
      win?.webkitAudioContext ||
      (win === undefined ? globals.AudioContext || globals.webkitAudioContext : undefined)
    );
  }

  private ensureContext(attemptResume = true): AudioContextLike | null {
    const AudioCtx = this.resolveAudioContextConstructor();
    if (!this.audioCtx && AudioCtx) {
      try {
        this.audioCtx = new AudioCtx();
      } catch {
        this.audioCtx = null;
      }
    }
    if (
      attemptResume &&
      this.audioCtx &&
      (this.audioCtx.state === 'suspended' || this.audioCtx.state === 'interrupted')
    ) {
      if (!this.resumePromise) {
        try {
          const pending = Promise.resolve(this.audioCtx.resume())
            .catch(() => {})
            .finally(() => {
              if (this.resumePromise === pending) {
                this.resumePromise = null;
              }
            });
          this.resumePromise = pending;
        } catch {
          this.resumePromise = null;
        }
      }
    }
    return this.audioCtx;
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private clearGapTimer(): void {
    if (this.sequenceGapTimer !== null) {
      clearTimeout(this.sequenceGapTimer);
      this.sequenceGapTimer = null;
    }
  }

  private clearDeferredTimer(): void {
    if (this.deferredTimer !== null) {
      clearTimeout(this.deferredTimer);
      this.deferredTimer = null;
    }
  }

  private clearDeferred(): void {
    this.clearDeferredTimer();
    this.deferred = null;
  }

  private scheduleDeferredIfReady(): void {
    if (!this.deferred) return;
    if (this.now() - this.deferred.enqueuedAt > DEFERRED_CUE_MAX_AGE_MS) {
      this.clearDeferred();
      return;
    }
    this.clearDeferredTimer();
    const generationAtSchedule = this.speechGeneration;
    this.deferredTimer = setTimeout(() => {
      this.deferredTimer = null;
      if (generationAtSchedule !== this.speechGeneration) return;
      const pending = this.deferred;
      if (!pending) return;
      if (this.now() - pending.enqueuedAt > DEFERRED_CUE_MAX_AGE_MS) {
        this.deferred = null;
        return;
      }
      const synth = this.resolveSpeechSynthesis();
      if (
        this.isSpeakingSequence() ||
        this.activeClipPlaying ||
        this.speechQueue.length > 0 ||
        this.watchdogTimer !== null ||
        synth?.speaking ||
        synth?.pending
      ) {
        return;
      }
      this.deferred = null;
      void this.speakSequence(pending.clips, { gapMs: pending.gapMs, urgent: false });
    }, INTER_CUE_GAP_MS);
  }

  private registerWaiter(resolve: () => void): () => void {
    this.pendingWaiters.add(resolve);
    return () => {
      this.pendingWaiters.delete(resolve);
    };
  }

  private flushPendingWaiters(): void {
    if (this.pendingWaiters.size === 0) return;
    const waiters = Array.from(this.pendingWaiters);
    this.pendingWaiters.clear();
    for (const resolve of waiters) {
      try {
        resolve();
      } catch {
        // Ignore waiter resolution errors
      }
    }
  }

  private waitSequenceGap(ms: number, generation: number): Promise<void> {
    if (ms <= 0 || generation !== this.speechGeneration) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      let unregister: (() => void) | null = null;
      const done = () => {
        if (settled) return;
        settled = true;
        unregister?.();
        this.clearGapTimer();
        resolve();
      };
      unregister = this.registerWaiter(done);
      this.clearGapTimer();
      this.sequenceGapTimer = setTimeout(done, ms);
    });
  }

  private safeCancelSpeech(synth: SpeechSynthesisLike): void {
    try {
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    } catch {
      // Ignore synthesis cancel errors
    }
  }

  private stopActiveClip(): void {
    if (this.activeClipSource) {
      try {
        this.activeClipSource.onended = null;
        this.activeClipSource.stop?.(0);
      } catch {
        // Ignore stop errors on already-ended sources
      }
      this.activeClipSource = null;
    }
    this.activeClipPlaying = false;
  }

  private resolveFetchFn(): typeof fetch | undefined {
    if (this.deps.fetchFn) return this.deps.fetchFn;
    const win = this.resolveWindow();
    if (win?.fetch) return win.fetch.bind(win);
    const globals = getGlobalTargets();
    return globals.fetch ? globals.fetch.bind(globalThis) : undefined;
  }

  private isOffline(): boolean {
    const nav = this.resolveNavigator();
    return Boolean(nav && nav.onLine === false);
  }

  private hasCacheStorage(): boolean {
    return typeof caches !== 'undefined' && typeof caches.match === 'function';
  }

  private async loadStudioBufferFromCache(
    clipUrl: string,
    ctx: AudioContextLike
  ): Promise<AudioBufferLike | null> {
    if (!this.hasCacheStorage() || typeof ctx.decodeAudioData !== 'function') {
      return null;
    }
    const cachedRes = await caches.match(clipUrl);
    if (!cachedRes || !cachedRes.ok) {
      return null;
    }
    const contentType = cachedRes.headers?.get?.('content-type') ?? '';
    if (contentType.toLowerCase().includes('text/html')) {
      return null;
    }
    const arrayBuf = await cachedRes.arrayBuffer();
    if (!arrayBuf || arrayBuf.byteLength < 200) {
      return null;
    }
    return await ctx.decodeAudioData(arrayBuf);
  }

  private resolveStudioClipUrl(text: string): string | null {
    const manifest =
      'studioVoiceManifest' in this.deps
        ? this.deps.studioVoiceManifest
        : DIRECTOR_VOICE_MANIFEST;
    if (!manifest) return null;
    return manifest[normalizeCueKey(text)] ?? null;
  }

  private emitSpokenCueEvent(
    text: string,
    urgent: boolean,
    rate: number,
    source: 'studio-audio' | 'web-speech'
  ): void {
    const win = this.resolveWindow();
    if (
      win &&
      typeof win.dispatchEvent === 'function' &&
      typeof CustomEvent === 'function'
    ) {
      try {
        win.dispatchEvent(
          new CustomEvent('cadre:spoken-cue', {
            detail: { text, urgent, rate, source },
          })
        );
      } catch {
        // Ignore CustomEvent dispatch errors
      }
    }
  }

  private startKeepAliveElement(): void {
    if (this.keepAliveAudio) return;

    try {
      let el: KeepAliveAudioElementLike | null = null;
      if (this.deps.createKeepAliveAudio) {
        el = this.deps.createKeepAliveAudio();
      } else {
        const win = this.resolveWindow();
        const globals = getGlobalTargets();
        const hasHtmlAudio = Boolean(win?.HTMLAudioElement ?? globals.HTMLAudioElement);
        if (!hasHtmlAudio) return;

        const AudioCtor = win?.Audio ?? globals.Audio;
        const doc = win?.document ?? globals.document;
        if (typeof AudioCtor === 'function') {
          el = new AudioCtor(SILENT_WAV_DATA_URI);
        } else if (doc && typeof doc.createElement === 'function') {
          el = doc.createElement('audio');
          el.src = SILENT_WAV_DATA_URI;
        }
      }

      if (!el) return;
      el.loop = true;
      el.playsInline = true;
      el.volume = 0.0001;
      el.setAttribute?.('playsinline', '');
      el.setAttribute?.('loop', '');
      this.keepAliveAudio = el;
      const playResult = el.play();
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => {});
      }
    } catch {
      // Keep-alive element is optional reinforcement
    }
  }

  public primeFromUserGesture(): AudioCoachDiagnostics {
    const nav = this.resolveNavigator();
    if (nav && 'audioSession' in nav && nav.audioSession && typeof nav.audioSession === 'object') {
      try {
        nav.audioSession.type = 'playback';
      } catch {
        // Ignore read-only audioSession implementations
      }
    }

    const ctx = this.ensureContext();
    if (ctx) {
      try {
        const gain = ctx.createGain();
        gain.gain.value = 0.0001;
        gain.gain.setValueAtTime?.(0.0001, ctx.currentTime);
        gain.connect(ctx.destination);

        if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
          const buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(gain);
          source.start(0);
        } else if (typeof ctx.createOscillator === 'function') {
          const osc = ctx.createOscillator();
          osc.frequency.setValueAtTime(440, ctx.currentTime);
          osc.connect(gain);
          osc.start(ctx.currentTime);
          osc.stop(ctx.currentTime + 0.001);
        }
      } catch {
        // Ignore Web Audio priming edge cases
      }
    }

    const synth = this.resolveSpeechSynthesis();
    const UtteranceCtor = this.resolveUtteranceConstructor();
    if (synth) {
      try {
        synth.getVoices?.();
      } catch {
        // Ignore getVoices errors
      }
      if (!this.speechPrimed && UtteranceCtor) {
        try {
          const silentUtterance = new UtteranceCtor(' ');
          silentUtterance.volume = 0;
          silentUtterance.rate = 1;
          silentUtterance.pitch = 1;
          synth.speak(silentUtterance);
          this.speechPrimed = true;
        } catch {
          // Ignore silent utterance restrictions
        }
      }
    }

    this.startKeepAliveElement();
    this.primed = true;
    return this.getDiagnostics();
  }

  public async primeFromUserGestureAsync(): Promise<AudioCoachDiagnostics> {
    this.primeFromUserGesture();
    if (this.resumePromise) {
      try {
        await this.resumePromise;
      } catch {
        // Ignore resume errors
      }
    }
    return this.getDiagnostics();
  }

  public isSpeakingSequence(): boolean {
    return (
      this.activeSequencePlaying ||
      (this.activeSequenceUrgent &&
        (this.activeClipPlaying || this.speechQueue.length > 0 || this.watchdogTimer !== null))
    );
  }

  public isActivelySpeaking(): boolean {
    const synth = this.resolveSpeechSynthesis();
    return (
      this.activeClipPlaying ||
      this.speechQueue.length > 0 ||
      this.watchdogTimer !== null ||
      Boolean(synth?.speaking || synth?.pending)
    );
  }

  public silenceNow(): { interrupted: boolean; lastCue: string | null } {
    const synth = this.resolveSpeechSynthesis();
    const wasSpeaking =
      this.activeSequencePlaying ||
      this.activeClipPlaying ||
      this.speechQueue.length > 0 ||
      this.watchdogTimer !== null ||
      this.sequenceGapTimer !== null ||
      Boolean(synth?.speaking || synth?.pending);
    const lastCue = wasSpeaking && this.lastSpokenText ? this.lastSpokenText : null;

    this.speechGeneration += 1;
    this.flushPendingWaiters();
    this.clearWatchdog();
    this.clearGapTimer();
    this.clearDeferred();
    this.stopActiveClip();
    this.speechQueue = [];
    this.activeSequencePlaying = false;
    this.activeSequenceUrgent = false;

    if (synth) {
      this.safeCancelSpeech(synth);
    }

    return { interrupted: wasSpeaking, lastCue };
  }

  private async fetchAndDecodeStudioBuffer(
    clipUrl: string,
    ctx: AudioContextLike,
    fetchFn: typeof fetch
  ): Promise<AudioBufferLike> {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        try {
          controller?.abort();
        } catch {
          // Ignore abort errors
        }
        reject(new Error(`Audio fetch/decode timeout (${AUDIO_FETCH_TIMEOUT_MS}ms)`));
      }, AUDIO_FETCH_TIMEOUT_MS);
    });

    const workPromise = (async () => {
      const res = controller
        ? await fetchFn(clipUrl, { signal: controller.signal })
        : await fetchFn(clipUrl);
      if (!res || !res.ok) {
        throw new Error(`HTTP ${res?.status ?? 'error'}`);
      }
      const contentType = res.headers?.get?.('content-type') ?? '';
      if (contentType.toLowerCase().includes('text/html')) {
        throw new Error(`Unexpected HTML response (${contentType})`);
      }
      const arrayBuf = await res.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength < 200) {
        throw new Error(`Audio payload too small (${arrayBuf?.byteLength ?? 0} bytes)`);
      }
      if (typeof ctx.decodeAudioData !== 'function') {
        throw new Error('decodeAudioData unavailable');
      }
      return await ctx.decodeAudioData(arrayBuf);
    })();

    // Prevent unhandled rejection if workPromise rejects after timeoutPromise already won
    workPromise.catch(() => {});

    try {
      return await Promise.race([workPromise, timeoutPromise]);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }
  }

  private loadStudioBuffer(
    clipUrl: string,
    ctx: AudioContextLike,
    fetchFn?: typeof fetch
  ): Promise<AudioBufferLike | null> {
    const cached = this.studioBuffers.get(clipUrl);
    if (cached) return Promise.resolve(cached);

    const inflight = this.inflightLoads.get(clipUrl);
    if (inflight) return inflight;

    const holder: { promise?: Promise<AudioBufferLike | null> } = {};
    const loadPromise = (async (): Promise<AudioBufferLike | null> => {
      try {
        if (this.isOffline()) {
          const cachedBuffer = await this.loadStudioBufferFromCache(clipUrl, ctx);
          if (cachedBuffer && this.inflightLoads.get(clipUrl) === holder.promise) {
            this.studioBuffers.set(clipUrl, cachedBuffer);
          }
          return cachedBuffer;
        }
        if (typeof fetchFn !== 'function') {
          return null;
        }
        const buffer = await this.fetchAndDecodeStudioBuffer(clipUrl, ctx, fetchFn);
        if (this.inflightLoads.get(clipUrl) === holder.promise) {
          this.studioBuffers.set(clipUrl, buffer);
        }
        return buffer;
      } catch {
        return null;
      } finally {
        if (this.inflightLoads.get(clipUrl) === holder.promise) {
          this.inflightLoads.delete(clipUrl);
        }
      }
    })();
    holder.promise = loadPromise;

    this.inflightLoads.set(clipUrl, loadPromise);
    return loadPromise;
  }

  public async preloadClips(phrases: string[]): Promise<void> {
    if (!Array.isArray(phrases) || phrases.length === 0) return;
    const ctx = this.ensureContext(false);
    const fetchFn = this.resolveFetchFn();
    if (!ctx || typeof ctx.decodeAudioData !== 'function') {
      return;
    }
    if (this.isOffline()) {
      if (!this.hasCacheStorage()) return;
    } else if (typeof fetchFn !== 'function') {
      return;
    }

    const uniqueUrls: string[] = [];
    const seen = new Set<string>();
    for (const phrase of phrases) {
      if (typeof phrase !== 'string') continue;
      const url = this.resolveStudioClipUrl(phrase);
      if (!url || seen.has(url) || this.studioBuffers.has(url)) continue;
      seen.add(url);
      uniqueUrls.push(url);
    }
    if (uniqueUrls.length === 0) return;

    let nextIdx = 0;
    const concurrency = Math.min(3, uniqueUrls.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (nextIdx < uniqueUrls.length) {
        const idx = nextIdx;
        nextIdx += 1;
        const url = uniqueUrls[idx];
        if (url) {
          await this.loadStudioBuffer(url, ctx, fetchFn);
        }
      }
    });
    await Promise.all(workers);
  }

  private computeSpeechWatchdogMs(synth: SpeechSynthesisLike, chunk: string): number {
    try {
      if (synth.getVoices?.()?.length === 0) {
        return 1_200;
      }
    } catch {
      // Ignore getVoices errors
    }
    return Math.min(SPEECH_WATCHDOG_MS, Math.max(2_500, chunk.length * 90 + 1_500));
  }

  private async awaitResumeBounded(ctx: AudioContextLike): Promise<boolean> {
    if (this.resumePromise) {
      const pendingResume = this.resumePromise;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      let timedOut = false;
      const timeoutPromise = new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          resolve();
        }, AUDIO_RESUME_TIMEOUT_MS);
      });
      try {
        await Promise.race([pendingResume, timeoutPromise]);
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
        }
      }
      if (timedOut && ctx.state !== 'running' && this.resumePromise === pendingResume) {
        this.resumePromise = null;
      }
    }
    return ctx.state === 'running';
  }

  private async playStudioClip(
    clipUrl: string,
    text: string,
    urgent: boolean,
    generation: number,
    ctx: AudioContextLike,
    fetchFn?: typeof fetch,
    keepSequenceFlags = false
  ): Promise<void> {
    try {
      const buffer = await this.loadStudioBuffer(clipUrl, ctx, fetchFn);
      if (generation !== this.speechGeneration) return;
      if (!buffer) {
        throw new Error('Studio clip unavailable');
      }

      const isRunning = await this.awaitResumeBounded(ctx);
      if (generation !== this.speechGeneration) return;
      if (!isRunning) {
        throw new Error(`AudioContext not running (${ctx.state})`);
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        let unregister: (() => void) | null = null;
        const finishClip = () => {
          if (settled) return;
          settled = true;
          unregister?.();
          if (generation === this.speechGeneration) {
            this.clearWatchdog();
            if (this.activeClipSource === source) {
              this.activeClipSource = null;
            }
            if (!keepSequenceFlags) {
              this.activeClipPlaying = false;
              this.activeSequenceUrgent = false;
              this.scheduleDeferredIfReady();
            }
          }
          resolve();
        };

        unregister = this.registerWaiter(finishClip);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const gain = ctx.createGain();
        gain.gain.value = 0.95;
        source.connect(gain);
        gain.connect(ctx.destination);
        source.onended = finishClip;
        this.activeClipSource = source;

        const bufDuration = buffer.duration;
        const playbackWatchdogMs =
          typeof bufDuration === 'number' && Number.isFinite(bufDuration) && bufDuration > 0
            ? Math.max(
                PLAYBACK_WATCHDOG_GRACE_MS,
                Math.round(bufDuration * 1000 + PLAYBACK_WATCHDOG_GRACE_MS)
              )
            : SPEECH_WATCHDOG_MS;

        this.clearWatchdog();
        this.watchdogTimer = setTimeout(() => {
          if (generation !== this.speechGeneration || settled) return;
          try {
            source.onended = null;
            source.stop?.(0);
          } catch {
            // Ignore stop errors
          }
          if (!keepSequenceFlags) {
            this.speechGeneration += 1;
            this.clearWatchdog();
            this.activeClipSource = null;
            this.activeClipPlaying = false;
            this.activeSequenceUrgent = false;
            settled = true;
            unregister?.();
            resolve();
          } else {
            finishClip();
          }
        }, playbackWatchdogMs);

        this.emitSpokenCueEvent(text, urgent, 0.94, 'studio-audio');
        source.start(0);
      });
    } catch {
      if (generation !== this.speechGeneration) return;
      this.clearWatchdog();
      this.activeClipSource = null;
      if (!keepSequenceFlags) {
        this.activeClipPlaying = false;
        this.activeSequenceUrgent = false;
      }
      const synth = this.resolveSpeechSynthesis();
      const UtteranceCtor = this.resolveUtteranceConstructor();
      if (synth && UtteranceCtor) {
        await this.speakViaSpeechSynthesis(
          synth,
          UtteranceCtor,
          text,
          urgent,
          generation,
          keepSequenceFlags
        );
      }
    }
  }

  private speakViaSpeechSynthesis(
    synth: SpeechSynthesisLike,
    UtteranceCtor: SpeechSynthesisUtteranceConstructorLike,
    text: string,
    urgent: boolean,
    generation: number,
    keepSequenceFlags = false
  ): Promise<void> {
    const chunks = splitSpeechChunks(text, SPEECH_CHUNK_MAX_CHARS);
    if (chunks.length === 0) return Promise.resolve();

    this.speechQueue = [...chunks];
    this.activeSequenceUrgent = urgent;
    this.safeCancelSpeech(synth);
    this.emitSpokenCueEvent(text, urgent, urgent ? 1.02 : 0.94, 'web-speech');

    return new Promise<void>((resolve) => {
      let finished = false;
      let unregister: (() => void) | null = null;
      const done = () => {
        if (finished) return;
        finished = true;
        unregister?.();
        resolve();
      };
      unregister = this.registerWaiter(done);
      this.speakNextChunk(synth, UtteranceCtor, urgent, generation, keepSequenceFlags, done);
    });
  }

  private speakNextChunk(
    synth: SpeechSynthesisLike,
    UtteranceCtor: SpeechSynthesisUtteranceConstructorLike,
    urgent: boolean,
    generation: number,
    keepSequenceFlags = false,
    onDone?: () => void
  ): void {
    if (generation !== this.speechGeneration) {
      onDone?.();
      return;
    }
    const nextChunk = this.speechQueue.shift();
    if (!nextChunk) {
      this.clearWatchdog();
      if (!keepSequenceFlags) {
        this.activeSequenceUrgent = false;
        this.activeClipPlaying = false;
        this.scheduleDeferredIfReady();
      }
      onDone?.();
      return;
    }

    let chunkSettled = false;
    const watchdogMs = this.computeSpeechWatchdogMs(synth, nextChunk);
    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      if (generation !== this.speechGeneration || chunkSettled) return;
      chunkSettled = true;
      this.speechQueue = [];
      this.watchdogTimer = null;
      if (!keepSequenceFlags) {
        this.activeSequenceUrgent = false;
        this.activeClipPlaying = false;
        this.speechGeneration += 1;
      }
      try {
        synth.cancel();
      } catch {
        // Ignore stall cancel errors
      }
      onDone?.();
    }, watchdogMs);

    try {
      const utterance = new UtteranceCtor(nextChunk);
      utterance.rate = urgent ? 1.02 : 0.94;
      utterance.pitch = 0.98;
      utterance.volume = 0.9;
      try {
        const preferred = selectPreferredVoice(synth.getVoices?.() ?? []);
        if (preferred) {
          utterance.voice = preferred;
        }
      } catch {
        // Ignore getVoices selection errors
      }
      utterance.onend = () => {
        if (generation !== this.speechGeneration || chunkSettled) return;
        chunkSettled = true;
        this.clearWatchdog();
        this.speakNextChunk(synth, UtteranceCtor, urgent, generation, keepSequenceFlags, onDone);
      };
      utterance.onerror = () => {
        if (generation !== this.speechGeneration || chunkSettled) return;
        chunkSettled = true;
        this.clearWatchdog();
        this.speechQueue = [];
        if (!keepSequenceFlags) {
          this.activeSequenceUrgent = false;
          this.activeClipPlaying = false;
        }
        onDone?.();
      };
      synth.speak(utterance);
    } catch {
      chunkSettled = true;
      this.clearWatchdog();
      this.speechQueue = [];
      if (!keepSequenceFlags) {
        this.activeSequenceUrgent = false;
        this.activeClipPlaying = false;
      }
      onDone?.();
    }
  }

  public async speakSequence(
    clips: string[],
    options?: { gapMs?: number; urgent?: boolean; deferIfBusy?: boolean }
  ): Promise<void> {
    const normalizedClips = (Array.isArray(clips) ? clips : [])
      .map((clip) => (typeof clip === 'string' ? normalizeCueKey(clip) : ''))
      .filter((clip) => clip.length > 0);
    if (normalizedClips.length === 0) return;

    const urgent = options?.urgent ?? true;
    const deferIfBusy = Boolean(options?.deferIfBusy);
    const rawGapMs = options?.gapMs;
    const gapMs = Math.max(
      0,
      typeof rawGapMs === 'number' && Number.isFinite(rawGapMs)
        ? rawGapMs
        : DEFAULT_SEQUENCE_GAP_MS
    );

    const synth = this.resolveSpeechSynthesis();
    const UtteranceCtor = this.resolveUtteranceConstructor();

    const isBusy =
      this.isSpeakingSequence() ||
      this.activeClipPlaying ||
      this.speechQueue.length > 0 ||
      this.watchdogTimer !== null ||
      Boolean(synth?.speaking || synth?.pending);

    if (deferIfBusy && isBusy) {
      this.deferred = {
        clips: normalizedClips,
        gapMs,
        enqueuedAt: this.now(),
      };
      return;
    }

    if (!urgent && isBusy) {
      return;
    }

    if (urgent) {
      this.clearDeferred();
    } else {
      this.clearDeferredTimer();
    }

    this.speechGeneration += 1;
    const generation = this.speechGeneration;
    this.flushPendingWaiters();
    this.clearWatchdog();
    this.clearGapTimer();
    this.stopActiveClip();
    this.speechQueue = [];
    this.activeSequenceUrgent = urgent;
    this.activeSequencePlaying = true;
    this.activeClipPlaying = true;

    if (synth) {
      this.safeCancelSpeech(synth);
    }

    const now = this.now();
    this.lastSpokenAt = now;
    this.lastSpokenText = normalizedClips[normalizedClips.length - 1] ?? '';

    try {
      for (let i = 0; i < normalizedClips.length; i += 1) {
        if (generation !== this.speechGeneration) return;
        const text = normalizedClips[i]!;
        const clipUrl = this.resolveStudioClipUrl(text);
        const ctx = clipUrl ? this.ensureContext() : null;
        const fetchFn = clipUrl ? this.resolveFetchFn() : undefined;
        const canPlayStudio = Boolean(
          clipUrl &&
            ctx &&
            typeof ctx.decodeAudioData === 'function' &&
            typeof ctx.createBufferSource === 'function' &&
            (typeof fetchFn === 'function' ||
              this.studioBuffers.has(clipUrl) ||
              (this.isOffline() && this.hasCacheStorage()))
        );

        if (canPlayStudio && clipUrl && ctx) {
          await this.playStudioClip(clipUrl, text, urgent, generation, ctx, fetchFn, true);
        } else if (synth && UtteranceCtor) {
          await this.speakViaSpeechSynthesis(synth, UtteranceCtor, text, urgent, generation, true);
        }

        if (generation !== this.speechGeneration) return;
        if (i < normalizedClips.length - 1 && gapMs > 0) {
          await this.waitSequenceGap(gapMs, generation);
        }
      }
    } finally {
      if (generation === this.speechGeneration) {
        this.clearWatchdog();
        this.clearGapTimer();
        this.activeClipSource = null;
        this.speechQueue = [];
        this.activeClipPlaying = false;
        this.activeSequencePlaying = false;
        this.activeSequenceUrgent = false;
        this.scheduleDeferredIfReady();
      }
    }
  }

  public speakCue(text: string, urgent = false): void {
    const synth = this.resolveSpeechSynthesis();
    const UtteranceCtor = this.resolveUtteranceConstructor();
    const clipUrl = this.resolveStudioClipUrl(text);
    const ctx = clipUrl ? this.ensureContext() : null;
    const fetchFn = clipUrl ? this.resolveFetchFn() : undefined;
    const canPlayStudio = Boolean(
      clipUrl &&
        ctx &&
        typeof ctx.decodeAudioData === 'function' &&
        typeof ctx.createBufferSource === 'function' &&
        (typeof fetchFn === 'function' ||
          this.studioBuffers.has(clipUrl) ||
          (this.isOffline() && this.hasCacheStorage()))
    );

    if (!canPlayStudio && (!synth || !UtteranceCtor)) return;

    const now = this.now();
    const minCooldown = urgent ? 700 : 2900;

    if (!urgent) {
      if (
        this.isSpeakingSequence() ||
        this.activeClipPlaying ||
        this.speechQueue.length > 0 ||
        this.watchdogTimer !== null ||
        synth?.speaking ||
        synth?.pending
      ) {
        return;
      }
      if (now - this.lastSpokenAt < minCooldown) return;
      if (text === this.lastSpokenText && now - this.lastSpokenAt < 6500) return;
    }

    if (urgent) {
      this.clearDeferred();
    }

    this.speechGeneration += 1;
    const generation = this.speechGeneration;
    this.flushPendingWaiters();
    this.clearWatchdog();
    this.clearGapTimer();
    this.stopActiveClip();
    this.speechQueue = [];
    this.activeSequencePlaying = false;
    this.activeSequenceUrgent = urgent;

    if (synth) {
      this.safeCancelSpeech(synth);
    }

    this.lastSpokenAt = now;
    this.lastSpokenText = text;

    if (canPlayStudio && clipUrl && ctx) {
      this.activeClipPlaying = true;
      void this.playStudioClip(clipUrl, text, urgent, generation, ctx, fetchFn, false);
      return;
    }

    if (synth && UtteranceCtor) {
      void this.speakViaSpeechSynthesis(synth, UtteranceCtor, text, urgent, generation, false);
    }
  }

  /**
   * Rear-Camera Audio-Only Sonar: subtle rising harmonic pulse as pose + expression match climbs.
   */
  public pulseSonar(matchScore: number): void {
    if (matchScore < 55) return;
    const now = this.now();
    const interval = Math.max(240, 950 - ((matchScore - 55) / 45) * 680);
    if (now - this.lastSonarAt < interval) return;
    this.lastSonarAt = now;

    const ctx = this.ensureContext();
    if (!ctx) return;

    const freq = 320 + ((matchScore - 55) / 45) * 340;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);

    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.055, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.16);
  }

  public playCountdownTick(finalStep = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(finalStep ? 880 : 587.33, ctx.currentTime);

    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
  }

  /**
   * Warm ascending two-note confirmation chime when the Ready Gesture Gate unlocks.
   */
  public playReadyChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const t = ctx.currentTime;
    for (const note of [
      { freq: 523.25, offset: 0, end: 0.14 },
      { freq: 659.25, offset: 0.08, end: 0.24 },
    ]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, t + note.offset);
      gain.gain.setValueAtTime(0.0001, t + note.offset);
      gain.gain.exponentialRampToValueAtTime(0.06, t + note.offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + note.end);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t + note.offset);
      osc.stop(t + note.end + 0.02);
    }
  }

  /**
   * Crisp mechanical rangefinder shutter sound.
   */
  public playShutterClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const bufferSize = Math.floor(ctx.sampleRate * 0.065);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const channel = buffer.getChannelData(0);

    for (let i = 0; i < bufferSize; i++) {
      const env = Math.exp(-i / (bufferSize * 0.18));
      channel[i] = (Math.random() * 2 - 1) * env * 0.65;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.value = 0.25;

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start();
  }

  /**
   * T5 Diagnostic sweep: exercises rising sonar, countdown tick, shutter click, and voice cue.
   */
  public playDiagnosticToneSweep(): void {
    if (!this.primed) {
      this.primeFromUserGesture();
    }
    this.lastSonarAt = 0;
    this.pulseSonar(70);
    this.lastSonarAt = 0;
    this.pulseSonar(96);
    this.playCountdownTick(true);
    this.playShutterClick();
    this.speakCue('Audio diagnostics sweep ready.', true);
  }

  public getDiagnostics(): AudioCoachDiagnostics {
    const nav = this.resolveNavigator();
    const audioSessionSupported = Boolean(nav && 'audioSession' in nav && nav.audioSession);
    const audioSessionType =
      audioSessionSupported && typeof nav?.audioSession?.type === 'string'
        ? nav.audioSession.type
        : null;

    const synth = this.resolveSpeechSynthesis();
    const UtteranceCtor = this.resolveUtteranceConstructor();
    const speechSupported = Boolean(synth && UtteranceCtor);

    let voiceCount = 0;
    if (synth && typeof synth.getVoices === 'function') {
      try {
        voiceCount = synth.getVoices().length;
      } catch {
        voiceCount = 0;
      }
    }

    return {
      audioSessionSupported,
      audioSessionType,
      audioContextState: this.audioCtx ? this.audioCtx.state : 'unsupported',
      primed: this.primed,
      speechSupported,
      voiceCount,
    };
  }

  public dispose(): void {
    this.speechGeneration += 1;
    this.flushPendingWaiters();
    this.clearWatchdog();
    this.clearGapTimer();
    this.clearDeferred();
    this.stopActiveClip();
    this.speechQueue = [];
    this.activeSequencePlaying = false;
    this.activeSequenceUrgent = false;
    this.studioBuffers.clear();
    this.inflightLoads.clear();

    const synth = this.resolveSpeechSynthesis();
    if (synth) {
      this.safeCancelSpeech(synth);
    }

    if (this.keepAliveAudio) {
      try {
        this.keepAliveAudio.pause?.();
      } catch {
        // Ignore pause error on dispose
      }
      this.keepAliveAudio = null;
    }

    if (this.audioCtx && typeof this.audioCtx.close === 'function') {
      try {
        const result = this.audioCtx.close();
        if (result && typeof result.catch === 'function') {
          result.catch(() => {});
        }
      } catch {
        // Ignore AudioContext close errors
      }
    }
    this.audioCtx = null;
    this.resumePromise = null;
    this.primed = false;
    this.speechPrimed = false;
    this.lastSpokenAt = 0;
    this.lastSpokenText = '';
    this.lastSonarAt = 0;
  }
}

export function createAudioCoach(deps: AudioCoachDeps = {}): StudioAudioCoach {
  return new StudioAudioCoach(deps);
}

export const audioCoach = new StudioAudioCoach();
