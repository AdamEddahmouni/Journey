/**
 * Voice logic for the agent: voice activity detection, transcript assembly and
 * barge-in. Everything in this file is pure and audio-free - the microphone and
 * speaker adapters live elsewhere, and tests drive these pieces with
 * synthetic frames and stub synthesis/playback functions.
 */

/** What one frame of audio means for the speech state machine. */
export type VadEvent = 'silence' | 'speech-start' | 'speech' | 'speech-end';

/** Voice activity detection over a stream of audio frames. */
export interface Vad {
  push(samples: Float32Array): VadEvent;
}

export interface EnergyVadOptions {
  /** RMS at or above this value counts as speech. Default 0.02. */
  threshold?: number;
  /** Consecutive quiet frames before speech ends. Default 3. */
  hangoverFrames?: number;
}

function rootMeanSquare(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

/**
 * Energy-based VAD: speech starts when a frame's RMS reaches the threshold,
 * continues until `hangoverFrames` consecutive frames fall below it (so a
 * short pause mid-sentence does not cut the utterance), and reports silence
 * while idle.
 */
export function createEnergyVad(options: EnergyVadOptions = {}): Vad {
  const threshold = options.threshold ?? 0.02;
  const hangoverFrames = options.hangoverFrames ?? 3;
  let speaking = false;
  let quietFrames = 0;

  return {
    push(samples: Float32Array): VadEvent {
      const rms = rootMeanSquare(samples);

      if (!speaking) {
        if (rms >= threshold) {
          speaking = true;
          quietFrames = 0;
          return 'speech-start';
        }
        return 'silence';
      }

      if (rms >= threshold) {
        quietFrames = 0;
        return 'speech';
      }

      quietFrames += 1;
      if (quietFrames >= hangoverFrames) {
        speaking = false;
        quietFrames = 0;
        return 'speech-end';
      }
      return 'speech';
    },
  };
}

/**
 * Builds the running transcript from streaming speech-to-text: committed
 * finals plus the current partial, joined with single spaces.
 */
export class TranscriptAssembler {
  private readonly finals: string[] = [];
  private partial = '';

  /** Replace the current partial with a newer, possibly corrected version. */
  pushPartial(text: string): void {
    this.partial = text;
  }

  /**
   * Commit a final. The final is authoritative for its utterance, so it
   * replaces the matching partial instead of being shown next to it - the
   * same words never appear twice.
   */
  pushFinal(text: string): void {
    this.partial = '';
    const final = text.trim();
    if (final) this.finals.push(final);
  }

  get text(): string {
    const partial = this.partial.trim();
    return [...this.finals, ...(partial ? [partial] : [])].join(' ');
  }

  reset(): void {
    this.finals.length = 0;
    this.partial = '';
  }
}

/** A cancellable piece of speech. */
export interface SpeechHandle {
  cancel(): void;
}

export interface SpeakOptions {
  text: string;
  synthesize: (text: string) => Promise<Buffer>;
  play: (audio: Buffer, signal: AbortSignal) => Promise<void>;
}

interface Utterance {
  controller: AbortController;
}

function abortPromise(signal: AbortSignal): Promise<'cancelled'> {
  if (signal.aborted) return Promise.resolve('cancelled');
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
  });
}

/**
 * One spoken utterance at a time, cancelled by user speech or by the next
 * utterance. This controller is the pure part of barge-in: it owns the state
 * and the abort signal. The microphone that calls `onUserSpeech` and the
 * speaker that implements `play` are adapters that live elsewhere.
 */
export class BargeInController implements SpeechHandle {
  private current: Utterance | undefined;

  async speak(options: SpeakOptions): Promise<'played' | 'cancelled'> {
    this.cancel();
    const controller = new AbortController();
    const utterance: Utterance = { controller };
    this.current = utterance;
    const cancelled = abortPromise(controller.signal);

    try {
      const audio = await Promise.race([options.synthesize(options.text), cancelled]);
      if (audio === 'cancelled' || controller.signal.aborted) return 'cancelled';

      return await Promise.race([
        options.play(audio, controller.signal).then(() => 'played' as const),
        cancelled,
      ]);
    } finally {
      if (this.current === utterance) this.current = undefined;
    }
  }

  /** The user started talking: drop whatever is being spoken. */
  onUserSpeech(): void {
    this.cancel();
  }

  cancel(): void {
    this.current?.controller.abort();
  }
}
