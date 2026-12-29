# Pull request

<!-- Use a Conventional Commit title, e.g. fix(cli): validate the output path. The title becomes the squash commit subject.
     Keep co-author trailers (Co-authored-by: Name <email>) in the squash commit body when work had multiple authors. -->

## Summary

<!-- What changed, in one or two sentences. Link the issue: Fixes #12 -->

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

- [ ] I understand the change and can answer review questions about it (including AI-assisted work)
- [ ] No secrets, customer data or generated artifacts (`artifacts/`) are committed
- [ ] Docs updated when behavior or commands changed
