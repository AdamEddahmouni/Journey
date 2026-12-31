# Pull request

<!-- Use a Conventional Commit title, e.g. fix(cli): validate the output path. The title becomes the squash commit subject. -->

## Summary

<!-- What changed, in one or two sentences. Link the issue: Fixes #12 -->

## Scope and stack

<!-- One PR delivers one reviewable outcome. If this PR exceeds the size guide or stack rules in
     docs/engineering/development-workflow.md#5-pull-requests, explain the exception or link the split plan. -->

- Target branch:
- Parent PR / depends on: none
- Child PRs / review order: none
- Not in this PR / follow-ups:

## Motivation

<!-- The problem this solves and why it is worth solving. -->

## Changes

<!-- The notable changes a reviewer should look at first. -->

## Testing

<!-- The commands you ran and their real output. Never paste expected output. -->

Run: `pnpm verify`

- [ ] `pnpm verify` passes
- [ ] Tests added or updated for the change
- [ ] `pnpm record:e2e` passes when the recording pipeline changed (and I watched the output)

## Compatibility

<!-- Does this touch the project format, CLI options, protocol actions or public API?
     New protocol actions or fields must start in packages/protocol with validation and tests. -->

## Screenshots / video

<!-- For UI or visible-output changes, attach a before/after. -->

## Security implications

<!-- Only when relevant: new network access, file access, execution, or untrusted input. -->

## Notes for reviewers

<!-- Known limitations, follow-ups, or open questions. -->

- [ ] This PR is one reviewable outcome and follows the split and size guide, or the exception is explained above
- [ ] If stacked, the target branch, parent PR and review order are stated and this PR contains only its slice
- [ ] I understand the change and can answer review questions about it (including AI-assisted work)
- [ ] No secrets, customer data or generated artifacts (`artifacts/`) are committed
- [ ] Docs updated when behavior or commands changed
