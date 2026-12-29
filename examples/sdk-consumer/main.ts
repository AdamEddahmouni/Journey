/**
 * SDK consumer typecheck example (roadmap K6).
 *
 * This file imports the built public entry point of @journey/core and uses
 * only its exported types. Compile it with:
 *
 *   pnpm --filter @journey/core build
 *   pnpm exec tsc -p examples/sdk-consumer/tsconfig.json
 *
 * It does not start a browser; recording is shown as a typed call site only.
 */

import { readFileSync } from 'node:fs';
import {
  createJourneyClient,
  type JourneyClient,
  type SdkValidationResult,
} from '../../packages/core/dist/index.js';

const projectPath = process.argv[2];
const client: JourneyClient = createJourneyClient();

if (projectPath === undefined) {
  console.error('Usage: node main.js <demo.journey.json>');
  process.exit(2);
}

const project: unknown = JSON.parse(readFileSync(projectPath, 'utf8'));
const result: SdkValidationResult = client.validateProject(project);
if (!result.ok) {
  for (const issue of result.issues) {
    console.error(`${issue.severity} ${issue.code}: ${issue.message}`);
  }
  process.exit(1);
}
console.log(`Valid project: ${result.issues.length} issue(s), no blocking errors.`);
