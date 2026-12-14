#!/usr/bin/env node
import { createProgram } from './index.js';

// Commander actions can reject (invalid plans, provider failures, ...). Report
// the message without a stack trace: no exposed option should look like a crash.
try {
  await createProgram().parseAsync(process.argv);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
