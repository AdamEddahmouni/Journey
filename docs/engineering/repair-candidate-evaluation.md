# Repair candidate evaluation

Intelligent drift repair proposes replacement targets for changed application controls instead of
requiring an explicit target for every step. This page records the deterministic method and the
measured fixture results. It is a bounded fixture evaluation, not a general compatibility claim.

## Method

`journey drift repair --discover` (or `--snapshot`) ranks candidate controls from a bounded page
snapshot. Each candidate carries weighted reasons drawn from accessible role and name, related
wording, stable attributes (`data-testid`, id, name, placeholder, link path, autocomplete,
`aria-controls`), landmark and nearest-heading context, relative position, structural path,
previous-step context and expected assertion outcomes. A candidate needs an identity anchor (name,
stable attribute, expected text or target anchor) before it can be considered at all; page context
alone never produces a replacement.

The discovery result is classified as:

- `high-confidence`: score at least 50, unique protocol-valid locator, identity anchor, and either
  no other anchored candidate or a margin of at least 10 points over the runner-up.
- `ambiguous`: plausible candidate exists but the margin, unique locator or score is insufficient;
  a reviewer must select explicitly with `--candidate <id> --confirm-ambiguous`.
- `unsupported`: no identity anchor, no eligible visible control, an action without a target, the
  original target is present or hidden, or the observed failure is a wrong outcome rather than a
  missing target. Hidden, disabled and covered controls are excluded and listed with reasons.

Before a proposal is built, revalidation checks the chosen target against the observed snapshot:
exactly one match, visible and actionable for the step action. A proposal is never applied
implicitly; `--apply` is required. Repair undo restores the previous digest and appends an undo
record; a stale undo refuses.

## Application-version fixtures

`tests/fixtures/drifting/app-versions/v1/` and `v2/` contain paired pages for nine scenarios:

| Scenario     | v1 control                         | v2 change                                             | Expected discovery                                       |
| ------------ | ---------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `renamed`    | button "Show summary"              | renamed to "View summary"                             | high-confidence, correct target                          |
| `relocated`  | button "Export orders" in toolbar  | moved to order actions and renamed "Download orders"  | high-confidence, correct target                          |
| `navigation` | link "Reports" in primary nav      | menu item "Reports" in primary nav                    | high-confidence, correct target                          |
| `menu`       | menu item "Preferences"            | renamed menu item "Settings"                          | high-confidence, correct target                          |
| `duplicates` | single "Download report" in Orders | duplicate in Orders and Invoices with stable test ids | high-confidence with original context; ambiguous without |
| `hidden`     | visible "Delete workspace"         | hidden "Delete workspace"                             | unsupported (`repair.target-hidden`)                     |
| `removed`    | button "Legacy export"             | removed; unrelated controls remain                    | unsupported                                              |
| `workflow`   | button "Publish"                   | "Choose channel" plus disabled "Publish now"          | unsupported                                              |
| `state`      | button "Continue to billing"       | loading and "Sign in" state                           | unsupported                                              |

The integration test opens both versions in real Chromium, captures snapshots, passes the v1
element context for the original target, and evaluates every scenario. The `duplicates` scenario
is also evaluated without original context and must stay ambiguous.

## Measured results

Environment: Linux x86_64, Node.js 24.22.1, Playwright 1.66.1 / Chromium 161.0.8219.4, 1440×900
fixture viewport. Command:

```sh
JOURNEY_REPAIR_EVIDENCE=/tmp/repair-metrics.json \
  pnpm exec vitest run tests/integration/repair-candidates.test.ts --project unit --maxWorkers=1
```

| Metric                             | Result                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| Scenarios evaluated                | 9 (5 recoverable, 4 unrecoverable)                                             |
| Correct high-confidence recoveries | 5 / 5 recoverable scenarios                                                    |
| Candidate correctness              | 1.00                                                                           |
| False recoveries                   | 0 / 9 scenarios (high-confidence recommendation with a wrong or unsafe target) |
| Safe refusals                      | 4 / 4 unrecoverable scenarios returned `unsupported` with no recommendation    |
| Duplicate controls without context | `ambiguous`, no recommendation, two ranked candidates                          |

Per-scenario outcomes match the table above: `renamed` selects role button "View summary";
`relocated` selects role button "Download orders"; `navigation` selects role menuitem "Reports";
`menu` selects role menuitem "Settings"; `duplicates` with context selects test id
`download-orders`; `hidden` reports `repair.target-hidden`; `removed`, `workflow` and `state`
return `unsupported`; `workflow` excludes the disabled "Publish now" control.

A separate real-browser integration test runs live discovery against the `renamed` v2 fixture,
revalidates the candidate, applies the proposal to a new project file, and completes a fresh
`recordProject` replay of the repaired steps (capture-only) to confirm the target resolves.

## Limitations

- Fixture coverage is nine small synthetic pages, not third-party applications with unknown
  dynamic behavior or authentication boundaries.
- Candidate discovery applies to target-bearing `click`, `hover`, `focus`, `type`, `select` and
  `assert` steps. Navigate URLs, waits, scroll steps and desktop projects still require explicit
  edits.
- Discovery runs steps before the affected step. An earlier drifted step can fail prefix replay
  before candidates are collected; repair steps in order. Consequential prior actions stay blocked
  unless the caller explicitly passes `--allow-consequential-actions`.
- Original element context is optional. Without a previous snapshot (`--original-snapshot` or an
  API caller's reference), duplicates with identical accessible names remain ambiguous by design.
- Revalidation checks the observed snapshot only. A fresh replay (`journey drift regenerate` or
  `journey record`) is still needed to confirm the full application workflow.
- The word-family list is a small, deterministic vocabulary; unrelated wording with no shared
  token, stable attribute or expected outcome is intentionally unsupported rather than guessed.
