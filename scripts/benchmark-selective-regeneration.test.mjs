import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const script = new URL('./benchmark-selective-regeneration.mjs', import.meta.url).pathname;

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
  });
}

describe('benchmark-selective-regeneration runner arguments', () => {
  it('rejects a missing label value', () => {
    const result = run(['--label']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--label requires a non-empty value');
  });

  it('rejects an unsafe label path', () => {
    const result = run(['--label', '../escape']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--label must be');
  });

  it('rejects unknown scenarios and options', () => {
    expect(run(['--scenarios', 'small,unknown']).status).toBe(2);
    expect(run(['--scenarios', 'all,nope']).status).toBe(2);
    expect(run(['--unknown']).status).toBe(2);
    expect(run(['unexpected']).status).toBe(2);
  });

  it('rejects invalid repetition counts', () => {
    for (const value of ['0', '21', '1.5', 'many']) {
      const result = run(['--reps', value]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('--reps must be an integer from 1 to 20');
    }
  });

  it('prints usage for --help', () => {
    const result = run(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: node scripts/benchmark-selective-regeneration.mjs');
  });
});
