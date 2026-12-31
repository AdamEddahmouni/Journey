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

## Start screen

When no project is open, the start screen replaces the editor and shows four entry points and
any local capability warnings:

- **Record from URL** enters an application URL, plans a short automatic tour, then records it
  with the current theme and pace. The action is disabled with a warning when Chromium,
  FFmpeg or ffprobe is missing; editing and opening projects still work.
- **Try Signal** loads the Signal sample packaged with Studio (`assets/signal`) and points its
  steps at the loopback `/signal/` page served by Studio. It needs no external network.
- **Open a project** imports a project JSON file and lists saved projects. Agent sessions remain
  available below the editor.
- **Resume run** reconnects to a plan, preview, recording or export job that is still running on
  the Studio server, or resumes the export of a capture-only run or a run whose export stopped.

Environment warnings come from `GET /api/health` and name the missing Chromium or FFmpeg tools
with the `journey doctor` hint. Warnings are informative and do not block editing.

## Appearance

The header carries a System, Light and Dark appearance control. System follows the operating
system colour scheme live; Light and Dark apply immediately and persist across reloads. The
choice is stored in `localStorage` and applied before the first paint, so a saved theme does not
flash the other scheme at startup. Studio text and controls meet WCAG AA contrast in both
themes, and the layout reflows without horizontal overflow at 200% text size. Appearance is a
Studio-only preference: video exports keep the theme chosen for the run, independent of the
Studio theme.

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
  9:16, portrait 4:5), width, height, fps and motion. Portrait and square presets set a matching
  native browser capture viewport; 720p landscape and custom sizes keep the 1920x1080 capture
  scaled into the stage. The output theme is a run option in the
  source panel; `presentation.theme` is not edited in Studio. **Transition** selects `cut`,
  `fade`, `dip` or `wipe` at recorded scene-label boundaries, with a duration of 100-2000 ms
  (default 500); timelines recorded without scene labels render as a cut. **Camera framing**
  selects adaptive, subject focus or wide context, and **Cursor pacing** selects natural, snappy
  or deliberate. `motion: none` keeps reduced motion authoritative over pacing.
- Named export presets: **Named export preset** bundles a stage shape and export container.
  Landscape 1080p MP4, Landscape 1080p WebM, Vertical 9:16 1080p MP4, Square 1:1 1080p MP4,
  Draft 720p MP4 and GIF 960x540 update the project stage and the Studio export format as one
  undo entry. Browser projects set a native capture viewport for the 1080p presets; Draft 720p and
  GIF clear it so the 1920x1080 capture is scaled into the stage.
- Presentation elements and branding: add title/end cards, chapters, lower thirds, callouts,
  highlights and numbered steps; edit their text, timing, layer, anchor, position and region;
  apply a template; and set the brand name, accent colour, typography and logo mark. **Apply
  template** is disabled when the template's elements do not fit in the remaining slots of the
  40-element limit.
  The logo mark accepts text, an embedded image (PNG, JPEG or WebP up to 512 KiB, 2048 px per
  side and 2,000,000 pixels), or both; upload a logo image to preview it and use **Remove logo
  image** to clear it. Remote URLs and SVG are rejected, and the image stays in the project file.
  A local brand profile saves those values, including the logo image, in this browser for reuse:
  give a rights holder, confirm the right to use the brand mark and press **Save brand profile**.
  Saving checks the accent contrast against the dark and light stages at 3:1 and warns when
  either is below it; warnings do not block saving. **Apply saved brand** copies the profile into
  the open project and **Remove saved brand** clears it. Stored entries are validated before use,
  including the embedded image.
  Every field is validated by the protocol and covered by undo/redo.
- Captions: the **Caption list** adds, edits, duplicates and removes captions in start-time order.
  Edit caption text, start, hold, anchor, layer and X/Y position. End-anchored captions follow the
  end of the composition; editing Start anchors the caption at the new start time. Empty X/Y
  fields use the automatic position. Captions share the 40-element limit with the other overlays
  and are not repeated in the generic element rows.
- Demonstration video safe areas: the video panel draws dashed 90% action-safe and 80% title-safe
  guides over the result, with a legend, for MP4, WebM and GIF previews.
- Undo and redo: buttons plus `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`). Shortcuts stay out of text
  fields, where the browser's native undo applies.
- Import and export project JSON (browser schema v1 or desktop schema v2). Import validates the
  file and reports the error instead of replacing the current project.

Presentation templates add ordinary elements that you can edit or remove afterwards: **Walkthrough**
(title, chapter, end), **Brand intro** (title, lower third, end), **Release note** (title, what's
new and fixes chapters, end), **Feature tour** (title, two numbered steps, end) and **Onboarding**
(welcome title, caption, tip, end). Templates scale their timing to the composition and keep
every block clear of the title and the end card. For example, Onboarding on a 9 s composition
adds a title from 0 to 2 s, a caption from 2 to 4 s, a tip from 4 to 6 s and an end card from 6
to 9 s. Applying a template twice gives the new elements fresh ids instead of reusing existing
ones.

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
- The **Scenes and chapters** lane groups contiguous steps by scene; steps without a scene form
  an **Unassigned** group, and chapter elements appear as markers. Select a segment to select its
  first step. When a segment is selected, its controls move the whole scene group earlier or
  later, or shorten and extend the scene's trailing hold by 250 ms within the 0-5000 ms hold
  range. Trimming changes only the last step of that scene and clamps its keyframes.
- The presentation-element lane shows each overlay's resolved window against the same clock.
- Playback preview: when the open project is linked to a recorded run, the preview above the
  transport renders each frame with the export compositor at the playhead. Scene transitions,
  captions and other presentation elements, camera framing and cursor pacing from the current
  edits are visible before a re-export. The preview updates as you scrub, edit or play, and the
  row under it lists the applied transition, caption, camera and cursor state. The scene
  thumbnails still show raw recorded frames for seeking. If a composed frame cannot be rendered,
  the preview falls back to the recorded frame and shows the reason.
- One composition clock: the preview maps the planning playhead onto the same composition length
  the export compositor uses (the recorded timeline plus the final hold), and the composed time
  readout shows the exact run-clock time and length of the displayed frame. Scenes are matched by
  recorded scene span when the run carries scene labels, and by overall time otherwise, so scene
  boundaries and transitions line up with the export.
- Smooth composed playback and frame cache: while playing, the preview pre-renders a short window
  ahead of the playhead in batched requests (one shared server renderer per batch). Rendered
  frames stay in memory for the run and are cleared only when a run or presentation setting
  changes, so scrubbing back to a visited time is instant. Paused seeks fetch the exact time.
- Compare and guides: **Compare with recorded** splits the preview between the raw recorded frame
  and the composed frame, so an edit can be judged against the original. **Safe-area guides** draws
  the 90% action-safe and 80% title-safe rectangles over the preview.
- Caption checks: for each caption visible at the playhead, the preview measures the text with the
  same layout and font as the export and reports whether it fits without an ellipsis and whether
  the drawn box stays inside the 80% title-safe area. Warnings name the caption and what to fix.
- Export status and one-click re-export: the preview compares the current project, theme, pace
  and export format with the run's last full export using the same resolution as the export. It
  shows **Matches the last export.** or names the changed areas (for example **Transition** or
  **Captions and overlays**) with a **Re-export with current edits** button. Runs from older
  versions without a recorded export say so instead of guessing.
- Short clip export: **Export scene clip** encodes the current scene, and **Export transition
  clip** appears while a scene transition is active at the playhead. A clip is a short MP4, WebM
  or GIF of that run-clock span with the same overlays, pacing and transition as a full export.
  Spans outside 0.1 s to 60 s are not offered. The clip plays in the video panel, is served from
  the run directory, and never replaces the run's main video or its export record.
- Clip cleanup: **Clean up clips (N)** shows how many exported clip files are in the linked run
  directory and, after confirmation with their total size, removes them. It removes only
  `clip-*.mp4`, `clip-*.webm` and `clip-*.gif` regular files directly in the run folder. The main
  video, links, other exports, the project and the run manifest with its last-export record stay
  untouched. Cleanup waits while an export job is running, and a removed clip leaves the video
  panel.
- Clip retention: **Automatic clip retention** is off by default. It can keep either the newest
  clips (1 to 100) or clips exported in the last number of days (1 to 365) for each linked run.
  Edits stay a draft until **Apply retention rule** is pressed, and both numbers are remembered
  when switching modes. The rule is saved in this browser and uses the same safe removal path as
  **Clean up clips** when applied, when a run preview loads, and after a clip export. Only clips
  whose file name has a valid export timestamp (`clip-<timestamp>.<ext>`) are removed
  automatically; other clip-named files stay for manual cleanup. The main video, links, other
  files and the run manifest with its last-export record stay untouched. The video panel closes
  only when the clip it shows was removed.
- Edits are ordinary project edits: they mark the project dirty and are undoable.

## Application map

**Map application** runs the same bounded, read-only discovery as the CLI against the source URL.
It works before a project exists, so you can inspect an application and choose exclusions first,
and it stays available after a plan opens the project. It shows:

- every discovered page with its path, title, depth, parent link, headings and views;
- each control's category - reachable, needs a prerequisite, blocked by safety, or not
  targetable - with the prerequisite it needs;
- which pages the current project already plans;
- the planning explanations the director produced, when the project came from a plan.

Ticking **Exclude** removes a control from the next plan for that URL; the exclusions are sent
with the next **Discover & plan** request for the same URL. **+ step** appends a validated,
grounded step for that control when a project is open, where it appears in both the step list and
the timeline; before planning there is no project to append to.

Studio saves the mapped pages and exclusions in browser local storage for each application URL
(up to the eight most recent URLs). They are restored after a reload, when you switch projects or
reopen Studio. Saved data is validated before use, malformed entries are ignored, and clearance
of browser data removes them.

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

| Where focus is                       | Keys                                                 | Action                                                      |
| ------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------- |
| Editor outside input fields          | `Ctrl+Z` / `Cmd+Z`                                   | Undo.                                                       |
| Editor outside input fields          | `Ctrl+Shift+Z` / `Cmd+Shift+Z` or `Ctrl+Y` / `Cmd+Y` | Redo.                                                       |
| Step list row                        | `Alt+↑` / `Alt+↓`                                    | Move the row, or its selected group, up or down.            |
| Step list bulk scene or hold field   | `Enter`                                              | Apply the field to the selected steps.                      |
| Step list inline scene title         | `Enter` / `Escape`                                   | Save or cancel the title edit.                              |
| Timeline track                       | `←` / `→`                                            | Select the previous or next step.                           |
| Timeline track                       | `Home` / `End`                                       | Select the first or last step and seek to the start or end. |
| Timeline track                       | `Space`                                              | Play or pause.                                              |
| Timeline track with a selected step  | `+` or `=` / `-`                                     | Increase or decrease that step's hold by 100 ms.            |
| Keyframe marker                      | `←` / `→`                                            | Move the keyframe 50 ms earlier or later.                   |
| Keyframe marker                      | `Home` / `End`                                       | Move the keyframe to the start or end of its step's motion. |
| Keyframe marker                      | `Delete` / `Backspace`                               | Remove the keyframe.                                        |
| Presentation or caption number field | `Enter` / `Escape`                                   | Apply the entered value or restore the current value.       |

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
- A failed run shows a structured failure: the code, the failed step, the reason and, for an
  ambiguous target, the matching controls. Run manifests, Studio job errors, batch reports and
  CLI/CI error output redact diagnostics before storage or display: URL credentials, tokens,
  sensitive query values, email addresses, long numeric identifiers, local file paths and HTML
  markup are removed. Page text is never copied into an assertion failure; only the target and
  the expected text are kept.
- The runs panel offers only the actions the failure record supports:
  - **Re-export video** rebuilds the video from stored frames after an export failure. It never
    re-runs actions.
  - **Open project** loads the stored project without running it; **Edit step** opens it and
    selects the failed step; **Re-plan from the URL** starts a new plan.
  - **Retry from step 1** is a genuinely safe retry. The server offers it only when no earlier
    interaction completed and the failed action could not have reached the page. It starts a new
    recording in a new run directory; the failed run stays saved.
  - **Start fresh replay from step 1** is a complete replay that repeats earlier interactions.
    Studio asks for an explicit confirmation first, because earlier steps may have changed the
    application state. The API equivalent is `POST /api/runs/:id/retry` with
    `{ "confirmFreshReplay": true }`; without it the server returns `409` with
    `requiresConfirmation: true` and starts no job.
  - A confirmed fresh replay preserves the safe recording options stored in the failed run's
    manifest snapshot: theme, pace, browser viewport, device scale factor, visible-browser
    preference, the no-side-effects guard and capture-only output preference. The stored project
    keeps its presentation dimensions and FPS. Every replay creates a fresh run directory under the
    authorized runs root with the engine's fixed `demo.mp4` output name; no output path or file name
    is read from a manifest or supplied by a retry request.
  - Sensitive permissions are never inherited. If the failed run allowed consequential actions,
    Studio warns about it and the replay starts with that permission off. An unchecked renewed-
    permission checkbox is shown beside **Retry from step 1** as well as inside the confirmed fresh-
    replay panel. Renewing it requires an explicit grant and confirmation in the request:
    `"allowConsequentialActions": true` together
    with `"confirmRenewedPermissions": true`. Without the confirmation the server returns `409` with
    `code: "PERMISSION_CONFIRMATION_REQUIRED"` and `requiresPermissionConfirmation: true`; a
    confirmation without a grant is rejected with `400`. Request allowlist entries and saved
    session-state paths are not stored in the snapshot (only boolean markers) and are not carried
    forward; re-record with them when the application still needs that access.
  - Manifests from older versions have no recording snapshot and replay with the engine defaults;
    a malformed snapshot is ignored rather than partially trusted.
  - No checkpoint continuation is supported. Retry and fresh replay always start from step 1.
- Plain retry is blocked, with the reason shown, when the target matched several controls (choose
  the intended control by editing the step), when the failed action may already have reached the
  page, when the safety policy, the no-side-effects guard or the time limit stopped the run, when
  earlier interactions completed or may have completed, or when an older failure record has no
  record of earlier interactions. The server enforces the same rules, so a plain retry request for
  a blocked or unconfirmed failure is refused.
- For a desktop run opened with Open in Studio, saving the editor writes the edited project back into that run and
  rebuilds the run's `timeline.json` and `frames.json` timing from the edited steps, so Export re-renders the saved
  edits from the stored frames. The saved project remembers the run link (`runId`). Saving never re-runs desktop actions.
  The save records its local `rebuildMs` in `run.json` under `timings` and keeps the other timing fields.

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
  actions. The save records its local `rebuildMs` in `run.json` under `timings`.

See [Project format](project-format.md#desktop-projects-schemaversion-2) for the v2 document and
[Desktop agent](agent.md) for recording, policy and privacy limits.

## Drift workspace

Select **Drift workspace** in the header to maintain an existing demonstration after the
application changes. It uses the same loopback server, session token, Host and Origin checks,
rate limits and path containment as the rest of Studio.

1. **Baselines.** Create a baseline from a completed run. The baseline stores settled frames,
   semantic step identities, environment metadata and reviewed masks. Inspect its digest, history,
   retained masks and applied repair copies.
2. **Compare.** Choose a fresh run as the candidate. The comparison reports semantic target
   changes, outcome differences, environment mismatches and per-step pixel differences. Select a
   changed step and inspect the frames side by side, as an overlay, or with a difference blend;
   changed-region bounding boxes come from the unmasked frame comparison.
3. **Reviewed masks.** Add a mask by hand or from a changed region. Masks follow the same 20% area
   cap as the CLI: invalid, duplicate, out-of-bounds or oversized masks are refused instead of
   ignored, and critical target regions must not be masked to conceal a failure. Added masks apply
   on the next comparison.
4. **Candidate repair.** Select a changed step and use **Discover candidates** to inspect the live
   application state for deterministic ranked replacement candidates. Review confidence,
   ambiguity, score, evidence, explanations and original versus proposed targets, then select a
   candidate explicitly. The top-scoring candidate is never selected or applied automatically;
   ambiguous, non-recommended or non-high-confidence choices need an additional explicit
   confirmation and an unconfirmed API request is refused. **Preview candidate repair** shows the exact project diff
   and provenance. **Apply candidate repair** requires a confirmation checkbox and the server
   always runs fresh live discovery and revalidates the chosen target against the current
   application immediately before writing (client snapshots are accepted only for discovery and
   preview); a missing, duplicated, hidden or mismatched target and a changed source project are
   refused as stale. Applied copies can be undone from **Undo a repaired copy** with confirmation; undo
   appends to history and refuses if the repaired copy changed afterwards. Repair history stays
   visible under the baseline.
5. **Manual repair.** Choose a replacement target (accessible role and name, label, heading, CSS
   selector, text or test id) or URL. **Preview repair** shows the exact project diff and observed
   failure; **Apply repair** requires the confirmation checkbox and writes a new repaired copy
   under the Studio drift directory. The source run project is never overwritten and stale
   proposals fail.
6. **Regenerate.** After applying a repair, or after selecting changed steps, confirm and start
   regeneration. Safe independent scenes recapture with Chromium and reuse unchanged source
   frames; uncertain dependencies fall back to a full replay. The job runs in the background with
   progress, cancellation and structured failure reporting, and records its reuse plan, timings
   and provenance. Review the video, compare the regenerated run and accept the new baseline when
   it is right.
7. **Accept and roll back.** Acceptance requires a reviewer name and explicit replacement
   confirmation. An environment mismatch must be re-run in the baseline environment or explicitly
   overridden and recorded in review history. Rollback restores the previous baseline with
   confirmation and appends its own review record.

Baselines, repaired copies and regeneration links live under `artifacts/drift` by default (set
`driftDir` in `createStudioServer` to override). Paths come only from validated ids inside the
configured roots; symlinks, junctions and traversal are refused. Regenerated runs are stored in the
Studio runs directory, so they appear in Recent runs and can be played or exported like any other
run.

## API surface

The Studio HTTP API is an internal interface for the bundled UI, not a stable public API. Its routes
at this revision are: `GET /api/health` (with `capabilities.recording` and `capabilities.export`
checks); `GET /api/session`; `GET /api/demo/signal`, `GET /signal` (redirects to `/signal/`),
`GET /signal/` and `GET /signal/index.html` for the packaged Signal sample; `POST /api/plan`, `POST /api/discover`, `GET /api/runs` (each run
marks `recoverable` when capture completed without a video or export stopped), `POST /api/runs`,
`GET /api/runs/:id`, `GET /api/runs/:id/video`, `GET /api/runs/:id/frames/:file`, `POST
/api/runs/:id/export`, `POST /api/runs/:id/export-clip`, `GET /api/runs/:id/clips`, `POST
/api/runs/:id/clips/cleanup`, `POST /api/runs/:id/clips/retention`, `GET /api/runs/:id/clips/:file`,
`POST /api/runs/:id/export-state`, `POST /api/runs/:id/preview-frame`, `POST
/api/runs/:id/preview-frames`,
`GET /api/runs/:id/project`, `POST /api/runs/:id/retry`; `GET /api/jobs`, `GET /api/jobs/:id`, `POST
/api/jobs/:id/cancel`, `GET /api/jobs/:id/events`; `GET /api/batches`, `POST /api/batches`, `GET
/api/batches/:id`, `POST /api/batches/:id/cancel`, `POST /api/batches/:id/resume`, `GET
/api/batches/:id/outputs/:jobId/:outputName`; `GET /api/sessions`, `POST /api/sessions/:id/open`;
`GET /api/projects`, `POST /api/projects`, `GET /api/projects/:id`, `PUT /api/projects/:id`,
`DELETE /api/projects/:id`; and the drift workspace routes `GET /api/drift/baselines`, `POST
/api/drift/baselines`, `GET /api/drift/baselines/:id`, `POST /api/drift/baselines/:id/compare`,
`GET /api/drift/baselines/:id/steps/:stepId/frame`, `POST
/api/drift/baselines/:id/repair/discover`, `POST
/api/drift/baselines/:id/repair/candidates/preview`, `POST
/api/drift/baselines/:id/repair/candidates/apply`, `POST
/api/drift/baselines/:id/repair/preview`, `GET /api/drift/baselines/:id/repairs`, `POST
/api/drift/baselines/:id/repairs`, `POST /api/drift/baselines/:id/repairs/:outputId/undo`, `POST
/api/drift/baselines/:id/accept`, `POST /api/drift/baselines/:id/rollback`, `POST
/api/drift/baselines/:id/regenerate`, `GET /api/drift/regenerations` and `GET
/api/drift/regenerations/:runId`. New browser run jobs created
through `POST /api/runs` accept browser schema v1; project storage and open/import accept both
schema versions. Drift mutations require explicit confirmation fields for replacement, rollback,
repair application and regeneration, and baseline/repair paths come only from validated ids
inside the configured drift and run roots. Regeneration runs as a background `regenerate` job.
The run video, run frame, clip list, clip cleanup, clip retention, clip file, project, retry, every
batch route and every drift route declare a tighter per-route rate limit (120 requests per minute by default) in
addition to the global Studio limit (600 per minute); preview-frame and export-state requests use
a separate 1,800 per minute budget, and batched preview-frames requests use 300 per minute, so
playback is not blocked by the global limit. The project route reads only a regular `demo.journey.json` inside
a real run folder; symlinks, junctions and traversal are refused.
