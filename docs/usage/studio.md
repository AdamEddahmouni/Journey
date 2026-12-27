# Studio guide

Journey Studio (originally "Studio Lite") is Journey's local graphical interface: a React UI served by a loopback Fastify API.
It edits projects, starts preview and recording jobs, and plays back or re-exports runs.

## Launch

```sh
pnpm build
pnpm journey studio          # http://127.0.0.1:4317, opens the browser
pnpm journey studio --no-open --port 4318
```

For UI development with hot reload, run the API and the Vite dev server separately:

```sh
pnpm journey studio    # API on http://127.0.0.1:4317
pnpm studio            # Vite UI on http://localhost:5173, proxying /api
```

Studio is single-user and local. It has no accounts, teams or cloud storage. The server binds to
loopback and requires a per-process session token for mutating requests; reloading the page
refreshes the token.

Host and Origin checks are precise:

- The `Host` header must name a loopback host (`localhost`, `127.0.0.1` or `[::1]`) with the port
  Studio listens on; anything else, including `localhost.example`, is refused.
- A mutating request with an `Origin` header must come from an `http`/`https` loopback origin. Any
  port is accepted because the Vite dev server runs on a different one. An empty, `null`,
  malformed or non-loopback Origin is refused.
- A mutating request with **no** Origin is accepted if it carries the token: non-browser clients
  do not send one, and the token - not the Origin check - is the CSRF barrier. Read-only requests
  need neither token nor Origin.

## Workflow

1. **Source.** Enter the application URL and an optional objective, choose the planner
   (`Automatic` or `AI-assisted`, which is experimental), theme and pace, then plan. The
   AI-assisted mode discloses the configured endpoint before anything is sent; its validation and
   fallback are qualified. Real-model plan quality is qualified only for Qwen2.5 7B on one fixture
   app; see [AI qualification](../engineering/ai-qualification.md). Discovery
   limits (maximum pages, link depth, timeout in seconds) are under **Discovery limits** and default
   to 10 pages, depth 2 and 60 seconds. Planning runs as a background job like preview and record,
   so it can be cancelled.
2. **Edit.** Adjust the step list and presentation settings.
3. **Preview or record.** Both run as background jobs with live progress over server-sent events
   and a cancel button. Closing Studio aborts any running job before the process exits.
4. **Review.** Play the produced video in the runs panel, or export it again in another format.

## Draft previews and diagnostics

- **Draft preview** re-renders stored frames of an existing run at draft quality without opening a
  browser. It is written under that run's `previews/` directory with a unique name and is shown in
  a separate, clearly labelled Draft preview block. It never changes the canonical `video`,
  `durationMs` or `output` fields in `run.json`, and files or exports you already have stay
  untouched after preview success, failure or cancellation. The preview request can also apply
  the open project's presentation size so an aspect-ratio change can be previewed against the
  stored recording. Rapid requests get separate files and do not overwrite each other.
- **Preview scheduling** keeps at most one draft preview rendering and queues up to eight more.
  A newer preview request for the same run supersedes older queued or active previews for that
  run: obsolete queued requests are cancelled and the active one is aborted so its partial file
  is cleaned up before the newer request starts. Other runs wait in order and the oldest queued
  request is dropped if the queue is full. A request that waits while another preview is active
  reports "Queued draft preview". Final exports and recording jobs are not scheduled by this
  queue and are never superseded or delayed by preview activity. Prepared previews are reused
  when their cache key matches the source capture and presentation settings.
- **Diagnostics** appear below the video for the shown run or job: status, browser engine and
  requested engine, capability-probe result and timestamp when available, capture time, frame
  count, output format and dimensions, quality, cache-hit state, composition timings, worker
  count and frame reuse. Missing or malformed fields are omitted rather than failing playback.
- **Map application** also accepts the current project objective and forwards it to discovery, so
  the discovered map reports objective coverage and duplicate-content groups.

## Editing

- Edit a step in place: action fields, target, text or value, `scene`, and the per-step motion,
  assertion and scroll fields. Values are validated by the protocol before they are accepted.
- Motion keyframes: the step form has a bounded keyframe editor (time, zoom, cursor position,
  easing), and the timeline inspector edits the selected step's hold, zoom cap and keyframes.
  Every edit goes through the same project state, so undo/redo covers it.
- Duplicate, move up or down, or remove a step.
- Multi-selection: tick a step, shift-click another to extend a range, or select a whole scene
  from its header. The group toolbar moves, duplicates, removes, sets the scene and sets the hold
  of every selected step as one undo entry; `Alt+ArrowUp/Down` is the keyboard equivalent and a
  row can be dragged to reorder it (or its whole selection). Any edit that changes positions
  clears the selection instead of leaving it pointing at different steps.
- Presentation controls: a preset selector (1080p landscape, 720p landscape, square, portrait
  9:16, portrait 4:5), width, height, fps and motion. The output theme is a run option in the
  source panel; `presentation.theme` is not edited in Studio. Presets change the export stage;
  they do not by themselves produce visually qualified square, 4:5 or portrait footage from
  landscape captures. See [Marketing claims](../engineering/marketing-claims.md) (C2, C3, C10).
- Presentation elements and branding: add title/end cards, chapters, captions, lower thirds,
  callouts, highlights and numbered steps; edit their text, timing, layer, anchor, position and
  region; apply a template; and set the brand name, accent colour, typography and logo mark.
  Every field is validated by the protocol and covered by undo/redo.
- Undo and redo: buttons plus `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`). Shortcuts stay out of text
  fields, where the browser's native undo applies.
- Import and export project JSON (browser schema v1 or desktop schema v2). Import validates the
  file and reports the error instead of replacing the current project.

## Timeline

The timeline above the step list is a working editing surface, not a mockup:

- Every step is a proportional block (estimated from its action, text length or `durationMs`),
  coloured by scene, with its keyframes marked as diamonds.
- Play, pause and scrub with the transport or the range input; the playhead highlights the step
  it is over.
- Click a block to select it; the inspector shows its start, hold, zoom cap and keyframes and
  edits them in place. Arrow keys move the selection, Home/End jump, Space plays or pauses, and
  `+` / `-` adjust the selected step's hold by 100 ms.
- Keyframe markers are draggable on the track and snap to a 50 ms grid inside their step; with a
  marker focused, Left/Right nudge it by 50 ms, Home/End move it to the step edges and
  Delete/Backspace remove it.
- The presentation-element lane shows each overlay's resolved window against the same clock.
- Edits are ordinary project edits: they mark the project dirty and are undoable.

## Application map

After a project is open, **Map application** runs the same bounded, read-only discovery as the
CLI against the project's URL (or the source URL) and shows:

- every discovered page with its path, title, depth, parent link, headings and views;
- each control's category - reachable, needs a prerequisite, blocked by safety, or not
  targetable - with the prerequisite it needs;
- which pages the current project already plans;
- the planning explanations the director produced, when the project came from a plan.

Ticking **Exclude** removes a control from the next plan (exclusions are sent only for the URL
they were chosen on, and are dropped when the project target changes). **+ step** appends a
validated, grounded step for that control to the project, where it appears in both the step list
and the timeline.

## Accessibility and layout

- Every control has an accessible name, form fields are labelled, and the tab order follows the
  document; focus is visible on every stop.
- The editor, timeline, map and presentation controls are fully operable from the keyboard
  (see [Keyboard shortcuts](#keyboard-shortcuts) and each control's accessible description).
- Text meets WCAG AA contrast in the automated audit of visible text over solid backgrounds on
  the dark stage (text over media is outside that audit), and the timeline's scene colours are
  bounded so their labels stay readable on every hue.
- The layout reflows without horizontal scrolling at 320 px, 390 px, tablet and desktop widths,
  and at 200% text scaling.
- Motion respects `prefers-reduced-motion` where the UI animates (for example, scrolling the step
  editor into view).

### Keyboard shortcuts

| Where focus is                      | Keys                                                 | Action                                                      |
| ----------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| Editor outside input fields         | `Ctrl+Z` / `Cmd+Z`                                   | Undo.                                                       |
| Editor outside input fields         | `Ctrl+Shift+Z` / `Cmd+Shift+Z` or `Ctrl+Y` / `Cmd+Y` | Redo.                                                       |
| Step list row                       | `Alt+↑` / `Alt+↓`                                    | Move the row, or its selected group, up or down.            |
| Step list bulk scene or hold field  | `Enter`                                              | Apply the field to the selected steps.                      |
| Step list inline scene title        | `Enter` / `Escape`                                   | Save or cancel the title edit.                              |
| Timeline track                      | `←` / `→`                                            | Select the previous or next step.                           |
| Timeline track                      | `Home` / `End`                                       | Select the first or last step and seek to the start or end. |
| Timeline track                      | `Space`                                              | Play or pause.                                              |
| Timeline track with a selected step | `+` or `=` / `-`                                     | Increase or decrease that step's hold by 100 ms.            |
| Keyframe marker                     | `←` / `→`                                            | Move the keyframe 50 ms earlier or later.                   |
| Keyframe marker                     | `Home` / `End`                                       | Move the keyframe to the start or end of its step's motion. |
| Keyframe marker                     | `Delete` / `Backspace`                               | Remove the keyframe.                                        |
| Presentation number field           | `Enter` / `Escape`                                   | Apply the entered value or restore the current value.       |

## Scenes

Scenes are optional names on steps. Studio shows them as grouped sections with a count, lets you
rename a scene across every step that uses it, clear it, or auto-segment the project by navigation
(each block between navigations becomes one scene named after the page path; the first block is called Introduction).

## Projects and runs

- Saved projects live in `artifacts/projects/<id>.journey.json`. Save, reopen and delete them
  from the projects panel; deletion asks for confirmation.
- Runs live in `artifacts/runs/` and appear in the runs panel with their duration (or status when no video exists). The
  video player streams the produced file.
- Re-export a run as MP4, WebM or GIF from the runs panel.
- For a desktop run opened with Open in Studio, saving the editor writes the edited project back into that run and
  rebuilds the run's `timeline.json` and `frames.json` timing from the edited steps, so Export re-renders the saved
  edits from the stored frames. The saved project remembers the run link (`runId`). Saving never re-runs desktop actions.

## Agent sessions and desktop projects

Studio lists recorded desktop sessions under **Agent sessions**:

- Record a session with `pnpm journey agent "<instruction>" --record <dir>`, then press **Refresh**.
  Each entry shows the instruction, platform, outcome, recorded frame count and whether it is a
  raw recording or a projected desktop project; redacted journal entries are shown when present.
- **Open in Studio** opens an existing projected run directly. For a raw recording, Studio projects
  it on first open with the same projection as `journey session project`: copied frames, a trimmed
  timeline and a schema version 2 desktop project (`kind: "desktop"`). It never re-records or
  re-runs desktop actions.
- Desktop projects use the dedicated editor for the project name, steps, scenes, holds,
  presentation elements and the redaction report, and show recorded focus regions. Playback and
  export use the stored captured frames and timeline only.
- When the project is linked to its source run, saving writes the edited project into that run and
  rebuilds `timeline.json` and the frame timing in `frames.json`. Re-exporting the run then renders
  the saved edits from the stored frames. Saving never dispatches pointer, keyboard or window
  actions.

See [Project format](project-format.md#desktop-projects-schemaversion-2) for the v2 document and
[Desktop agent](agent.md) for recording, policy and privacy limits.

## Batch exports

The **Batch exports** panel reuses the core batch scheduler to export several existing runs in one
request. Select recordings, one or more output formats (MP4, WebM, GIF), an aspect ratio (source
stage, 16:9, 9:16 or 1:1), quality, MP4 encoder and composition workers, and a bounded concurrency
(1-4) with an optional memory budget in MiB. GIF output is limited to 1280x720; the panel rejects
portrait GIF before sending the request.

Each batch shows aggregate progress, requested and effective concurrency with the scheduler's
reason, per-job and per-output state, reused outputs after a resume, elapsed time, failure kind and
message. Running batches can be cancelled; stopped, failed or interrupted batches can be resumed
through the same manifest, so matching completed outputs are reused. Completed outputs can be
played or downloaded from the panel.

Batch outputs live under `artifacts/runs/.batch-exports/<batch-id>/` with the core `manifest.json`,
the validated batch spec and Studio metadata. The hidden folder is not listed as a run. Studio
accepts only run ids, never paths: every job must name an existing run inside the Studio runs
folder, output specs are parsed by the core batch schema, and completed artifacts are served only
after checking job/output membership in the manifest and real-path containment inside that batch's
folder. Each batch uses its own output folder and core lock, so concurrent batches do not share
manifests or output files. Original recordings are never modified by batch exports.

MCP evaluation: the existing `journey batch` CLI and the Studio panel already cover batch export
for local users. This lane does not add an MCP batch tool: mutating exports from an agent session
would widen the opt-in MCP surface beyond its current bounded read/plan/single-export operations
without a demonstrated workflow that the CLI cannot serve. A future MCP tool should accept run ids
and validated output specs against the same authorized runs directory, not arbitrary paths.

## API surface

The Studio HTTP API is an internal interface for the bundled UI, not a stable public API. Its routes
at this revision are: `GET /api/health`; `GET /api/session`; `POST /api/plan`, `POST /api/discover`,
`GET /api/runs`, `POST /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/video`,
`GET /api/runs/:id/previews/:file`, `POST /api/runs/:id/export`; `GET /api/jobs`,
`GET /api/jobs/:id`, `POST /api/jobs/:id/cancel`, `GET /api/jobs/:id/events`; `GET /api/batches`,
`POST /api/batches`, `GET /api/batches/:id`, `POST /api/batches/:id/cancel`,
`POST /api/batches/:id/resume`, `GET /api/batches/:id/outputs/:jobId/:outputName`;
`GET /api/sessions`,
`POST /api/sessions/:id/open`; and `GET /api/projects`, `POST /api/projects`,
`GET /api/projects/:id`, `PUT /api/projects/:id`, `DELETE /api/projects/:id`. New browser run jobs
created through `POST /api/runs` accept browser schema v1; project storage and open/import accept
both schema versions. Export requests accept `quality`, `stage` and `preview`; a draft quality or
preview request produces a preview artifact under `previews/` and leaves the run manifest
unchanged, while a final export updates the canonical run metadata. Draft preview requests pass
through the bounded single-active preview queue described above; a request superseded by a newer
preview for the same run is cancelled before or during rendering. The server reads manifests
through schema validation and serves only preview files matching the generated preview filename
pattern.
