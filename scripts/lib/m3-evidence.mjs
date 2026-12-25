import { rmSync } from 'node:fs';
import { join } from 'node:path';

/** Synthetic outputs written by build-m3-evidence.mjs under artifacts/m3. */
export const SYNTHETIC_M3_OUTPUTS = [
  'runs',
  'projects',
  'session.json',
  'studio-evidence.json',
  'demo.journey.json',
  'evidence.json',
];

/**
 * Clear only the files and folders the evidence script writes. Live evidence
 * folders and notes in artifacts/m3 (for example live-smoke/ and shell-live/)
 * must stay.
 */
export function clearSyntheticM3Outputs(outRoot) {
  for (const name of SYNTHETIC_M3_OUTPUTS) {
    rmSync(join(outRoot, name), { recursive: true, force: true });
  }
}
