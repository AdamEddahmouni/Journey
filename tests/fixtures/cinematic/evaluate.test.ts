import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateCinematics } from './evaluate.js';

/**
 * Opt-in evaluation runner behind scripts/evaluate-cinematics.mjs. Normal
 * `pnpm test` skips this file; the script sets JOURNEY_CINEMATICS=1 and reads
 * the JSON report it writes.
 */
describe.skipIf(process.env.JOURNEY_CINEMATICS !== '1')('cinematic evaluation', () => {
  it('evaluates the fixed corpus and writes the raw report', () => {
    const label = process.env.JOURNEY_CINEMATICS_LABEL ?? 'current';
    const output = process.env.JOURNEY_CINEMATICS_OUT;
    const report = evaluateCinematics(label);
    const target = output ?? join('artifacts', 'velocity', 'cinematics', `${label}.json`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Cinematic evaluation written to ${target}`);
    console.log(JSON.stringify(report.summary, null, 2));
    expect(report.plans.length).toBeGreaterThan(0);
    expect(report.motion.length).toBeGreaterThan(0);
    // Containment is a hard invariant: a target is always inside its frame at
    // the moment the interaction happens.
    for (const entry of report.motion) {
      expect(entry.containmentViolations).toBe(0);
    }
  });
});
