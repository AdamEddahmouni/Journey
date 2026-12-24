/**
 * Voice session adapters: wires the pure voice pieces (VAD and barge-in) to
 * speech-to-text and text-to-speech services so an agent session can listen
 * and speak. The services are plain interfaces, so a cloud recognizer or a
 * local model plugs in without touching the session, and tests drive the whole
 * pipeline with scripted frames and stubs.
 */

import type { BargeInController, Vad } from './voice.js';

/** Batch speech-to-text: one complete utterance in, one transcript out. */
export interface SpeechToText {
  transcribe(audio: Float32Array): Promise<string>;
}

/** Text-to-speech: text in, encoded audio out. */
export interface TextToSpeech {
  synthesize(text: string): Promise<Buffer>;
}

/** Callbacks the session emits as frames and utterances move through it. */
export interface VoiceAdapterEvents {
  /** For streaming recognizers; the batch SpeechToText here only produces finals. */
  onPartial?(text: string): void;
  onFinal?(text: string): void;
  onSpeechStart?(): void;
  onSpeechEnd?(): void;
  onError?(error: Error): void;
}

export interface VoiceSessionOptions {
  vad: Vad;
  stt: SpeechToText;
  tts: TextToSpeech;
  bargeIn: BargeInController;
  events?: VoiceAdapterEvents;
  /** Hard cap on the samples kept for one utterance. Default 30 s at 16 kHz. */
  maxUtteranceSamples?: number;
}

/** 16 kHz mono is the assumed microphone format. */
const DEFAULT_MAX_UTTERANCE_SAMPLES = 16_000 * 30;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function concatenate(chunks: readonly Float32Array[], length: number): Float32Array {
  const audio = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.length;
  }
  return audio;
}

/**
 * Headless playback: a session without a speaker has nothing to wait for, so
 * playback is over immediately. An aborted signal is over too - barge-in
 * resolves, it never rejects.
 */
function playHeadless(_audio: Buffer, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
    resolve();
  });
}

/**
 * One voice session: consumes microphone frames, transcribes finished
 * utterances and speaks replies with barge-in.
 */
export class VoiceSession {
  private readonly vad: Vad;
  private readonly stt: SpeechToText;
  private readonly tts: TextToSpeech;
  private readonly bargeIn: BargeInController;
  private readonly events: VoiceAdapterEvents;
  private readonly maxUtteranceSamples: number;

  private chunks: Float32Array[] = [];
  private buffered = 0;
  private speaking = false;

  constructor(options: VoiceSessionOptions) {
    this.vad = options.vad;
    this.stt = options.stt;
    this.tts = options.tts;
    this.bargeIn = options.bargeIn;
    this.events = options.events ?? {};
    this.maxUtteranceSamples = Math.max(
      0,
      options.maxUtteranceSamples ?? DEFAULT_MAX_UTTERANCE_SAMPLES,
    );
  }

  /** Samples held for the utterance in progress. */
  get bufferedSamples(): number {
    return this.buffered;
  }

  /**
   * Feed one microphone frame through the VAD. Speech frames are buffered,
   * and the end of an utterance is transcribed and reported as a final.
   * Speech-to-text failures surface through `onError` and never reject this
   * promise.
   */
  async pushFrame(samples: Float32Array): Promise<void> {
    const event = this.vad.push(samples);

    switch (event) {
      case 'speech-start':
        this.beginUtterance();
        this.append(samples);
        return;
      case 'speech':
        // A VAD should open an utterance first; tolerate one that does not.
        if (!this.speaking) this.beginUtterance();
        this.append(samples);
        return;
      case 'speech-end':
        await this.endUtterance();
        return;
      case 'silence':
        return;
    }
  }

  /**
   * Speak a reply. Resolves `played` once headless playback finishes, or
   * `cancelled` when barge-in or another utterance aborts it.
   */
  async say(text: string): Promise<'played' | 'cancelled'> {
    return this.bargeIn.speak({
      text,
      synthesize: (value) => this.tts.synthesize(value),
      play: playHeadless,
    });
  }

  /** The user started talking: stop the reply and forget the buffered utterance. */
  interrupt(): void {
    this.bargeIn.onUserSpeech();
    this.dropBuffer();
  }

  private beginUtterance(): void {
    this.speaking = true;
    this.events.onSpeechStart?.();
  }

  private async endUtterance(): Promise<void> {
    this.speaking = false;
    const audio = this.takeBuffer();
    this.events.onSpeechEnd?.();

    if (audio.length === 0) return;

    try {
      const transcript = await this.stt.transcribe(audio);
      this.events.onFinal?.(transcript);
    } catch (error) {
      this.events.onError?.(asError(error));
    }
  }

  private append(samples: Float32Array): void {
    const remaining = this.maxUtteranceSamples - this.buffered;
    if (remaining <= 0 || samples.length === 0) return;

    // Copy: the caller may reuse the frame buffer for the next capture.
    const kept = samples.slice(0, Math.min(samples.length, remaining));
    this.chunks.push(kept);
    this.buffered += kept.length;
  }

  private takeBuffer(): Float32Array {
    const audio = concatenate(this.chunks, this.buffered);
    this.dropBuffer();
    return audio;
  }

  private dropBuffer(): void {
    this.chunks = [];
    this.buffered = 0;
  }
}
