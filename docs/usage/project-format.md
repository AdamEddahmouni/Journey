# Project format

A Journey project is one JSON file (`*.journey.json`) validated by `@journey/protocol`. The same
document drives planning, preview, recording, live presentation and re-export. `schemaVersion` is
`1`; the format is versioned independently from the product version.

```json
{
  "schemaVersion": 1,
  "name": "Landing page walkthrough",
  "target": { "url": "http://localhost:3000" },
  "presentation": {
    "width": 1920,
    "height": 1080,
    "fps": 30,
    "theme": "dark",
    "motion": "smooth"
  },
  "steps": [
    { "id": "step-001", "action": "navigate", "url": "http://localhost:3000" },
    {
      "id": "step-002",
      "action": "scroll",
      "target": { "strategy": "heading", "name": "Features" }
    },
    { "id": "step-003", "action": "wait", "durationMs": 750, "scene": "Introduction" }
  ]
}
```

## Top level

| Field           | Type   | Rules                                                          |
| --------------- | ------ | -------------------------------------------------------------- |
| `schemaVersion` | number | Must be exactly `1`                                            |
| `name`          | string | 1-120 characters                                               |
| `target.url`    | string | `http` or `https` URL; localhost and private hosts are allowed |
| `presentation`  | object | See below                                                      |
| `steps`         | array  | 1-500 steps                                                    |

`schemaVersion` is required, but there is no `scene` field at the project level: scenes are names
attached to steps (see [Scenes](#scenes)).

## Presentation

The presentation block describes the encoded output stage, not the browser viewport. The
application always runs at a 1920x1080 viewport and is scaled into the stage.

| Field    | Type   | Rules                                                                         | Default  |
| -------- | ------ | ----------------------------------------------------------------------------- | -------- |
| `width`  | number | integer 320-7680                                                              | `1920`   |
| `height` | number | integer 240-4320                                                              | `1080`   |
| `fps`    | number | integer 1-120                                                                 | `30`     |
| `theme`  | string | `light` or `dark`                                                             | `dark`   |
| `motion` | string | `smooth` or `none`                                                            | `smooth` |
| `stage`  | object | Optional: `background` (`theme`, `dark`, `light`, `grid`) and `radius` (0-48) | absent   |
| `cursor` | string | Optional: `arrow` or `dot`                                                    | `arrow`  |

`motion: "none"` keeps the overview camera and snaps the cursor; `smooth` animates both. The
encoder requires even dimensions, and large stages cost proportionally more memory and time.
1920x1080 is the qualified default; square and portrait stages are verified with ffprobe and a
full decode, but human visual review of every aspect ratio is still pending.

`stage` and `cursor` are appearance-only and additive: an absent field is exactly the previous
look, so old projects render unchanged. `background: "theme"` follows the presentation theme;
`dark` and `light` pin the palette; `grid` adds a faint engineering grid. `radius` is the window
corner radius in design pixels (`0` is a square window).

### Presentation elements

`presentation.elements` is an optional list (at most 40) of structured overlays, and
`presentation.brand` configures their accent, typography and the persistent corner mark. They are
data, not baked pixels: the compositor draws them, so they stay editable and re-renderable.

| Kind          | Required fields  | Draws                                               |
| ------------- | ---------------- | --------------------------------------------------- |
| `title`       | `text`           | A full-stage title card with an optional `subtitle` |
| `end`         | `text`           | The same card, normally anchored to the end         |
| `chapter`     | `text`           | A small section marker                              |
| `caption`     | `text`           | A manual caption at the bottom                      |
| `lower-third` | `text`           | A lower-third bar with an optional `subtitle`       |
| `callout`     | `text`, `region` | A bubble with a leader line to a viewport region    |
| `highlight`   | `region`         | An outlined region over the application             |
| `step`        | `index`          | A numbered instructional marker                     |

Every element also accepts `id` (unique), `fromMs`, `durationMs`, `anchor` (`start` or `end`),
`layer` (draw order), `x` and `y` (normalized stage position). An `end`-anchored element is placed
backwards from the composition length, so an end card needs no timing knowledge. Elements fade
in and out. `region` is in application-viewport pixels at that moment.

```json
"presentation": {
  "width": 1920, "height": 1080, "fps": 30, "theme": "dark", "motion": "smooth",
  "elements": [
    { "id": "intro", "kind": "title", "text": "Atlas walkthrough", "durationMs": 2500 },
    { "id": "outro", "kind": "end", "text": "Thanks for watching", "anchor": "end" }
  ],
  "brand": { "name": "Atlas", "accent": "#38bdf8", "font": "system",
             "logo": { "text": "Atlas", "position": "top-right" } }
}
```

## Steps

Every step has:

| Field    | Type   | Rules                                                                                        |
| -------- | ------ | -------------------------------------------------------------------------------------------- |
| `id`     | string | 1-64 chars: letters, digits, `-` and `_`; starts with a letter or digit; unique in a project |
| `action` | string | One of the nine actions below                                                                |
| `motion` | object | Optional per-step override                                                                   |
| `scene`  | string | Optional scene name, 1-60 chars                                                              |

### Actions

| Action     | Extra fields                                             | Meaning                                             |
| ---------- | -------------------------------------------------------- | --------------------------------------------------- |
| `navigate` | `url` (http/https)                                       | Go to a page                                        |
| `click`    | `target`                                                 | Click an element                                    |
| `hover`    | `target`                                                 | Move the pointer over an element                    |
| `scroll`   | `target`, `offsetY?` (integer -10000 to 10000)           | Scroll an element into view, or by an offset        |
| `type`     | `target`, `text` (max 500)                               | Type text into a field                              |
| `select`   | `target`, `value` (1-200)                                | Choose an option in a select                        |
| `wait`     | `durationMs` (integer 0-30000)                           | Pause for a fixed time                              |
| `focus`    | `target`                                                 | Focus an element                                    |
| `assert`   | `target`, `state?` (`visible`/`hidden`), `text?` (1-500) | Assert an element's state or text before continuing |

The action set is closed on purpose: a project cannot express arbitrary JavaScript, shell
commands, file uploads or OS automation.

## Targets

A target says how to find an element. Prefer accessible semantics or a stable test id over CSS.

| Strategy  | Fields         | Resolution                         |
| --------- | -------------- | ---------------------------------- |
| `role`    | `role`, `name` | ARIA role and accessible name      |
| `label`   | `name`         | Form label                         |
| `heading` | `name`         | Heading text                       |
| `testId`  | `value`        | `data-testid` (Playwright test id) |
| `text`    | `text`         | Visible text                       |
| `css`     | `selector`     | CSS selector                       |

`role` must be a concrete ARIA role that a browser locator can match (for example `button`,
`link`, `textbox`); abstract roles such as `widget` are rejected at parse time.

## Motion

```json
{
  "id": "step-004",
  "action": "click",
  "target": { "strategy": "role", "role": "button", "name": "Add to cart" },
  "motion": {
    "zoom": 1.25,
    "durationMs": 800,
    "keyframes": [
      { "atMs": 0, "zoom": 1.0, "easing": "cubic" },
      { "atMs": 400, "zoom": 1.35, "cursorX": 640, "cursorY": 360 },
      { "atMs": 800, "zoom": 1.1, "easing": "minimum-jerk" }
    ]
  }
}
```

| Field        | Type   | Rules             | Effect                                          |
| ------------ | ------ | ----------------- | ----------------------------------------------- |
| `zoom`       | number | 1 to 1.5          | Caps camera framing for the step (1 = overview) |
| `durationMs` | number | integer 0 to 5000 | Overrides the hold on the step's result         |
| `keyframes`  | array  | at most 20        | Per-step motion refinement (see below)          |

The camera never crops the target to honour `zoom`; the value is a cap, not a crop instruction.

### Keyframes

Each keyframe sets the camera zoom, the cursor position (both `cursorX` and `cursorY`, in
application viewport CSS pixels), or both, at `atMs` milliseconds after the step's interaction:

| Field     | Type   | Rules                              |
| --------- | ------ | ---------------------------------- |
| `atMs`    | number | integer 0 to 30000, non-decreasing |
| `zoom`    | number | 1 to 1.5                           |
| `cursorX` | number | 0 to 7680, together with `cursorY` |
| `cursorY` | number | 0 to 4320, together with `cursorX` |
| `easing`  | string | `linear`, `cubic`, `minimum-jerk`  |

A keyframe must set at least one property. Times are clamped to the step's span (`durationMs`, or
the pace's default hold), so a keyframe beyond a declared `durationMs` is a validation error. The
default easing is minimum-jerk, which is today's feel: a step without keyframes behaves exactly as
before. Keyframes only affect pointer interactions (`click`, `hover`, `type`, `select`, `focus`).
The field is additive and optional, so no schema-version change is needed (ADR 0004).

## Scenes

`scene` is an optional label on any step. It groups ordinary steps into sections such as
"Introduction" or "Checkout"; it is not a new action language, and projects without scenes remain
valid. Studio displays scenes as grouped sections and can rename a scene across its steps, clear
it, or auto-segment by navigation. The CLI and the engine treat scenes as presentation structure
only: they do not change execution order.

## Validation rules

`journey validate` and `journey doctor <project>` apply the schema plus semantic checks:

- the first step must navigate to the target application;
- navigation stays on the project's approved origins;
- step ids are unique;
- role targets use known ARIA roles;
- consequential or purchase-style targets are flagged;
- sensitive fields, declared durations and redundant actions are reported.

Warnings do not fail validation; errors do.

## Compatibility

New optional fields are added within `schemaVersion` 1. A project written for v0.1.0 stays valid;
an older reader strips fields it does not know (and would drop them if it re-saved the file), so a
project using a newer field may need a newer Journey. A breaking change requires a schema version
bump and a migration note. See [Compatibility and migration](../product/compatibility.md).
