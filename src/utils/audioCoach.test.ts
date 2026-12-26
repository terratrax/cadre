import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_FETCH_TIMEOUT_MS,
  AUDIO_RESUME_TIMEOUT_MS,
  audioCoach,
  createAudioCoach,
  DEFAULT_SEQUENCE_GAP_MS,
  DEFERRED_CUE_MAX_AGE_MS,
  INTER_CUE_GAP_MS,
  PLAYBACK_WATCHDOG_GRACE_MS,
  selectPreferredVoice,
  SILENT_WAV_DATA_URI,
  SPEECH_WATCHDOG_MS,
  splitSpeechChunks,
  type AudioContextLike,
  type KeepAliveAudioElementLike,
  type NavigatorWithAudioSession,
  type SpeechSynthesisLike,
  type SpeechSynthesisUtteranceLike,
  type SpeechSynthesisVoiceLike,
} from './audioCoach';

interface MockAudioTracking {
  resumeCalls: number;
  closeCalls: number;
  oscillators: Array<{ type: string; frequency: number; started: boolean; stopped: boolean }>;
  gains: Array<{ value: number; ramps: number[] }>;
  bufferSources: Array<{ started: boolean; bufferLength: number }>;
  state: 'suspended' | 'interrupted' | 'running' | 'closed';
  setState: (next: 'suspended' | 'interrupted' | 'running' | 'closed') => void;
}

function createMockAudioContextFactory(
  initialState: 'suspended' | 'interrupted' | 'running' = 'suspended',
  asyncResume = false
): {
  AudioContextCtor: new () => AudioContextLike;
  tracking: MockAudioTracking;
} {
  const tracking: MockAudioTracking = {
    resumeCalls: 0,
    closeCalls: 0,
    oscillators: [],
    gains: [],
    bufferSources: [],
    state: initialState,
    setState: (next) => {
      tracking.state = next;
    },
  };

  class MockAudioContext implements AudioContextLike {
    readonly currentTime = 0;
    readonly sampleRate = 44100;
    readonly destination = { connect: vi.fn() };

    get state(): string {
      return tracking.state;
    }

    resume = vi.fn(async () => {
      tracking.resumeCalls += 1;
      if (asyncResume) {
        await Promise.resolve();
      }
      tracking.state = 'running';
    });

    close = vi.fn(async () => {
      tracking.closeCalls += 1;
      tracking.state = 'closed';
    });

    createOscillator() {
      const oscRecord = { type: 'sine', frequency: 0, started: false, stopped: false };
      tracking.oscillators.push(oscRecord);
      return {
        get type() {
          return oscRecord.type;
        },
        set type(value: string) {
          oscRecord.type = value;
        },
        frequency: {
          value: 0,
          setValueAtTime: (val: number) => {
            oscRecord.frequency = val;
          },
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: () => {
          oscRecord.started = true;
        },
        stop: () => {
          oscRecord.stopped = true;
        },
      };
    }

    createGain() {
      const gainRecord = { value: 1, ramps: [] as number[] };
      tracking.gains.push(gainRecord);
      return {
        gain: {
          get value() {
            return gainRecord.value;
          },
          set value(val: number) {
            gainRecord.value = val;
          },
          setValueAtTime: (val: number) => {
            gainRecord.value = val;
          },
          exponentialRampToValueAtTime: (val: number) => {
            gainRecord.ramps.push(val);
          },
        },
        connect: vi.fn(),
      };
    }

    createBuffer(_channels: number, length: number) {
      const data = new Float32Array(length);
      return {
        getChannelData: () => data,
      };
    }

    createBufferSource() {
      const srcRecord = { started: false, bufferLength: 0 };
      tracking.bufferSources.push(srcRecord);
      let assignedBuffer: { getChannelData(ch: number): Float32Array } | null = null;
      return {
        get buffer() {
          return assignedBuffer;
        },
        set buffer(buf: { getChannelData(ch: number): Float32Array } | null) {
          assignedBuffer = buf;
          srcRecord.bufferLength = buf ? buf.getChannelData(0).length : 0;
        },
        connect: vi.fn(),
        start: () => {
          srcRecord.started = true;
        },
      };
    }

    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        Q: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      };
    }
  }

  return { AudioContextCtor: MockAudioContext, tracking };
}

class MockUtterance implements SpeechSynthesisUtteranceLike {
  text: string;
  rate = 1;
  pitch = 1;
  volume = 1;
  voice?: SpeechSynthesisVoiceLike | null = null;
  onend: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

function createMockSpeechSynthesis(initial: { speaking?: boolean; pending?: boolean; voiceCount?: number } = {}) {
  const spoken: MockUtterance[] = [];
  const voices = Array.from({ length: initial.voiceCount ?? 3 }, (_, idx) => ({
    name: `Voice ${idx + 1}`,
    lang: 'en-US',
  }));

  const synth: SpeechSynthesisLike & {
    speakingState: boolean;
    pendingState: boolean;
    cancelCalls: number;
    getVoicesCalls: number;
    spoken: MockUtterance[];
  } = {
    speakingState: initial.speaking ?? false,
    pendingState: initial.pending ?? false,
    cancelCalls: 0,
    getVoicesCalls: 0,
    spoken,
    get speaking() {
      return synth.speakingState;
    },
    get pending() {
      return synth.pendingState;
    },
    cancel: vi.fn(() => {
      synth.cancelCalls += 1;
      synth.speakingState = false;
      synth.pendingState = false;
    }),
    speak: vi.fn((utterance: SpeechSynthesisUtteranceLike) => {
      spoken.push(utterance as MockUtterance);
    }),
    getVoices: vi.fn(() => {
      synth.getVoicesCalls += 1;
      return voices;
    }),
  };

  return synth;
}

describe('audioCoach', () => {
  afterEach(() => {
    audioCoach.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('handles SSR / missing browser APIs safely without throwing', () => {
    const coach = createAudioCoach({ window: null, navigator: null });

    expect(() => coach.primeFromUserGesture()).not.toThrow();
    expect(() => coach.speakCue('Drop your shoulders slightly', true)).not.toThrow();
    expect(() => coach.pulseSonar(85)).not.toThrow();
    expect(() => coach.playCountdownTick(true)).not.toThrow();
    expect(() => coach.playShutterClick()).not.toThrow();
    expect(() => coach.playDiagnosticToneSweep()).not.toThrow();

    expect(coach.getDiagnostics()).toEqual({
      audioSessionSupported: false,
      audioSessionType: null,
      audioContextState: 'unsupported',
      primed: true,
      speechSupported: false,
      voiceCount: 0,
    });
    coach.dispose();
  });

  it('primes audioSession=playback, resumes AudioContext with 1-sample silent gain, primes speech once, and starts silent WAV loop', () => {
    const { AudioContextCtor, tracking } = createMockAudioContextFactory('suspended');
    const synth = createMockSpeechSynthesis({ voiceCount: 4 });
    const nav: NavigatorWithAudioSession = { audioSession: { type: 'auto' } };

    const createdAudioElements: KeepAliveAudioElementLike[] = [];
    class MockAudio implements KeepAliveAudioElementLike {
      src: string;
      loop = false;
      playsInline = false;
      volume = 1;
      playCalls = 0;
      pauseCalls = 0;
      attributes: Record<string, string> = {};
      constructor(src = '') {
        this.src = src;
        createdAudioElements.push(this);
      }
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      }
      play = vi.fn(async () => {
        this.playCalls += 1;
      });
      pause = vi.fn(() => {
        this.pauseCalls += 1;
      });
    }

    const coach = createAudioCoach({
      navigator: nav,
      window: {
        AudioContext: AudioContextCtor,
        speechSynthesis: synth,
        SpeechSynthesisUtterance: MockUtterance,
        HTMLAudioElement: MockAudio,
        Audio: MockAudio,
      },
    });

    const diag1 = coach.primeFromUserGesture();

    // 1. navigator.audioSession.type = 'playback'
    expect(nav.audioSession?.type).toBe('playback');
    // 2. AudioContext created & resumed synchronously + 1-sample silent gain (0.0001)
    expect(tracking.resumeCalls).toBe(1);
    expect(tracking.bufferSources).toHaveLength(1);
    expect(tracking.bufferSources[0]).toEqual({ started: true, bufferLength: 1 });
    expect(tracking.gains[0].value).toBe(0.0001);
    // 3. speechSynthesis getVoices + silent ' ' utterance at volume=0
    expect(synth.getVoicesCalls).toBeGreaterThanOrEqual(1);
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].text).toBe(' ');
    expect(synth.spoken[0].volume).toBe(0);
    // 4. zero-network silent WAV <audio loop playsinline>
    expect(createdAudioElements).toHaveLength(1);
    expect(createdAudioElements[0].src).toBe(SILENT_WAV_DATA_URI);
    expect(createdAudioElements[0].loop).toBe(true);
    expect(createdAudioElements[0].playsInline).toBe(true);
    expect(createdAudioElements[0].play).toHaveBeenCalledTimes(1);

    expect(diag1).toEqual({
      audioSessionSupported: true,
      audioSessionType: 'playback',
      audioContextState: 'running',
      primed: true,
      speechSupported: true,
      voiceCount: 4,
    });

    // Second primeFromUserGesture should not repeat silent utterance or create another keep-alive audio element
    coach.primeFromUserGesture();
    expect(synth.spoken).toHaveLength(1);
    expect(createdAudioElements).toHaveLength(1);

    coach.dispose();
    expect(tracking.closeCalls).toBe(1);
    expect(createdAudioElements[0].pause).toHaveBeenCalledTimes(1);
  });

  it('guards speechSynthesis.cancel() so idle iOS Safari speech queue is not cancelled unnecessarily', () => {
    const synth = createMockSpeechSynthesis({ speaking: false, pending: false });
    const coach = createAudioCoach({
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
    });

    coach.speakCue('Lift your chin softly', true);
    expect(synth.cancelCalls).toBe(0);
    expect(synth.spoken).toHaveLength(1);

    // When speaking or pending is true, cancel() IS called before speaking the new cue
    synth.speakingState = true;
    coach.speakCue('Hold right there', true);
    expect(synth.cancelCalls).toBe(1);
    expect(synth.spoken).toHaveLength(2);
    coach.dispose();
  });

  it('splits > 120 char Android utterances at punctuation boundaries and plays sequentially', () => {
    const longText =
      'Softly drop your left shoulder toward the window light, lengthen your neck slightly, and rest your chin toward the camera; hold calm steady breathing.';
    const chunks = splitSpeechChunks(longText, 120);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(120);
    }
    expect(chunks.join(' ')).toBe(longText);

    const synth = createMockSpeechSynthesis();
    const coach = createAudioCoach({
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
    });

    coach.speakCue(longText, true);
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0].text).toBe(chunks[0]);

    // Second chunk only queued after first chunk fires onend
    synth.spoken[0].onend?.();
    expect(synth.spoken).toHaveLength(2);
    expect(synth.spoken[1].text).toBe(chunks[1]);
    coach.dispose();
  });

  it('triggers 12,000 ms stall watchdog to cancel wedged speechSynthesis and clear remaining chunks', () => {
    vi.useFakeTimers();
    const synth = createMockSpeechSynthesis();
    const coach = createAudioCoach({
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
    });

    const longText =
      'First coaching sentence with plenty of extra detail for studio framing and window lighting and steady posture alignment. Second coaching sentence that should be aborted on stall.';
    const chunks = splitSpeechChunks(longText, 120);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.length).toBeGreaterThanOrEqual(117);

    coach.speakCue(longText, true);
    expect(synth.spoken).toHaveLength(1);
    expect(synth.cancelCalls).toBe(0);

    // Advance just short of 12s -> not stalled yet
    vi.advanceTimersByTime(SPEECH_WATCHDOG_MS - 1);
    expect(synth.cancelCalls).toBe(0);

    // Cross 12,000 ms without onend -> watchdog cancels and drops remaining chunk
    vi.advanceTimersByTime(1);
    expect(synth.cancelCalls).toBe(1);

    // Even if stale onend fires later, aborted queue must not speak chunk 2
    synth.spoken[0].onend?.();
    expect(synth.spoken).toHaveLength(1);
    coach.dispose();
  });

  it('exercises rising sonar, tick, shutter, and voice cue in playDiagnosticToneSweep and supports vi.stubGlobal singleton', () => {
    const { AudioContextCtor, tracking } = createMockAudioContextFactory('suspended');
    const synth = createMockSpeechSynthesis({ voiceCount: 2 });
    const nav: NavigatorWithAudioSession = { audioSession: { type: 'auto' } };

    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('window', {
      AudioContext: AudioContextCtor,
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
    });

    audioCoach.playDiagnosticToneSweep();

    expect(nav.audioSession?.type).toBe('playback');
    // Two rising sonar sine oscillators + 1 triangle countdown tick
    expect(tracking.oscillators.length).toBe(3);
    expect(tracking.oscillators[0].frequency).toBeLessThan(tracking.oscillators[1].frequency);
    expect(tracking.oscillators[2].type).toBe('triangle');
    expect(tracking.oscillators[2].frequency).toBe(880);
    // Prime 1-sample silent buffer + shutter click noise buffer
    expect(tracking.bufferSources.length).toBe(2);
    // Silent prime utterance + diagnostic spoken cue
    expect(synth.spoken.map((u) => u.text)).toEqual([' ', 'Audio diagnostics sweep ready.']);

    const diagnostics = audioCoach.getDiagnostics();
    expect(diagnostics).toEqual({
      audioSessionSupported: true,
      audioSessionType: 'playback',
      audioContextState: 'running',
      primed: true,
      speechSupported: true,
      voiceCount: 2,
    });
  });

  it('resumes iOS interrupted AudioContext and awaits async resume() in primeFromUserGestureAsync()', async () => {
    const { AudioContextCtor, tracking } = createMockAudioContextFactory('interrupted', true);
    const nav: NavigatorWithAudioSession = { audioSession: { type: 'auto' } };
    const coach = createAudioCoach({
      navigator: nav,
      window: {
        AudioContext: AudioContextCtor,
      },
    });

    // Synchronous primeFromUserGesture() kicks off resume(), which finishes on a microtask
    const syncDiag = coach.primeFromUserGesture();
    expect(tracking.resumeCalls).toBe(1);
    expect(syncDiag.audioContextState).toBe('interrupted');

    // Awaiting primeFromUserGestureAsync() waits for the in-flight resume() to settle
    const firstAsyncDiag = await coach.primeFromUserGestureAsync();
    expect(tracking.resumeCalls).toBe(1);
    expect(firstAsyncDiag.audioContextState).toBe('running');

    // Simulate WebKit moving back to 'interrupted' later and calling primeFromUserGestureAsync()
    tracking.setState('interrupted');
    const secondAsyncDiag = await coach.primeFromUserGestureAsync();
    expect(tracking.resumeCalls).toBe(2);
    expect(secondAsyncDiag.audioContextState).toBe('running');
    expect(secondAsyncDiag.primed).toBe(true);
    expect(secondAsyncDiag.audioSessionType).toBe('playback');
    coach.dispose();
  });

  it('protects an active urgent multi-chunk sequence from being cancelled mid-sentence by non-urgent cues', () => {
    let clockMs = 10_000;
    const synth = createMockSpeechSynthesis();
    const coach = createAudioCoach({
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      nowFn: () => clockMs,
    });

    const shotBrief =
      'Shot 1 of 3: Collarbone Three-Quarter. Angle shoulders 35° toward the window, lift right hand lightly to collarbone, drop left shoulder.';
    const chunks = splitSpeechChunks(shotBrief, 120);
    expect(chunks.length).toBeGreaterThan(1);

    coach.speakCue(shotBrief, true);
    expect(coach.isSpeakingSequence()).toBe(true);
    expect(synth.spoken).toHaveLength(1);

    // Advance past the 2900ms non-urgent cooldown while chunk 1 is still playing
    clockMs += 3500;
    synth.speakingState = true;
    coach.speakCue('Step back slightly so your right arm is in view', false);

    // Non-urgent cue must NOT cancel or interrupt the active urgent shot brief
    expect(synth.cancelCalls).toBe(0);
    expect(synth.spoken).toHaveLength(1);

    // Chunk 1 finishes -> chunk 2 speaks cleanly; once chunk 2 finishes, sequence ends
    synth.spoken[0].onend?.();
    expect(synth.spoken).toHaveLength(2);
    expect(synth.spoken[1].text).toBe(chunks[1]);
    synth.spoken[1].onend?.();
    synth.speakingState = false;
    expect(coach.isSpeakingSequence()).toBe(false);

    // Now a non-urgent cue can speak normally
    clockMs += 3000;
    coach.speakCue('Step back slightly so your right arm is in view', false);
    expect(synth.spoken).toHaveLength(3);
    coach.dispose();
  });

  it('selectPreferredVoice favors warm natural English female voices and skips low-quality defaults', () => {
    const picked = selectPreferredVoice([
      { name: 'eSpeak Default Male', lang: 'en-US' },
      { name: 'French Compact', lang: 'fr-FR' },
      { name: 'Google US English Female Natural', lang: 'en-US' },
      { name: 'Samantha', lang: 'en-US' },
    ]);
    expect(picked?.name).toBe('Google US English Female Natural');
    expect(selectPreferredVoice([])).toBeNull();
  });

  it('plays ready chime and pre-rendered studio audio clips with cache, sequence lock, and Web Speech fallback', async () => {
    const startedSources: Array<{ stopped: boolean; onended: (() => void) | null }> = [];
    const { AudioContextCtor, tracking } = createMockAudioContextFactory('running');
    class StudioMockAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { stopped: false, onended: null as (() => void) | null };
        startedSources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          set buffer(buf: { getChannelData(ch: number): Float32Array } | null) {
            base.buffer = buf;
          },
          get buffer() {
            return base.buffer;
          },
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
          stop: () => {
            rec.stopped = true;
          },
        };
      }
    }

    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const synth = createMockSpeechSynthesis();
    let nowMs = 1000;
    const coach = createAudioCoach({
      window: { AudioContext: StudioMockAudioContext },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: {
        'Got it.': '/audio/director/got-it.mp3',
        '3': '/audio/director/three.mp3',
      },
      fetchFn,
      nowFn: () => nowMs,
    });

    // playReadyChime emits two ascending sine oscillators
    coach.playReadyChime();
    expect(tracking.oscillators).toHaveLength(2);
    expect(tracking.oscillators[0].frequency).toBeCloseTo(523.25, 1);
    expect(tracking.oscillators[1].frequency).toBeCloseTo(659.25, 1);

    // Urgent studio clip plays through Web Audio without invoking OS SpeechSynthesis
    coach.speakCue('Got it.', true);
    await vi.waitFor(() => expect(startedSources).toHaveLength(1));
    expect(coach.isSpeakingSequence()).toBe(true);
    expect(synth.spoken).toHaveLength(0);

    // Non-urgent cue must not interrupt active urgent studio clip
    nowMs += 4000;
    coach.speakCue('3', false);
    expect(startedSources).toHaveLength(1);
    expect(synth.spoken).toHaveLength(0);

    // Completing studio clip clears sequence lock; second play uses cached buffer
    startedSources[0].onended?.();
    expect(coach.isSpeakingSequence()).toBe(false);
    nowMs += 4000;
    coach.speakCue('Got it.', false);
    await vi.waitFor(() => expect(startedSources).toHaveLength(2));
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Fallback to OS SpeechSynthesis with preferred voice when studio fetch fails
    const failingFetch = vi.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch;
    const fallbackCoach = createAudioCoach({
      window: { AudioContext: StudioMockAudioContext },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: {
        'Missing clip': '/audio/director/missing.mp3',
      },
      fetchFn: failingFetch,
    });
    fallbackCoach.speakCue('Missing clip', true);
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(synth.spoken[0].text).toBe('Missing clip');
    expect((synth.spoken[0] as MockUtterance).voice?.lang).toBe('en-US');

    coach.dispose();
    fallbackCoach.dispose();
  });

  it('plays sequential studio clips in speakSequence with gapMs, event emission, and non-urgent protection', async () => {
    vi.useFakeTimers();
    const startedSources: Array<{
      bufferDuration?: number;
      stopped: boolean;
      onended: (() => void) | null;
    }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class SeqMockAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = {
          bufferDuration: undefined as number | undefined,
          stopped: false,
          onended: null as (() => void) | null,
        };
        startedSources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          set buffer(buf: { duration?: number; getChannelData(ch: number): Float32Array } | null) {
            base.buffer = buf;
            rec.bufferDuration = buf?.duration;
          },
          get buffer() {
            return base.buffer;
          },
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
          stop: () => {
            rec.stopped = true;
          },
        };
      }
    }

    const spokenEvents: Array<{ text: string; source: string }> = [];
    const dispatchEvent = vi.fn((ev: Event) => {
      const ce = ev as CustomEvent<{ text: string; source: string }>;
      if (ce.type === 'cadre:spoken-cue') {
        spokenEvents.push({ text: ce.detail.text, source: ce.detail.source });
      }
      return true;
    });

    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const synth = createMockSpeechSynthesis();
    const coach = createAudioCoach({
      window: { AudioContext: SeqMockAudioContext, dispatchEvent },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: {
        'Shot 1 of 3.': '/audio/director/shot-1-of-3.mp3',
        "Raise your hand when you're ready.": '/audio/director/raise-hand.mp3',
        '3': '/audio/director/3.mp3',
      },
      fetchFn,
    });

    // Empty sequence resolves immediately without changing speaking state
    await coach.speakSequence(['   ', '']);
    expect(coach.isSpeakingSequence()).toBe(false);
    expect(coach.isActivelySpeaking()).toBe(false);

    const seqPromise = coach.speakSequence(
      ['  Shot 1 of 3.  ', "Raise your hand when you're ready."],
      { gapMs: DEFAULT_SEQUENCE_GAP_MS, urgent: true }
    );
    expect(coach.isSpeakingSequence()).toBe(true);
    expect(coach.isActivelySpeaking()).toBe(true);

    // Flush microtasks for fetch + decode of clip 1
    await vi.advanceTimersByTimeAsync(0);
    expect(startedSources).toHaveLength(1);
    expect(spokenEvents).toEqual([{ text: 'Shot 1 of 3.', source: 'studio-audio' }]);

    // Non-urgent cue / sequence cannot interrupt active sequence
    await coach.speakSequence(['3'], { urgent: false });
    expect(startedSources).toHaveLength(1);

    // Finish clip 1 -> enters gapMs (150ms); flags remain active across gap
    startedSources[0]!.onended?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(coach.isSpeakingSequence()).toBe(true);
    expect(coach.isActivelySpeaking()).toBe(true);
    expect(startedSources).toHaveLength(1);

    // Advance past gapMs -> clip 2 starts
    await vi.advanceTimersByTimeAsync(DEFAULT_SEQUENCE_GAP_MS);
    await vi.advanceTimersByTimeAsync(0);
    expect(startedSources).toHaveLength(2);
    expect(spokenEvents).toEqual([
      { text: 'Shot 1 of 3.', source: 'studio-audio' },
      { text: "Raise your hand when you're ready.", source: 'studio-audio' },
    ]);

    // Finish clip 2 -> sequence resolves and clears flags
    startedSources[1]!.onended?.();
    await seqPromise;
    expect(coach.isSpeakingSequence()).toBe(false);
    expect(coach.isActivelySpeaking()).toBe(false);
    coach.dispose();
  });

  it('preloadClips deduplicates URLs, shares inflightLoads with playback, limits concurrency to 3, and never throws', async () => {
    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    const deferredResolvers = new Map<string, () => void>();

    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class PreloadAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 0.8,
        getChannelData: () => new Float32Array(24),
      }));
    }

    const fetchFn = vi.fn((url: RequestInfo | URL) => {
      const key = String(url);
      activeFetches += 1;
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
      return new Promise<Response>((resolve) => {
        deferredResolvers.set(key, () => {
          activeFetches -= 1;
          if (key.includes('bad.mp3')) {
            resolve({ ok: false, status: 500 } as unknown as Response);
          } else {
            resolve({
              ok: true,
              status: 200,
              headers: { get: () => 'audio/mpeg' },
              arrayBuffer: async () => new ArrayBuffer(400),
            } as unknown as Response);
          }
        });
      });
    }) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: { AudioContext: PreloadAudioContext },
      studioVoiceManifest: {
        A: '/audio/director/a.mp3',
        B: '/audio/director/b.mp3',
        C: '/audio/director/c.mp3',
        D: '/audio/director/d.mp3',
        Bad: '/audio/director/bad.mp3',
      },
      fetchFn,
    });

    // Deduplicates 'A' + skips unknown phrase; 5 unique URLs -> concurrency === 3
    const preloadPromise = coach.preloadClips(['A', '  A ', 'B', 'C', 'D', 'Bad', 'Unknown']);
    // Wait a tick for workers to start
    await Promise.resolve();
    expect(maxConcurrentFetches).toBe(3);
    expect(deferredResolvers.size).toBe(3);

    // Concurrent speakCue('A') shares the inflight fetch rather than issuing a duplicate fetch
    coach.speakCue('A', true);
    expect(fetchFn).toHaveBeenCalledTimes(3);

    // Resolve first batch -> triggers remaining 2 URLs; Bad fails cleanly without throwing
    for (const url of Array.from(deferredResolvers.keys())) {
      deferredResolvers.get(url)?.();
      deferredResolvers.delete(url);
    }
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(5));
    for (const url of Array.from(deferredResolvers.keys())) {
      deferredResolvers.get(url)?.();
      deferredResolvers.delete(url);
    }
    await expect(preloadPromise).resolves.toBeUndefined();

    // Subsequent preloadClips skips already-cached buffers (only Bad retries)
    await expect(
      (async () => {
        const p2 = coach.preloadClips(['A', 'B', 'C', 'D']);
        await p2;
      })()
    ).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(5);
    coach.dispose();
  });

  it('arms dynamic playback watchdog at buffer.duration * 1000 + 2500ms only when source.start(0) runs', async () => {
    vi.useFakeTimers();
    const sources: Array<{ stopped: boolean; onended: (() => void) | null }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');

    class DynamicWatchdogAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 14.0, // > 12s SPEECH_WATCHDOG_MS: must not cut off at 12s!
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { stopped: false, onended: null as (() => void) | null };
        sources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
          stop: () => {
            rec.stopped = true;
          },
        };
      }
    }

    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: { AudioContext: DynamicWatchdogAudioContext },
      studioVoiceManifest: { 'Long brief': '/audio/director/long.mp3' },
      fetchFn,
    });

    coach.speakCue('Long brief', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toHaveLength(1);

    // At 12,000 ms (old fixed SPEECH_WATCHDOG_MS), long 14s clip is STILL playing
    await vi.advanceTimersByTimeAsync(SPEECH_WATCHDOG_MS);
    expect(sources[0]!.stopped).toBe(false);
    expect(coach.isSpeakingSequence()).toBe(true);

    // Watchdog fires at 14,000 + 2,500 = 16,500 ms
    await vi.advanceTimersByTimeAsync(14_000 + PLAYBACK_WATCHDOG_GRACE_MS - SPEECH_WATCHDOG_MS - 1);
    expect(sources[0]!.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sources[0]!.stopped).toBe(true);
    expect(coach.isSpeakingSequence()).toBe(false);
    expect(coach.isActivelySpeaking()).toBe(false);
    coach.dispose();
  });

  it('awaits resumePromise and falls back to SpeechSynthesis if AudioContext stays suspended past 400ms', async () => {
    vi.useFakeTimers();
    const { AudioContextCtor, tracking } = createMockAudioContextFactory('suspended', true);

    // Case 1: resumePromise resolves within 400ms -> plays studio clip
    class ResumingAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.2,
        getChannelData: () => new Float32Array(24),
      }));
      resume = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              tracking.setState('running');
              resolve();
            }, 150);
          })
      );
    }

    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const synth = createMockSpeechSynthesis({ voiceCount: 2 });
    const coach1 = createAudioCoach({
      window: { AudioContext: ResumingAudioContext },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Got it.': '/audio/director/got-it.mp3' },
      fetchFn,
    });

    coach1.speakCue('Got it.', true);
    await vi.advanceTimersByTimeAsync(160);
    expect(tracking.bufferSources.some((s) => s.started)).toBe(true);
    expect(synth.spoken).toHaveLength(0);
    coach1.dispose();

    // Case 2: pre-gesture AudioContext hangs resume() past 400ms -> falls back to SpeechSynthesis
    const { AudioContextCtor: HangingCtor, tracking: hangingTracking } =
      createMockAudioContextFactory('suspended');
    class HangingAudioContext extends HangingCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.2,
        getChannelData: () => new Float32Array(24),
      }));
      resume = vi.fn(() => new Promise<void>(() => {}));
    }

    const synth2 = createMockSpeechSynthesis({ voiceCount: 2 });
    const coach2 = createAudioCoach({
      window: { AudioContext: HangingAudioContext },
      speechSynthesis: synth2,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Got it.': '/audio/director/got-it.mp3' },
      fetchFn,
    });

    coach2.speakCue('Got it.', true);
    await vi.advanceTimersByTimeAsync(AUDIO_RESUME_TIMEOUT_MS + 10);
    expect(hangingTracking.bufferSources).toHaveLength(0);
    expect(synth2.spoken).toHaveLength(1);
    expect(synth2.spoken[0]!.text).toBe('Got it.');
    coach2.dispose();
  });

  it('rejects HTML SPA responses, tiny <200B buffers, and fetch timeouts, falling back cleanly to SpeechSynthesis', async () => {
    vi.useFakeTimers();
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class GuardAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
    }

    const htmlFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      arrayBuffer: async () => new ArrayBuffer(2048),
    })) as unknown as typeof fetch;

    const synth1 = createMockSpeechSynthesis({ voiceCount: 2 });
    const coachHtml = createAudioCoach({
      window: { AudioContext: GuardAudioContext },
      speechSynthesis: synth1,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Missing mp3': '/audio/director/missing.mp3' },
      fetchFn: htmlFetch,
    });
    const seqP = coachHtml.speakSequence(['Missing mp3']);
    await vi.advanceTimersByTimeAsync(0);
    expect(synth1.spoken).toHaveLength(1);
    expect(synth1.spoken[0]!.text).toBe('Missing mp3');
    synth1.spoken[0]!.onend?.();
    await seqP;
    coachHtml.dispose();

    const tinyFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(120),
    })) as unknown as typeof fetch;

    const synth2 = createMockSpeechSynthesis({ voiceCount: 2 });
    const coachTiny = createAudioCoach({
      window: { AudioContext: GuardAudioContext },
      speechSynthesis: synth2,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Tiny mp3': '/audio/director/tiny.mp3' },
      fetchFn: tinyFetch,
    });
    coachTiny.speakCue('Tiny mp3', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(synth2.spoken).toHaveLength(1);
    coachTiny.dispose();

    const hangingFetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const synth3 = createMockSpeechSynthesis({ voiceCount: 2 });
    const coachTimeout = createAudioCoach({
      window: { AudioContext: GuardAudioContext },
      speechSynthesis: synth3,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Slow mp3': '/audio/director/slow.mp3' },
      fetchFn: hangingFetch,
    });
    coachTimeout.speakCue('Slow mp3', true);
    await vi.advanceTimersByTimeAsync(AUDIO_FETCH_TIMEOUT_MS + 10);
    expect(synth3.spoken).toHaveLength(1);
    expect(synth3.spoken[0]!.text).toBe('Slow mp3');
    coachTimeout.dispose();
  });

  it('bounds SpeechSynthesis watchdog to 1,200ms when 0 voices exist so speakSequence does not stall 12s per clip', async () => {
    vi.useFakeTimers();
    const synth = createMockSpeechSynthesis({ voiceCount: 0 });
    const spokenEvents: string[] = [];
    const dispatchEvent = vi.fn((ev: Event) => {
      const ce = ev as CustomEvent<{ text: string }>;
      if (ce.type === 'cadre:spoken-cue') spokenEvents.push(ce.detail.text);
      return true;
    });

    const coach = createAudioCoach({
      window: { dispatchEvent },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: {},
    });

    let completed = false;
    const seqPromise = coach
      .speakSequence(['Shot 1 of 3.', 'Stand by the window.', "Raise your hand when you're ready."], {
        gapMs: 100,
      })
      .then(() => {
        completed = true;
      });

    expect(synth.spoken).toHaveLength(1);
    expect(spokenEvents).toEqual(['Shot 1 of 3.']);

    // Still waiting just before 1,200ms
    await vi.advanceTimersByTimeAsync(1_199);
    expect(synth.cancelCalls).toBe(0);

    // At 1,200ms -> clip 1 watchdog cancels & moves through 100ms gap to clip 2
    await vi.advanceTimersByTimeAsync(1);
    expect(synth.cancelCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(synth.spoken).toHaveLength(2);

    // Clip 2 (1,200ms) + gap (100ms) + Clip 3 (1,200ms) -> completes well under 5s total
    await vi.advanceTimersByTimeAsync(1_200 + 100 + 1_200);
    await seqPromise;
    expect(completed).toBe(true);
    expect(spokenEvents).toEqual([
      'Shot 1 of 3.',
      'Stand by the window.',
      "Raise your hand when you're ready.",
    ]);
    expect(coach.isSpeakingSequence()).toBe(false);
    expect(coach.isActivelySpeaking()).toBe(false);
    coach.dispose();
  });

  it('reports isSpeakingSequence() true across non-urgent speakSequence clips and gapMs until completion', async () => {
    vi.useFakeTimers();
    const sources: Array<{ onended: (() => void) | null }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class NonUrgentSeqAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { onended: null as (() => void) | null };
        sources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
        };
      }
    }

    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: { AudioContext: NonUrgentSeqAudioContext },
      studioVoiceManifest: { A: '/audio/director/a.mp3', B: '/audio/director/b.mp3' },
      fetchFn,
    });

    const seqPromise = coach.speakSequence(['A', 'B'], { gapMs: 150, urgent: false });
    expect(coach.isSpeakingSequence()).toBe(true);
    expect(coach.isActivelySpeaking()).toBe(true);

    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toHaveLength(1);
    sources[0]!.onended?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(coach.isSpeakingSequence()).toBe(true);

    await vi.advanceTimersByTimeAsync(150);
    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toHaveLength(2);
    expect(coach.isSpeakingSequence()).toBe(true);
    sources[1]!.onended?.();
    await seqPromise;

    expect(coach.isSpeakingSequence()).toBe(false);
    expect(coach.isActivelySpeaking()).toBe(false);
    coach.dispose();
  });

  it('speakSequence deferIfBusy stores a single deferred cue, replaces older deferred cue, and plays it INTER_CUE_GAP_MS after the active sequence ends', async () => {
    vi.useFakeTimers();
    let clockMs = 1_000;
    const sources: Array<{ onended: (() => void) | null; url?: string }> = [];
    const playedEvents: Array<{ text: string; at: number }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class DeferMockAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { onended: null as (() => void) | null };
        sources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
        };
      }
    }

    const fakeWin = {
      AudioContext: DeferMockAudioContext,
      dispatchEvent: (ev: Event) => {
        const custom = ev as CustomEvent<{ text: string }>;
        playedEvents.push({ text: custom.detail.text, at: clockMs });
        return true;
      },
    };
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: fakeWin,
      studioVoiceManifest: {
        A: '/audio/director/a.mp3',
        B: '/audio/director/b.mp3',
        C: '/audio/director/c.mp3',
      },
      fetchFn,
      nowFn: () => clockMs,
    });

    const firstPromise = coach.speakSequence(['A'], { gapMs: 120, urgent: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toHaveLength(1);
    expect(playedEvents.map((e) => e.text)).toEqual(['A']);

    // Queue B then replace with C while A is active
    clockMs += 100;
    await coach.speakSequence(['B'], { gapMs: 120, urgent: false, deferIfBusy: true });
    clockMs += 100;
    await coach.speakSequence(['C'], { gapMs: 120, urgent: false, deferIfBusy: true });

    // A must not be cancelled and nothing else played yet
    expect(sources).toHaveLength(1);
    expect(playedEvents.map((e) => e.text)).toEqual(['A']);

    // Finish A at clockMs = 1200
    sources[0]!.onended?.();
    await firstPromise;
    await vi.advanceTimersByTimeAsync(INTER_CUE_GAP_MS - 1);
    expect(sources).toHaveLength(1);

    // At INTER_CUE_GAP_MS (600ms), C plays (B was replaced)
    clockMs += INTER_CUE_GAP_MS;
    await vi.advanceTimersByTimeAsync(1);
    expect(sources).toHaveLength(2);
    expect(playedEvents.map((e) => e.text)).toEqual(['A', 'C']);

    sources[1]!.onended?.();
    await vi.advanceTimersByTimeAsync(0);
    coach.dispose();
  });

  it('drops deferred cue older than DEFERRED_CUE_MAX_AGE_MS and clears deferred slot on urgent countdown digit', async () => {
    vi.useFakeTimers();
    let clockMs = 5_000;
    const sources: Array<{ onended: (() => void) | null }> = [];
    const played: string[] = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class ExpireMockAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { onended: null as (() => void) | null };
        sources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
        };
      }
    }

    const fakeWin = {
      AudioContext: ExpireMockAudioContext,
      dispatchEvent: (ev: Event) => {
        played.push((ev as CustomEvent<{ text: string }>).detail.text);
        return true;
      },
    };
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const coach = createAudioCoach({
      window: fakeWin,
      studioVoiceManifest: {
        A: '/audio/director/a.mp3',
        STALE: '/audio/director/stale.mp3',
        '3': '/audio/director/3.mp3',
      },
      fetchFn,
      nowFn: () => clockMs,
    });

    // Case 1: Deferred cue expires after DEFERRED_CUE_MAX_AGE_MS
    const p1 = coach.speakSequence(['A'], { urgent: true });
    await vi.advanceTimersByTimeAsync(0);
    await coach.speakSequence(['STALE'], { urgent: false, deferIfBusy: true });
    clockMs += DEFERRED_CUE_MAX_AGE_MS + 1;
    sources[0]!.onended?.();
    await p1;
    await vi.advanceTimersByTimeAsync(INTER_CUE_GAP_MS + 100);
    expect(played).toEqual(['A']);

    // Case 2: Urgent countdown digit preempts and clears deferred slot
    const p2 = coach.speakSequence(['A'], { urgent: true });
    await vi.advanceTimersByTimeAsync(0);
    await coach.speakSequence(['STALE'], { urgent: false, deferIfBusy: true });
    coach.speakCue('3', true);
    await vi.advanceTimersByTimeAsync(0);
    await p2;
    sources.at(-1)?.onended?.();
    await vi.advanceTimersByTimeAsync(INTER_CUE_GAP_MS + 100);
    expect(played).toEqual(['A', 'A', '3']);

    coach.dispose();
  });

  it('silenceNow stops active clip, cancels speaking synthesis, clears deferred queue/gap timer, and reports whether a cue was interrupted', async () => {
    vi.useFakeTimers();
    const startedSources: Array<{ stopped: boolean; onended: (() => void) | null }> = [];
    const played: string[] = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class SilenceMockAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 2.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { stopped: false, onended: null as (() => void) | null };
        startedSources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
          stop: () => {
            rec.stopped = true;
          },
        };
      }
    }

    const synth = createMockSpeechSynthesis({ speaking: false, pending: false });
    const coach = createAudioCoach({
      window: {
        AudioContext: SilenceMockAudioContext,
        dispatchEvent: (ev: Event) => {
          played.push((ev as CustomEvent<{ text: string }>).detail.text);
          return true;
        },
      },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: {
        A: '/audio/director/a.mp3',
        B: '/audio/director/b.mp3',
        DEFERRED: '/audio/director/deferred.mp3',
      },
      fetchFn: vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => new ArrayBuffer(512),
      })) as unknown as typeof fetch,
    });

    // Idle silenceNow does not cancel speechSynthesis and reports interrupted=false
    expect(coach.silenceNow()).toEqual({ interrupted: false, lastCue: null });
    expect(synth.cancelCalls).toBe(0);

    // Start a sequence + enqueue a deferred cue
    const seqPromise = coach.speakSequence(['A', 'B'], { gapMs: 500, urgent: true });
    await vi.advanceTimersByTimeAsync(0);
    await coach.speakSequence(['DEFERRED'], { urgent: false, deferIfBusy: true });
    expect(startedSources).toHaveLength(1);
    expect(coach.isActivelySpeaking()).toBe(true);

    // Simulate OS speech synthesis also speaking
    synth.speakingState = true;
    const silenced = coach.silenceNow();
    expect(silenced).toEqual({ interrupted: true, lastCue: 'B' });
    expect(startedSources[0]!.stopped).toBe(true);
    expect(synth.cancelCalls).toBe(1);
    expect(coach.isActivelySpeaking()).toBe(false);
    expect(coach.isSpeakingSequence()).toBe(false);

    // Waiter resolves immediately and neither B nor DEFERRED ever plays
    await seqPromise;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(startedSources).toHaveLength(1);
    expect(played).toEqual(['A']);

    // Also clears sequence gap timer between clips
    const gapPromise = coach.speakSequence(['A', 'B'], { gapMs: 500, urgent: true });
    await vi.advanceTimersByTimeAsync(0);
    startedSources[1]!.onended?.();
    await vi.advanceTimersByTimeAsync(0);
    const silencedInGap = coach.silenceNow();
    expect(silencedInGap.interrupted).toBe(true);
    await gapPromise;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(startedSources).toHaveLength(2);

    coach.dispose();
  });

  it('skips fetch and falls back to speechSynthesis when navigator.onLine is false and clip is absent from Cache Storage', async () => {
    const startedSources: Array<{ onended: (() => void) | null }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    class OfflineMissAudioContext extends AudioContextCtor {
      decodeAudioData = vi.fn(async () => ({
        duration: 1.0,
        getChannelData: () => new Float32Array(24),
      }));
      createBufferSource() {
        const rec = { onended: null as (() => void) | null };
        startedSources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
        };
      }
    }

    const cacheMatch = vi.fn(async () => undefined);
    vi.stubGlobal('caches', { match: cacheMatch });
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const synth = createMockSpeechSynthesis({ voiceCount: 2 });
    const coach = createAudioCoach({
      navigator: { onLine: false },
      window: { AudioContext: OfflineMissAudioContext },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Hold steady.': '/audio/director/hold-steady.mp3' },
      fetchFn,
    });

    await coach.preloadClips(['Hold steady.']);
    expect(cacheMatch).toHaveBeenCalledWith('/audio/director/hold-steady.mp3');
    expect(fetchFn).not.toHaveBeenCalled();

    coach.speakCue('Hold steady.', true);
    await vi.waitFor(() => expect(synth.spoken).toHaveLength(1));
    expect(synth.spoken[0]!.text).toBe('Hold steady.');
    expect(startedSources).toHaveLength(0);
    expect(fetchFn).not.toHaveBeenCalled();

    coach.dispose();
  });

  it('decodes and plays cached studio audio from Cache Storage with zero fetch when navigator.onLine is false', async () => {
    const startedSources: Array<{ onended: (() => void) | null }> = [];
    const { AudioContextCtor } = createMockAudioContextFactory('running');
    const decodeAudioData = vi.fn(async () => ({
      duration: 1.0,
      getChannelData: () => new Float32Array(24),
    }));
    class OfflineHitAudioContext extends AudioContextCtor {
      decodeAudioData = decodeAudioData;
      createBufferSource() {
        const rec = { onended: null as (() => void) | null };
        startedSources.push(rec);
        const base = super.createBufferSource();
        return {
          ...base,
          get onended() {
            return rec.onended;
          },
          set onended(fn: (() => void) | null) {
            rec.onended = fn;
          },
        };
      }
    }

    const cacheMatch = vi.fn(async (url: string) =>
      url === '/audio/director/got-it.mp3'
        ? {
            ok: true,
            status: 200,
            headers: { get: () => 'audio/mpeg' },
            arrayBuffer: async () => new ArrayBuffer(512),
          }
        : undefined
    );
    vi.stubGlobal('caches', { match: cacheMatch });
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'audio/mpeg' },
      arrayBuffer: async () => new ArrayBuffer(512),
    })) as unknown as typeof fetch;

    const synth = createMockSpeechSynthesis({ voiceCount: 2 });
    const coach = createAudioCoach({
      navigator: { onLine: false },
      window: { AudioContext: OfflineHitAudioContext },
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      studioVoiceManifest: { 'Got it.': '/audio/director/got-it.mp3' },
      fetchFn,
    });

    coach.speakCue('Got it.', true);
    await vi.waitFor(() => expect(startedSources).toHaveLength(1));
    expect(cacheMatch).toHaveBeenCalledWith('/audio/director/got-it.mp3');
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(synth.spoken).toHaveLength(0);

    coach.dispose();
  });
});
