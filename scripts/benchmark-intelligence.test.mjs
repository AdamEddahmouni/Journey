import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const script = new URL('./benchmark-intelligence.mjs', import.meta.url).pathname;

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
  });
}

describe('benchmark-intelligence runner arguments', () => {
  it('rejects a missing label value', () => {
    const result = run(['--suite', 'hard', '--label']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--label requires a non-empty value');
  });

  it('rejects an unsafe label path', () => {
    const result = run(['--label', '../escape']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--label must be');
  });

  it('rejects unknown suites and options', () => {
    expect(run(['--suite', 'other']).status).toBe(2);
    expect(run(['--unknown']).status).toBe(2);
    expect(run(['unexpected']).status).toBe(2);
  });

  it('rejects --with-model outside the hard suite', () => {
    const result = run(['--with-model']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('only supported with --suite hard');
    const planning = run(['--suite', 'planning-dev', '--with-model']);
    expect(planning.status).toBe(2);
    expect(planning.stderr).toContain('only supported with --suite hard');
  });

  it('prints usage for --help', () => {
    const result = run(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: node scripts/benchmark-intelligence.mjs');
  });
});
