import { describe, expect, it } from 'vitest';
import { BargeInController, type Vad, type VadEvent } from './voice.js';
import { VoiceSession, type SpeechToText, type TextToSpeech } from './voice-adapters.js';

const FRAME = 160;

function speechFrame(): Float32Array {
  return new Float32Array(FRAME).fill(0.5);
}

function silenceFrame(): Float32Array {
  return new Float32Array(FRAME);
}

function joined(...frames: Float32Array[]): Float32Array {
  const merged = new Float32Array(frames.reduce((total, frame) => total + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    merged.set(frame, offset);
    offset += frame.length;
  }
  return merged;
}

/** Returns a scripted sequence of VAD events, then silence. */
class ScriptedVad implements Vad {
  private index = 0;

  constructor(private readonly script: readonly VadEvent[]) {}

  push(_samples: Float32Array): VadEvent {
    const event = this.script[this.index];
    this.index += 1;
    return event ?? 'silence';
  }
}

class RecordingStt implements SpeechToText {
  readonly received: Float32Array[] = [];

  constructor(private readonly respond: () => Promise<string> = async () => 'hello') {}

  transcribe(audio: Float32Array): Promise<string> {
    this.received.push(audio);
    return this.respond();
  }
}

class StubTts implements TextToSpeech {
  readonly requests: string[] = [];

  constructor(private readonly audio: () => Promise<Buffer> = async () => Buffer.from('audio')) {}

  synthesize(text: string): Promise<Buffer> {
    this.requests.push(text);
    return this.audio();
  }
}

describe('VoiceSession', () => {
  it('transcribes one utterance from its buffered speech frames', async () => {
    const stt = new RecordingStt(async () => 'hello');
    const finals: string[] = [];
    const starts: number[] = [];
    const ends: number[] = [];
    const session = new VoiceSession({
      vad: new ScriptedVad(['speech-start', 'speech', 'speech', 'speech-end']),
      stt,
      tts: new StubTts(),
      bargeIn: new BargeInController(),
      events: {
        onFinal: (text) => finals.push(text),
        onSpeechStart: () => starts.push(1),
        onSpeechEnd: () => ends.push(1),
      },
    });
    const first = speechFrame();
    const second = speechFrame();
    const third = speechFrame();

    await session.pushFrame(first);
    await session.pushFrame(second);
    await session.pushFrame(third);
    // The speech-end frame is silence and must not join the utterance.
    await session.pushFrame(silenceFrame());

    expect(stt.received).toHaveLength(1);
    expect(stt.received[0]).toEqual(joined(first, second, third));
    expect(finals).toEqual(['hello']);
    expect(starts).toHaveLength(1);
    expect(ends).toHaveLength(1);
    expect(session.bufferedSamples).toBe(0);
  });

  it('does not transcribe silence', async () => {
    const stt = new RecordingStt();
    const finals: string[] = [];
    const session = new VoiceSession({
      vad: new ScriptedVad(['silence', 'silence', 'silence']),
      stt,
      tts: new StubTts(),
      bargeIn: new BargeInController(),
      events: { onFinal: (text) => finals.push(text) },
    });

    await session.pushFrame(silenceFrame());
    await session.pushFrame(silenceFrame());
    await session.pushFrame(silenceFrame());

    expect(stt.received).toHaveLength(0);
    expect(finals).toEqual([]);
    expect(session.bufferedSamples).toBe(0);
  });

  it('reports STT failures through onError without rejecting the frame', async () => {
    const failure = new Error('recognizer offline');
    const stt = new RecordingStt(async () => {
      throw failure;
    });
    const errors: Error[] = [];
    const finals: string[] = [];
    const session = new VoiceSession({
      vad: new ScriptedVad(['speech-start', 'speech-end']),
      stt,
      tts: new StubTts(),
      bargeIn: new BargeInController(),
      events: {
        onFinal: (text) => finals.push(text),
        onError: (error) => errors.push(error),
      },
    });

    await expect(session.pushFrame(speechFrame())).resolves.toBeUndefined();
    await expect(session.pushFrame(silenceFrame())).resolves.toBeUndefined();

    expect(errors).toEqual([failure]);
    expect(finals).toEqual([]);
  });

  it('caps the buffered utterance at maxUtteranceSamples', async () => {
    const stt = new RecordingStt();
    const session = new VoiceSession({
      vad: new ScriptedVad(['speech-start', 'speech', 'speech', 'speech-end']),
      stt,
      tts: new StubTts(),
      bargeIn: new BargeInController(),
      maxUtteranceSamples: FRAME * 2,
    });

    await session.pushFrame(speechFrame());
    await session.pushFrame(speechFrame());
    await session.pushFrame(speechFrame());

    expect(session.bufferedSamples).toBe(FRAME * 2);

    await session.pushFrame(silenceFrame());

    expect(stt.received).toHaveLength(1);
    expect(stt.received[0]?.length).toBe(FRAME * 2);
    expect(session.bufferedSamples).toBe(0);
  });

  it('interrupt drops the buffered utterance', async () => {
    const stt = new RecordingStt();
    const session = new VoiceSession({
      vad: new ScriptedVad(['speech-start', 'speech-end']),
      stt,
      tts: new StubTts(),
      bargeIn: new BargeInController(),
    });

    await session.pushFrame(speechFrame());
    expect(session.bufferedSamples).toBe(FRAME);

    session.interrupt();
    expect(session.bufferedSamples).toBe(0);

    // The VAD still ends the utterance, but nothing is left to transcribe.
    await session.pushFrame(silenceFrame());
    expect(stt.received).toHaveLength(0);
  });

  it('interrupt cancels the reply being spoken', async () => {
    let release!: (audio: Buffer) => void;
    const pending = new Promise<Buffer>((resolve) => {
      release = resolve;
    });
    const tts = new StubTts(() => pending);
    const session = new VoiceSession({
      vad: new ScriptedVad([]),
      stt: new RecordingStt(),
      tts,
      bargeIn: new BargeInController(),
    });

    const spoken = session.say('hello');
    expect(tts.requests).toEqual(['hello']);

    session.interrupt();
    release(Buffer.from('late audio'));

    await expect(spoken).resolves.toBe('cancelled');
  });

  it('say resolves played once headless playback finishes', async () => {
    const tts = new StubTts();
    const session = new VoiceSession({
      vad: new ScriptedVad([]),
      stt: new RecordingStt(),
      tts,
      bargeIn: new BargeInController(),
    });

    await expect(session.say('hi there')).resolves.toBe('played');
    expect(tts.requests).toEqual(['hi there']);
  });
});
