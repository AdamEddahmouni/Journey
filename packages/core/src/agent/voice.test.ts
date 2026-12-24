import { describe, expect, it } from 'vitest';
import {
  BargeInController,
  TranscriptAssembler,
  createEnergyVad,
  type SpeakOptions,
} from './voice.js';

function frame(amplitude: number, length = 8): Float32Array {
  return new Float32Array(length).fill(amplitude);
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('createEnergyVad', () => {
  it('reports start, continued speech, hangover and end', () => {
    const vad = createEnergyVad({ hangoverFrames: 3 });

    expect(vad.push(frame(0.5))).toBe('speech-start');
    expect(vad.push(frame(0.5))).toBe('speech');
    expect(vad.push(frame(0))).toBe('speech');
    expect(vad.push(frame(0))).toBe('speech');
    expect(vad.push(frame(0))).toBe('speech-end');
    expect(vad.push(frame(0))).toBe('silence');
  });

  it('stays silent when the threshold is never crossed', () => {
    const vad = createEnergyVad();

    expect(vad.push(frame(0.001))).toBe('silence');
    expect(vad.push(frame(0))).toBe('silence');
    expect(vad.push(frame(0.001))).toBe('silence');
  });

  it('honours a custom threshold', () => {
    const vad = createEnergyVad({ threshold: 0.9 });

    expect(vad.push(frame(0.5))).toBe('silence');
    expect(vad.push(frame(0.95))).toBe('speech-start');
  });

  it('restarts the hangover when speech resumes', () => {
    const vad = createEnergyVad({ hangoverFrames: 3 });

    vad.push(frame(0.5));
    expect(vad.push(frame(0))).toBe('speech');
    expect(vad.push(frame(0))).toBe('speech');
    expect(vad.push(frame(0.5))).toBe('speech');
    // The quiet count restarted, so two quiet frames are not enough to end.
    expect(vad.push(frame(0))).toBe('speech');
    expect(vad.push(frame(0))).toBe('speech');
  });

  it('starts a new utterance after an end', () => {
    const vad = createEnergyVad({ hangoverFrames: 1 });

    expect(vad.push(frame(0.5))).toBe('speech-start');
    expect(vad.push(frame(0))).toBe('speech-end');
    expect(vad.push(frame(0.5))).toBe('speech-start');
  });

  it('treats an empty frame as silence', () => {
    const vad = createEnergyVad();

    expect(vad.push(new Float32Array(0))).toBe('silence');
  });
});

describe('TranscriptAssembler', () => {
  it('shows the current partial after committed finals', () => {
    const transcript = new TranscriptAssembler();

    transcript.pushFinal('Hello there.');
    transcript.pushPartial('How are');
    expect(transcript.text).toBe('Hello there. How are');

    transcript.pushPartial('How are you');
    expect(transcript.text).toBe('Hello there. How are you');
  });

  it('replaces a matching partial with its final instead of duplicating it', () => {
    const transcript = new TranscriptAssembler();

    transcript.pushPartial('Hello world');
    transcript.pushFinal('Hello world');
    expect(transcript.text).toBe('Hello world');

    transcript.pushPartial('Hello world');
    transcript.pushFinal('Hello world');
    expect(transcript.text).toBe('Hello world Hello world');
  });

  it('joins finals with a space', () => {
    const transcript = new TranscriptAssembler();

    transcript.pushFinal('one');
    transcript.pushFinal('two');
    expect(transcript.text).toBe('one two');
  });

  it('resets finals and the partial', () => {
    const transcript = new TranscriptAssembler();

    transcript.pushFinal('kept');
    transcript.pushPartial('draft');
    transcript.reset();

    expect(transcript.text).toBe('');
    transcript.pushPartial('fresh');
    expect(transcript.text).toBe('fresh');
  });
});

describe('BargeInController', () => {
  it('resolves played when play completes', async () => {
    const controller = new BargeInController();
    const playing = deferred<void>();
    const played = controller.speak({
      text: 'hello',
      synthesize: async () => Buffer.from('audio'),
      play: () => playing.promise,
    });

    playing.resolve();
    await expect(played).resolves.toBe('played');
  });

  it('resolves cancelled and aborts the signal when the user speaks', async () => {
    const controller = new BargeInController();
    const started = deferred<void>();
    const playing = deferred<void>();
    let signal: AbortSignal | undefined;

    const spoken = controller.speak({
      text: 'hello',
      synthesize: async () => Buffer.from('audio'),
      play: (_audio, playbackSignal) => {
        signal = playbackSignal;
        started.resolve();
        return playing.promise;
      },
    });

    await started.promise;
    controller.onUserSpeech();

    await expect(spoken).resolves.toBe('cancelled');
    expect(signal?.aborted).toBe(true);
  });

  it('cancels the previous utterance when a new one starts', async () => {
    const controller = new BargeInController();
    const firstStarted = deferred<void>();
    const firstPlaying = deferred<void>();
    const secondPlaying = deferred<void>();
    let firstSignal: AbortSignal | undefined;

    const first = controller.speak({
      text: 'first',
      synthesize: async () => Buffer.from('one'),
      play: (_audio, playbackSignal) => {
        firstSignal = playbackSignal;
        firstStarted.resolve();
        return firstPlaying.promise;
      },
    });
    await firstStarted.promise;

    const second = controller.speak({
      text: 'second',
      synthesize: async () => Buffer.from('two'),
      play: () => secondPlaying.promise,
    });

    await expect(first).resolves.toBe('cancelled');
    expect(firstSignal?.aborted).toBe(true);

    secondPlaying.resolve();
    await expect(second).resolves.toBe('played');
  });

  it('does not synthesize or play after being cancelled', async () => {
    const controller = new BargeInController();
    const synthesized = deferred<void>();
    let played = false;
    const options: SpeakOptions = {
      text: 'hello',
      synthesize: async () => {
        await synthesized.promise;
        return Buffer.from('audio');
      },
      play: async () => {
        played = true;
      },
    };

    const spoken = controller.speak(options);
    controller.onUserSpeech();
    synthesized.resolve();

    await expect(spoken).resolves.toBe('cancelled');
    expect(played).toBe(false);
  });
});
