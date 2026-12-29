# Project format

A Journey project is one JSON file (`*.journey.json`) validated by `@journey/protocol`. The format
is versioned independently from the product version. Two project schemas exist:

| Schema             | `kind`      | Purpose                                | Written by                                                 | Read by                                                                    |
| ------------------ | ----------- | -------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `schemaVersion: 1` | not present | Browser demonstrations                 | `init`, `plan`, `generate`, Studio browser planning        | All current Journey tools                                                  |
| `schemaVersion: 2` | `"desktop"` | Recorded desktop sessions for playback | `journey session project`, Studio projection on first open | Studio open/edit/save/import and `journey export <run>` for projected runs |

Schema version 2 belongs to desktop projects only ([ADR 0009](../decisions/0009-desktop-project-schema.md)).
Proposed browser changes must use the next free schema version. The experimental multi-clip
composition document read by `journey compose` is a separate format, not a Journey project.

## Format detection

Two project schemas and the separate composition document share the `schemaVersion` field. A
reader must classify the document before it decides whether its version is old, current or
unsupported. `@journey/protocol` exports `inspectProjectDocument(input)` for this decision, plus
the convenience wrappers `classifyProjectDocument` and `isJourneyProjectDocument`. Inspection is
pure, browser-safe and never throws.

| Document             | Discriminator                                             | `kind`        | `format`                 | Journey project? |
| -------------------- | --------------------------------------------------------- | ------------- | ------------------------ | ---------------- |
| Browser project v1   | `schemaVersion: 1`, no `kind`                             | `browser`     | `journey-project-v1`     | yes              |
| Desktop project v2   | `schemaVersion: 2`, `kind: "desktop"`                     | `desktop`     | `journey-project-v2`     | yes              |
| Composition document | `schemaVersion: 2`, `clips` array, no `kind`              | `composition` | `journey-composition-v2` | no               |
| Anything else        | missing, non-integer or unknown version; markers conflict | `unknown`     | `unknown`                | no               |

The order matters: `schemaVersion: 2` alone is not a project. Without `kind: "desktop"` it is
either a composition document (`clips`) or an invalid document. Conflicting markers, such as
`kind: "desktop"` together with `clips`, or `clips` together with project fields (`steps`,
`target` or `presentation`), are rejected during inspection, before schema parsing. A
`schemaVersion: 1` document with `clips` is not a composition either.

Inspection is structural, not validation: a browser-shaped document with no steps is still
classified as browser v1, and the parser then reports the actual schema errors. Unknown and
future versions produce a reason naming the supported formats instead of a generic schema
failure. The composition document is experimental and outside the project compatibility
promise: `journey compose` reads it, while `parseProject`, `anyProjectSchema` and the project
migrator reject it.

## Migration contract

`migrateProjectDocument(input, { dryRun? })` in `@journey/protocol` is pure and deterministic:

- it classifies the document first, then validates the current format;
- browser v1 and desktop v2 are both current formats, so each is a validated no-op with
  `changed: false` and an empty `steps` list; desktop v2 is a separate kind, not a migration of
  browser v1;
- it never mutates the input, repeated calls return equal output, and migrating a saved result
  again produces the same document;
- unknown or future versions throw `UnsupportedProjectVersionError` (code
  `unsupported-version`) with `schemaVersion` and `documentKind`; composition documents throw
  `ProjectMigrationError` with code `not-a-project`; malformed documents throw
  `ProjectMigrationError` with code `invalid-document` and the source issues as `cause`.

On any failure the original document is unchanged and no partial result exists. A file-level
caller, such as a future CLI migration command, follows this contract:

1. Read the source JSON and call `migrateProjectDocument(input, { dryRun: true })`. Show the
   report and change nothing.
2. Without a dry run, call it again. When `changed` is false, do not write the file.
3. Before replacing, copy the source to a sibling backup (`<file>.bak`). Write the serialized
   `document` to a temporary file in the same directory, then rename it over the source.
4. On any error, remove the temporary file. The source and its backup stay untouched.
5. Show unsupported-version and invalid-document errors verbatim; never overwrite the source
   with a guessed conversion.

See [the compatibility promise](../product/compatibility-promise.md) for what each surface
promises before and at v1.0.

## Reader support

| Reader or operation                                       | Browser v1                      | Desktop v2                                                    | Notes                                                                                                       |
| --------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `journey init`, `plan`, `generate`                        | Writes                          | No                                                            | Always write browser projects                                                                               |
| `journey validate`, `preview`, `record`                   | Reads                           | Rejected                                                      | Project commands parse schema version 1 with `parseProject`; a v2 file fails validation with a schema error |
| `journey present`, `doctor [project]`                     | Reads                           | Rejected                                                      | Same v1 `parseProject` boundary                                                                             |
| `journey session project`                                 | No                              | Writes                                                        | Projects an `agent.session` journal and its opt-in recording into a v2 project and run                      |
| `journey export <run>`                                    | Re-exports runs                 | Re-exports runs                                               | Re-composes stored frames and timeline; it reads the stored project's presentation for either schema        |
| Studio projects, open, save, import                       | Reads and writes                | Reads and writes                                              | Uses `anyProjectSchema`; desktop projects get the dedicated desktop editor                                  |
| Studio new preview/record job                             | Reads                           | Rejected                                                      | New browser run jobs accept a browser v1 project; Studio never re-executes desktop actions                  |
| Studio Agent sessions (`Open in Studio`)                  | No                              | Projects/opens                                                | Opens a projected run, or projects a raw recording on first open; requires the captured frames              |
| MCP `journey_inspect_project`, `journey_validate_project` | Reads                           | Rejected                                                      | Both use `parseProject` (v1); `journey_export_run` re-composes an existing run directory                    |
| `@journey/protocol`                                       | `projectSchema`, `parseProject` | `desktopProjectSchema`, `anyProjectSchema`, `parseAnyProject` | Use `anyProjectSchema` only when both versions are acceptable; it is not a substitute for `validateProject` |

Studio playback and export of a desktop project use the stored captured frames and timeline only.
They never dispatch pointer, keyboard or window actions to the operating system. Re-executing a
recorded automation remains an `agent.task` engine operation under the policy engine.

## Browser projects (schemaVersion 1)

A browser project is one JSON file that drives planning, preview, recording, live presentation and
re-export. `schemaVersion` is `1`.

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

### Top level

| Field           | Type   | Rules                                                          |
| --------------- | ------ | -------------------------------------------------------------- |
| `schemaVersion` | number | Must be exactly `1`                                            |
| `name`          | string | 1-120 characters                                               |
| `target.url`    | string | `http` or `https` URL; localhost and private hosts are allowed |
| `presentation`  | object | See below                                                      |
| `steps`         | array  | 1-500 steps                                                    |

`schemaVersion` is required, but there is no `scene` field at the project level: scenes are names
attached to steps (see [Scenes](#scenes)).

### Presentation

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

#### Presentation elements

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

### Steps

Every step has:

| Field    | Type   | Rules                                                                                        |
| -------- | ------ | -------------------------------------------------------------------------------------------- |
| `id`     | string | 1-64 chars: letters, digits, `-` and `_`; starts with a letter or digit; unique in a project |
| `action` | string | One of the nine actions below                                                                |
| `motion` | object | Optional per-step override                                                                   |
| `scene`  | string | Optional scene name, 1-60 chars                                                              |

#### Actions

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

### Targets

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

### Motion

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

#### Keyframes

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

### Scenes

`scene` is an optional label on any step. It groups ordinary steps into sections such as
"Introduction" or "Checkout"; it is not a new action language, and projects without scenes remain
valid. Studio displays scenes as grouped sections and can rename a scene across its steps, clear
it, or auto-segment by navigation. The CLI and the engine treat scenes as presentation structure
only: they do not change execution order.

### Validation rules

`journey validate` and `journey doctor <project>` apply the v1 schema plus semantic checks:

- the first step must navigate to the target application;
- navigation stays on the project's approved origins;
- step ids are unique;
- role targets use known ARIA roles;
- consequential or purchase-style targets are flagged;
- sensitive fields, declared durations and redundant actions are reported.

Warnings do not fail validation; errors do.

## Desktop projects (schemaVersion 2)

A desktop project is a recorded desktop session projected onto captured frames. It is playback
data, not an executable script: Studio edits and exports it from stored frames and never re-runs
its actions. The schema is defined by `desktopProjectSchema` in
`packages/protocol/src/desktop-project.ts` and decided in
[ADR 0009](../decisions/0009-desktop-project-schema.md).

```json
{
  "schemaVersion": 2,
  "kind": "desktop",
  "name": "Fill the note",
  "target": {
    "platform": "windows",
    "app": "notepad.exe",
    "viewport": { "width": 1280, "height": 720 }
  },
  "presentation": {
    "width": 1280,
    "height": 720,
    "fps": 30,
    "theme": "dark",
    "motion": "smooth"
  },
  "steps": [
    {
      "id": "a1",
      "action": "desktop",
      "desktop": {
        "kind": "window",
        "id": "a1",
        "operation": "launch",
        "app": "notepad.exe"
      },
      "atMs": 0,
      "holdMs": 800,
      "scene": "Notepad",
      "app": "notepad.exe",
      "description": "launch notepad.exe"
    }
  ]
}
```

Projection from `journey agent --record` usually adds the optional `source` block. The example
above is the minimum shape; source metadata records the session identity, model label, recording
summary, geometry and redaction report.

### Top level

| Field             | Type   | Rules                                                                                   |
| ----------------- | ------ | --------------------------------------------------------------------------------------- |
| `schemaVersion`   | number | Must be exactly `2`                                                                     |
| `kind`            | string | Must be `"desktop"`                                                                     |
| `name`            | string | 1-120 characters                                                                        |
| `target.platform` | string | `windows`, `macos` or `linux`                                                           |
| `target.app`      | string | Optional recorded application identity (no filesystem path)                             |
| `target.viewport` | object | `width` and `height`: positive integers of the captured frame                           |
| `presentation`    | object | Same presentation schema as v1: stage, fps, theme, motion, elements and brand           |
| `steps`           | array  | 1-500 recorded desktop steps                                                            |
| `source`          | object | Optional session, recording and redaction metadata; required for Studio's source report |

When present, `source` carries `sessionId`, `createdAt`, optional `instruction` (1-2000
characters), `model` (`provider`, `name`), optional `outcome` (`completed`, `stopped` or `failed`),
`recording` (`frames`, optional `framesBytes`, `durationMs`, optional `geometry`) and `redaction`
(`totalEntries`, `executedEntries`, `redactedEntries`, `redactedActionIds`). Step descriptions and
metadata never add typed text that the journal redactor removed.

### Steps

Each step has `id`, `action: "desktop"`, the recorded `desktop` action, and `atMs` on the trimmed
recording clock (0 to 3,600,000 ms). Optional fields are `holdMs` (0-30,000 ms), `scene` (1-60
characters), `focus`, `app` and `description` (1-200 characters).

- `desktop` is one action from the closed agent set: `pointer`, `keys`, `window` or `waitFor`.
- `focus` is a normalized rectangle in captured-frame coordinates: `x`, `y`, `width` and `height`,
  each from 0 to 1.
- `app` is the recorded application identity; `scene` is an optional logical group.

### Compatibility

Schema version 1 browser projects are unchanged. A v1 reader rejects version 2 explicitly; it never
silently converts or skips desktop steps. Schema version 2 readers continue to read every v1 browser
project. Opening a projected desktop project in Studio and saving it into its source run rebuilds
that run's timeline and frame timing from the edited steps, so export renders the saved edits from
stored frames without re-running desktop actions.

## Compatibility

For browser projects, new optional fields are added within `schemaVersion` 1. A project written for
v0.1.0 stays valid; an older v1 reader strips fields it does not know (and would drop them if it
re-saved the file), so a project using a newer field may need a newer Journey. A breaking browser
change requires a new schema version and a migration note; schema version 2 is reserved for desktop
projects. A v1 reader rejects a v2 desktop project explicitly. See
[Compatibility and migration](../product/compatibility.md) and the
[compatibility promise](../product/compatibility-promise.md) for the pre-1.0 contract of every
surface.
