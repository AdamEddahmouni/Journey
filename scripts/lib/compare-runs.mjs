/**
 * Pure helpers for compare-runs.mjs: parse arguments, parse FFmpeg PSNR logs
 * and sample frames inside the shorter run.
 */

/** TrueType fonts checked when --font is not given. */
export const DEFAULT_FONT_CANDIDATES = [
  'C:/Windows/Fonts/arial.ttf',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans.ttf',
];

/** Parse CLI arguments for compare-runs.mjs; return `{ error }` on invalid input. */
export function parseCompareArgs(argv) {
  const allowed = new Set(['--out', '--samples', '--json', '--font']);
  const options = new Map();
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (!allowed.has(arg)) return { error: `Unknown option: ${arg}` };
    if (options.has(arg)) return { error: `${arg} was provided more than once.` };
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) return { error: `${arg} requires a value.` };
    options.set(arg, value);
    index += 1;
  }
  if (positional.length !== 2) return { error: 'Expected two runs: <runA> <runB>.' };
  const samples = Number(options.get('--samples') ?? '8');
  if (!Number.isInteger(samples) || samples < 2) {
    return { error: '--samples must be an integer of at least 2.' };
  }
  return {
    runA: positional[0],
    runB: positional[1],
    samples,
    out: options.get('--out') ?? 'artifacts/comparison.mp4',
    jsonFile: options.get('--json') ?? null,
    requestedFont: options.get('--font') ?? null,
  };
}

const metric = (value) => (Number.isFinite(value) ? Number(value.toFixed(2)) : 'inf');

/** Parse the one-line-per-frame stats log from FFmpeg's psnr filter. */
export function parsePsnrLog(text) {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const fields = Object.fromEntries(
        line
          .split(/\s+/)
          .filter((part) => part.includes(':'))
          .map((part) => part.split(':')),
      );
      const raw = fields.psnr_avg;
      const psnr = raw === undefined ? NaN : /^inf(inity)?$/i.test(raw) ? Infinity : Number(raw);
      return { n: Number(fields.n), psnr };
    });
}

/**
 * Pick evenly spaced samples at or before the shorter run's duration.
 * Identical frames have infinite PSNR and are reported as `"inf"`, because JSON
 * cannot represent Infinity. Mean and minimum use the finite samples.
 */
export function samplePsnr(perFrame, { samples, duration, fps }) {
  const durationMs = Math.round(duration * 1000);
  const usable = perFrame
    .filter((entry) => Number.isFinite(entry.n) && !Number.isNaN(entry.psnr))
    .map((entry) => ({
      n: entry.n,
      psnr: entry.psnr,
      tMs: Math.round(((entry.n - 1) / fps) * 1000),
    }))
    .filter((entry) => entry.tMs >= 0 && entry.tMs < durationMs);
  if (usable.length === 0)
    throw new Error('No frames from the shorter run are available to sample.');
  const count = Math.min(samples, usable.length);
  const step = usable.length / count;
  const chosen = Array.from(
    { length: count },
    (_, index) => usable[Math.min(usable.length - 1, Math.floor((index + 0.5) * step))],
  );
  const finite = chosen.map((entry) => entry.psnr).filter(Number.isFinite);
  const mean =
    finite.length > 0 ? finite.reduce((sum, value) => sum + value, 0) / finite.length : Infinity;
  const min = finite.length > 0 ? Math.min(...finite) : Infinity;
  return {
    samples: chosen.map((entry) => ({ tMs: entry.tMs, psnr: metric(entry.psnr) })),
    meanPsnr: metric(mean),
    minPsnr: metric(min),
  };
}
