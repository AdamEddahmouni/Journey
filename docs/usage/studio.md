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
   fallback are qualified, but successful real-model planning is not yet qualified. Discovery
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
- Presentation controls: a preset selector (1080p landscape, 720p landscape, square, portrait
  9:16, portrait 4:5), width, height, fps and motion. The output theme is a run option in the
  source panel; `presentation.theme` is not edited in Studio.
- Undo and redo: buttons plus `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`). Shortcuts stay out of text
  fields, where the browser's native undo applies.
- Import and export project JSON. Import validates the file and reports the error instead of
  replacing the current project.

## Timeline

The timeline above the step list is a working editing surface, not a mockup:

- Every step is a proportional block (estimated from its action, text length or `durationMs`),
  coloured by scene, with its keyframes marked as diamonds.
- Play, pause and scrub with the transport or the range input; the playhead highlights the step
  it is over.
- Click a block to select it; the inspector shows its start, hold, zoom cap and keyframes and
  edits them in place. Arrow keys move the selection, Home/End jump, Space plays or pauses, and
  `+` / `-` adjust the selected step's hold by 100 ms.
- Edits are ordinary project edits: they mark the project dirty and are undoable.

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

## API surface

The Studio API is documented by its routes: `/api/health`, `/api/session`, `/api/plan`,
`/api/discover`, `/api/runs`, `/api/runs/:id`, `/api/runs/:id/video`, `/api/runs/:id/export`,
`/api/jobs`, `/api/jobs/:id`, `/api/jobs/:id/cancel`, `/api/jobs/:id/events`, and `/api/projects`.
It is an internal interface for the bundled UI, not a stable public API.
