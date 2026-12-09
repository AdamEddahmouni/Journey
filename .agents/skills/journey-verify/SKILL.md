---
name: journey-verify
description: Choose and run the right validation for a Journey change, then report the actual evidence. Use after implementing or fixing something, before claiming work is complete, before opening a pull request, or when asked "does this pass", "how do I test this" or "is this verified". Covers build, lint, format, typecheck, unit/integration/E2E tests, real-browser recording qualification and honest reporting of skipped or unavailable checks.
---

# Journey verification

Goal: the smallest set of real checks that proves this change, with output you can quote.

1. **Baseline first**: `pnpm install --frozen-lockfile`. Note any pre-existing failure before blaming your
   change.
2. **Pick checks** from the validation matrix in `docs/engineering/quality-and-validation.md` (section 8) -
   it is the authoritative list. In short: docs-only changes check formatting and links; code changes run
   `pnpm verify`; protocol changes add compatibility tests; capture, motion, compositor or encoder changes
   add `pnpm record:e2e` and media inspection; security-boundary changes add a targeted adversarial test,
   independent review and maintainer authorization.
3. **Run them.** Capture the real output; never summarize a failure as a pass.
4. **For media**, confirm at least 1920x1080, H.264, ~30 fps, no audio, duration > 1 s and playability
   (see the `ffprobe` recipe in the quality guide). Extract a few frames and inspect them; flag that a
   human should still watch the final cut.
5. **Report exactly**:

```
Commands run:
- pnpm verify -> <pass/fail, test counts>
- pnpm record:e2e -> <pass/fail/skipped, why>

Not verified:
- <check> - <reason: tool unavailable, platform, opt-in test>

Evidence:
- <test names, ffprobe output, file paths>
```

If a check fails: read the full error, fix the cause, re-run. Do not weaken a test to make it pass; if a
test is wrong, fix it with an explanation. If a tool is unavailable (no Chromium, no FFmpeg, wrong OS),
say so plainly and mark the item unverified.
