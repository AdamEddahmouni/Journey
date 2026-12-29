import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PresentationElement } from '@journey/protocol';
import {
  captionCuesFromElements,
  formatSrt,
  formatVtt,
  parseCaptionFormat,
  readCompositionCaptionCues,
  readRunCaptionCues,
  writeCaptionSidecar,
} from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-captions-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(elements: PresentationElement[]): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: 'Caption fixture',
    target: { url: 'https://example.test/' },
    presentation: {
      width: 1280,
      height: 720,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      elements,
    },
    steps: [{ id: 's1', action: 'navigate', url: 'https://example.test/' }],
  };
}

function makeRun(
  root: string,
  name: string,
  options: { endedAtMs: number; lastFrameMs: number; elements: PresentationElement[] },
): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'frames'), { recursive: true });
  writeFileSync(join(dir, 'demo.journey.json'), JSON.stringify(project(options.elements)));
  writeFileSync(
    join(dir, 'timeline.json'),
    JSON.stringify({
      startedAtMs: 0,
      endedAtMs: options.endedAtMs,
      viewport: { width: 1280, height: 720 },
      events: [],
    }),
  );
  writeFileSync(
    join(dir, 'frames.json'),
    JSON.stringify([
      { file: 'f1.png', tMs: 0 },
      { file: 'f1.png', tMs: options.lastFrameMs },
    ]),
  );
  writeFileSync(join(dir, 'frames', 'f1.png'), '');
  return dir;
}

describe('caption cues', () => {
  it('resolves caption windows and clamps them to the composition length', () => {
    const elements: PresentationElement[] = [
      { id: 'late', kind: 'caption', text: 'After the end', fromMs: 7_000, durationMs: 1_000 },
      { id: 'card', kind: 'title', text: 'Not a caption' },
      { id: 'end', kind: 'caption', text: 'Last words', anchor: 'end', durationMs: 1_000 },
      { id: 'mid', kind: 'caption', text: 'Middle', fromMs: 1_000, durationMs: 2_000 },
    ];
    expect(captionCuesFromElements(elements, 6_200)).toEqual([
      { startMs: 1_000, endMs: 3_000, text: 'Middle', id: 'mid' },
      { startMs: 5_200, endMs: 6_200, text: 'Last words', id: 'end' },
    ]);
    expect(captionCuesFromElements([], 5_000)).toEqual([]);
  });

  it('formats SRT with comma milliseconds and blank-line separation', () => {
    const srt = formatSrt([
      { startMs: 1_500, endMs: 4_250, text: 'Invite a teammate' },
      { startMs: 3_723_004, endMs: 3_724_000, text: 'Line one\r\nLine two' },
    ]);
    expect(srt).toBe(
      '1\n00:00:01,500 --> 00:00:04,250\nInvite a teammate\n\n2\n01:02:03,004 --> 01:02:04,000\nLine one\nLine two\n',
    );
    expect(formatSrt([])).toBe('');
  });

  it('formats WebVTT with dot milliseconds and escaped markup', () => {
    const vtt = formatVtt([
      { startMs: 0, endMs: 2_000, text: 'Use <Team> & invite', id: 'cap-1' },
      { startMs: 2_000, endMs: 3_000, text: 'Second cue' },
    ]);
    expect(vtt).toBe(
      'WEBVTT\n\ncap-1\n00:00:00.000 --> 00:00:02.000\nUse &lt;Team&gt; &amp; invite\n\n2\n00:00:02.000 --> 00:00:03.000\nSecond cue\n',
    );
    // A cue with an id has one identifier line, never an index line plus an id line.
    expect(formatVtt([{ startMs: 0, endMs: 1_000, text: 'x', id: 'a-->b' }])).toBe(
      'WEBVTT\n\na--b\n00:00:00.000 --> 00:00:01.000\nx\n',
    );
    expect(formatVtt([])).toBe('WEBVTT\n');
  });

  it('parses format names case-insensitively and rejects others', () => {
    expect(parseCaptionFormat('SRT')).toBe('srt');
    expect(parseCaptionFormat(' vtt ')).toBe('vtt');
    expect(() => parseCaptionFormat('ass')).toThrow(/srt or vtt/);
  });
});

describe('caption sidecars', () => {
  it('uses the run export length, including the final hold', () => {
    const root = tempDir();
    const runDir = makeRun(root, 'run', {
      endedAtMs: 5_000,
      lastFrameMs: 4_000,
      elements: [
        { id: 'first', kind: 'caption', text: 'First', fromMs: 1_000, durationMs: 2_000 },
        { id: 'last', kind: 'caption', text: 'Last', anchor: 'end', durationMs: 1_000 },
      ],
    });
    expect(readRunCaptionCues(runDir)).toEqual([
      { startMs: 1_000, endMs: 3_000, text: 'First', id: 'first' },
      { startMs: 5_200, endMs: 6_200, text: 'Last', id: 'last' },
    ]);

    const result = writeCaptionSidecar(runDir);
    expect(result.format).toBe('srt');
    expect(result.count).toBe(2);
    expect(result.output).toBe(join(runDir, 'captions.srt'));
    expect(readFileSync(result.output, 'utf8')).toContain('00:00:05,200 --> 00:00:06,200');
  });

  it('infers WebVTT from the output extension and refuses a format conflict', () => {
    const root = tempDir();
    const runDir = makeRun(root, 'run', {
      endedAtMs: 3_000,
      lastFrameMs: 3_000,
      elements: [{ id: 'a', kind: 'caption', text: 'Hello', fromMs: 0, durationMs: 1_000 }],
    });
    const output = join(root, 'out', 'cues.vtt');
    const result = writeCaptionSidecar(runDir, { outputPath: output });
    expect(result.format).toBe('vtt');
    expect(readFileSync(output, 'utf8')).toMatch(
      /^WEBVTT\n\na\n00:00:00\.000 --> 00:00:01\.000\nHello\n$/,
    );
    expect(() => writeCaptionSidecar(runDir, { format: 'srt', outputPath: output })).toThrow(
      /has a \.vtt extension but the requested format is srt/,
    );
  });

  it('maps run captions through composition trims, transitions and clip bounds', () => {
    const root = tempDir();
    makeRun(root, 'runA', {
      endedAtMs: 6_000,
      lastFrameMs: 5_000,
      elements: [
        { id: 'early', kind: 'caption', text: 'Trimmed away', fromMs: 0, durationMs: 500 },
        { id: 'keep', kind: 'caption', text: 'Kept from A', fromMs: 2_000, durationMs: 2_000 },
        { id: 'late', kind: 'caption', text: 'Past the trim', fromMs: 5_000, durationMs: 1_000 },
        { id: 'tail', kind: 'caption', text: 'End anchored A', anchor: 'end', durationMs: 1_000 },
      ],
    });
    makeRun(root, 'runB', {
      endedAtMs: 4_000,
      lastFrameMs: 3_000,
      elements: [{ id: 'b', kind: 'caption', text: 'From B', fromMs: 0, durationMs: 1_500 }],
    });
    const compositionPath = join(root, 'comp.json');
    writeFileSync(
      compositionPath,
      JSON.stringify({
        schemaVersion: 2,
        name: 'Caption composition',
        stage: { width: 1280, height: 720, fps: 30 },
        theme: 'dark',
        clips: [
          { id: 'a', kind: 'run', runDir: 'runA', inMs: 1_000, outMs: 4_000 },
          {
            id: 'b',
            kind: 'run',
            runDir: 'runB',
            inMs: 0,
            outMs: 3_000,
            transition: { kind: 'fade', durationMs: 1_000 },
          },
          { id: 'c', kind: 'card', card: { title: 'Thanks', durationMs: 2_000 } },
        ],
      }),
    );
    // Clip a: source [1000, 4000) -> composition [0, 3000).
    // Clip b: transition 1000 -> composition [2000, 5000).
    // Clip c: composition [5000, 7000), cards have no captions.
    expect(readCompositionCaptionCues(compositionPath)).toEqual([
      { startMs: 1_000, endMs: 3_000, text: 'Kept from A', id: 'a:keep' },
      { startMs: 2_000, endMs: 3_500, text: 'From B', id: 'b:b' },
    ]);
    const output = join(root, 'comp.vtt');
    const result = writeCaptionSidecar(compositionPath, { outputPath: output });
    expect(result.format).toBe('vtt');
    expect(result.count).toBe(2);
    expect(readFileSync(output, 'utf8')).toContain('00:00:02.000 --> 00:00:03.500');
  });

  it('rejects input that is neither a run nor a composition', () => {
    const root = tempDir();
    const file = join(root, 'not-a-run.json');
    writeFileSync(file, JSON.stringify({ schemaVersion: 1 }));
    expect(() => writeCaptionSidecar(file)).toThrow(/not a Journey run directory or composition/);
    expect(() => writeCaptionSidecar(join(root, 'missing'))).toThrow(/not a Journey run directory/);
  });
});
