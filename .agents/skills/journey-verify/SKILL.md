---
name: journey-verify
description: Choose and run the right validation for a Journey change, then report the actual evidence. Use after implementing or fixing something, before claiming work is complete, before opening a pull request, or when asked "does this pass", "how do I test this" or "is this verified". Covers build, lint, format, typecheck, unit/integration/E2E tests, real-browser recording qualification and honest reporting of skipped or unavailable checks.
---

# Journey verification

Goal: the smallest set of real checks that proves this change, with output you can quote.

1. **Baseline first** (especially after pulling): `pnpm install --frozen-lockfile`. Note any pre-existing
   failure before blaming your change.
2. **Classify the change** and pick the checks from the matrix in
   `docs/engineering/quality-and-validation.md` (section 8):
   - Docs only -> `pnpm format:check`.
   - Code -> `pnpm verify` (build, lint, format check, typecheck, tests).
   - Protocol/schema -> `pnpm verify` plus round-trip and compatibility tests.
   - Capture / motion / compositor / encoder -> `pnpm verify` plus `pnpm record:e2e` (real Chromium +
     FFmpeg, about a minute), then inspect the MP4 with `ffprobe` and watch it.
   - Security boundary -> `pnpm verify` plus the targeted adversarial test.
3. Run the commands. Capture the real tail of the output; never summarize a failure as a pass.
4. For media, confirm at least: 1920x1080, H.264, ~30 fps, no audio, duration > 1 s, playable.
5. Report exactly:

```
Commands run:
- pnpm verify -> <pass/fail, test counts>
- pnpm record:e2e -> <pass/fail/skipped, why>

Not verified:
- <check> - <reason: tool unavailable, platform, opt-in test>

Evidence:
- <test names, ffprobe output, file paths>
```

If a check fails: read the full error, fix the cause, re-run. Do not weaken a test to make it pass; if a test
is wrong, fix it with an explanation. If a tool is unavailable (no Chromium, no FFmpeg, wrong OS), say so
plainly and mark the item unverified.
