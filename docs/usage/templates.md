# Presentation templates gallery

Journey Studio includes five built-in presentation templates. A template is a
starting point for title cards, chapter markers, captions, numbered steps and
end cards. Applying one adds ordinary, editable presentation elements to the
open project; it does not lock the project to the template or hide any
rendering behaviour.

Templates are defined once in
[`packages/protocol/src/presentation.ts`](../../packages/protocol/src/presentation.ts)
and shared by Studio and the protocol schema. The complete set is exported as
`PRESENTATION_TEMPLATES`.

## What each template produces

| Template     | Id             | Elements                                                                     | Good for                                                         |
| ------------ | -------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Walkthrough  | `walkthrough`  | Title card, mid-way chapter marker, end card                                 | General product tours and README demos                           |
| Brand intro  | `brand-intro`  | Title card, lower third, end card                                            | Short branded clips where the product name should stay visible   |
| Release note | `release-note` | Title card, "What's new" chapter, "Fixes and improvements" chapter, end card | Launch and changelog videos                                      |
| Feature tour | `feature-tour` | Title card, two numbered step markers, end card                              | Showing one feature in action and then explaining why it matters |
| Onboarding   | `onboarding`   | Welcome title, check-in caption, tip lower third, next-steps end card        | Getting-started and onboarding sequences                         |

All five templates place their non-end elements before the end card and keep
each block clear of the previous one, including on a short 9-second
composition. End cards use `anchor: "end"` so they finish with the composition
without knowing its length. Labels are ordinary strings: edit the text, timing,
layer, position or kind after applying a template.

## Apply a template in Studio

1. Open a project in Studio and find **Presentation elements**.
2. Choose a template from the **Presentation template** menu.
3. Press **Apply template**. The template's elements are appended to the
   project using the project title as the title text and the approximate
   composition length for placement.
4. Edit, reorder or remove elements individually. Every change goes through the
   project state and undo/redo.

Applying the same template twice keeps the first set and gives duplicate ids a
fresh element id for the new set, so both copies stay editable. The source of
truth remains `presentation.elements` in the project JSON; see
[Presentation elements](project-format.md#presentation-elements).

## Example element blocks

The following blocks are the exact `presentation.elements` output from each
template for the title `Atlas` and a 20-second composition (`20_000` ms). You
can paste an `elements` array into a project's `presentation` object and then
validate it. End-anchored cards resolve backwards from the real composition
length when the project is rendered.

### Walkthrough (`walkthrough`)

A 2.5 s title, a chapter at 35% of the composition and a 3 s end card.

```json
[
  {
    "id": "tpl-walkthrough-title",
    "kind": "title",
    "text": "Atlas",
    "subtitle": "A guided walkthrough",
    "fromMs": 0,
    "durationMs": 2500
  },
  {
    "id": "tpl-walkthrough-chapter",
    "kind": "chapter",
    "text": "In the application",
    "fromMs": 7000,
    "durationMs": 2000
  },
  {
    "id": "tpl-walkthrough-end",
    "kind": "end",
    "text": "Thanks for watching",
    "subtitle": "Atlas",
    "anchor": "end",
    "durationMs": 3000
  }
]
```

### Brand intro (`brand-intro`)

A 2 s title, a lower third at 40% of the composition and a 2.5 s end card. The
project's `presentation.brand` controls the accent, typography and persistent
logo mark on top of these elements.

```json
[
  {
    "id": "tpl-brand-title",
    "kind": "title",
    "text": "Atlas",
    "fromMs": 0,
    "durationMs": 2000
  },
  {
    "id": "tpl-brand-lower",
    "kind": "lower-third",
    "text": "Atlas",
    "subtitle": "Recorded with Journey",
    "fromMs": 8000,
    "durationMs": 2500
  },
  {
    "id": "tpl-brand-end",
    "kind": "end",
    "text": "Atlas",
    "subtitle": "Thanks for watching",
    "anchor": "end",
    "durationMs": 2500
  }
]
```

### Release note (`release-note`)

A 2 s title, two chapter blocks starting at 25% of the composition and an end
card.

```json
[
  {
    "id": "tpl-release-title",
    "kind": "title",
    "text": "Atlas",
    "subtitle": "Release notes",
    "fromMs": 0,
    "durationMs": 2000
  },
  {
    "id": "tpl-release-whats-new",
    "kind": "chapter",
    "text": "What's new",
    "fromMs": 5000,
    "durationMs": 2000
  },
  {
    "id": "tpl-release-fixes",
    "kind": "chapter",
    "text": "Fixes and improvements",
    "fromMs": 7000,
    "durationMs": 2000
  },
  {
    "id": "tpl-release-end",
    "kind": "end",
    "text": "Try it now",
    "subtitle": "Atlas",
    "anchor": "end",
    "durationMs": 3000
  }
]
```

### Feature tour (`feature-tour`)

A 2 s title, two numbered steps starting at 30% of the composition and an end
card.

```json
[
  {
    "id": "tpl-tour-title",
    "kind": "title",
    "text": "Atlas",
    "subtitle": "Feature tour",
    "fromMs": 0,
    "durationMs": 2000
  },
  {
    "id": "tpl-tour-step-1",
    "kind": "step",
    "index": 1,
    "text": "The feature in action",
    "fromMs": 6000,
    "durationMs": 2000
  },
  {
    "id": "tpl-tour-step-2",
    "kind": "step",
    "index": 2,
    "text": "Why it matters",
    "fromMs": 8000,
    "durationMs": 2000
  },
  {
    "id": "tpl-tour-end",
    "kind": "end",
    "text": "See it for yourself",
    "subtitle": "Atlas",
    "anchor": "end",
    "durationMs": 3000
  }
]
```

### Onboarding (`onboarding`)

A 2 s welcome title, a caption and a tip starting at 40% of the composition,
and an end card. On a 9-second composition the four blocks land at 0-2 s,
2-4 s, 4-6 s and 6-9 s.

```json
[
  {
    "id": "tpl-onboarding-title",
    "kind": "title",
    "text": "Atlas",
    "subtitle": "Getting started",
    "fromMs": 0,
    "durationMs": 2000
  },
  {
    "id": "tpl-onboarding-caption-1",
    "kind": "caption",
    "text": "Follow along with each step.",
    "fromMs": 8000,
    "durationMs": 2000
  },
  {
    "id": "tpl-onboarding-tip",
    "kind": "lower-third",
    "text": "Tip",
    "subtitle": "Pause or replay any section.",
    "fromMs": 10000,
    "durationMs": 2000
  },
  {
    "id": "tpl-onboarding-end",
    "kind": "end",
    "text": "You're ready to start",
    "subtitle": "Atlas",
    "anchor": "end",
    "durationMs": 3000
  }
]
```

Caption elements can also feed localized caption sidecars: keep each caption's
`id`, translate its `text` in a locale translation file and use
[`journey localize`](cli-reference.md#localize-project).

## Validation

Templates are covered by the protocol schema and tests:

- `projectSchema` parses a project and runs `presentationElementSchema` on each
  element, enforces unique element ids and caps the list at 40 elements.
- [`packages/protocol/src/presentation.test.ts`](../../packages/protocol/src/presentation.test.ts)
  checks every template for schema-valid elements with unique ids, confirms
  each template includes an end card inside the composition, verifies the
  release-note, feature-tour and onboarding windows on a 9-second
  composition, and checks that non-end blocks stay clear of each other and of
  the end card.
- `journey validate <file>` runs the same protocol parsing plus semantic
  checks against a project file.

Run the focused protocol tests with:

```sh
pnpm exec vitest run packages/protocol/src/presentation.test.ts
```

## Contribute a template

Templates are data in the protocol package, so a new one is a small,
well-tested contribution:

1. Add an entry to `PRESENTATION_TEMPLATES` in
   [`packages/protocol/src/presentation.ts`](../../packages/protocol/src/presentation.ts)
   with a unique kebab-case `id`, a short `label`, a clear `description` and a
   `build(title, compositionMs)` function.
2. Return only schema-valid presentation elements. Use a unique id prefix per
   template (for example `tpl-checkout-title`), keep element `kind` values
   within the supported set, use `anchor: "end"` for the closing card and scale
   mid-composition timing with `compositionMs` so short clips stay readable.
   Do not add hidden rendering behaviour: Studio users must be able to edit or
   remove every generated element.
3. Extend
   [`packages/protocol/src/presentation.test.ts`](../../packages/protocol/src/presentation.test.ts)
   so the new template is checked for schema validity, unique ids, timing
   inside the composition, no overlap and a clean fit on a 9-second clip.
   Existing shared template tests run over every entry automatically.
4. Add the template to the tables and example blocks on this page, update the
   template list in the [Studio guide](studio.md), and run the focused protocol
   tests plus `pnpm --filter @journey/protocol typecheck`.
5. Open a pull request following [CONTRIBUTING.md](../../CONTRIBUTING.md).
   Code contributions are accepted under Apache-2.0 with no CLA or DCO.

See [Studio guide](studio.md) for the full presentation editing surface and
[CLI reference](cli-reference.md) for validating and recording the resulting
project.
