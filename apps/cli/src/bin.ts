#!/usr/bin/env node
import { runCli } from './index.js';

// Commander actions can reject (invalid plans, provider failures, ...) and the
// parser can reject unknown options. runCli reports the message without a
// stack trace and owns the exit code, so no exposed option looks like a crash.
await runCli(process.argv);
