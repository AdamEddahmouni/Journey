import {
  estimateDesktopStepDurationMs,
  type DesktopProject,
  type DesktopProjectStep,
  type Presentation,
} from '@journey/protocol';
import { PresentationControls } from '@/components/PresentationControls';
import { PresentationElements } from '@/components/PresentationElements';

const fieldClass =
  'min-h-9 rounded-md border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-neutral-700 px-1.5 py-0.5 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100 disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const cardClass =
  'grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5';

const TIMELINE_TAIL_MS = 300;

/**
 * Studio editor for a version 2 desktop project (ADR 0009). It edits the
 * captured-frame timeline, scenes, holds, presentation elements and shows the
 * redaction report. Studio never re-executes desktop actions: playback and
 * export use the stored frames, and re-running remains an agent.task operation
 * under policy.
 */
export function DesktopProjectEditor({
  project,
  onChange,
  onSave,
  saving,
  savedId,
  sourceRunId,
}: {
  project: DesktopProject;
  onChange: (patch: Partial<DesktopProject>) => void;
  onSave: () => void;
  saving: boolean;
  savedId: string | null;
  sourceRunId?: string | null;
}) {
  const durations = project.steps.map((step) => Math.max(1, estimateDesktopStepDurationMs(step)));
  const totalMs = durations.reduce((sum, value) => sum + value, 0) + TIMELINE_TAIL_MS;

  const updateSteps = (steps: DesktopProjectStep[]) => onChange({ steps });
  const updateStep = (index: number, patch: Partial<DesktopProjectStep>) => {
    updateSteps(
      project.steps.map((step, position) => (position === index ? { ...step, ...patch } : step)),
    );
  };
  const moveStep = (index: number, delta: number) => {
    const destination = index + delta;
    if (destination < 0 || destination >= project.steps.length) return;
    const next = [...project.steps];
    const [item] = next.splice(index, 1);
    if (item) next.splice(destination, 0, item);
    updateSteps(next);
  };
  const updatePresentation = (patch: Partial<Presentation>) => {
    onChange({ presentation: { ...project.presentation, ...patch } });
  };

  const scenes = [...new Set(project.steps.flatMap((step) => (step.scene ? [step.scene] : [])))];
  const redaction = project.source?.redaction;
  const sceneColor = (scene: string | undefined) => {
    if (!scene) return '#525252';
    let hash = 0;
    for (const character of scene) hash = (hash * 31 + character.charCodeAt(0)) % 360;
    return `hsl(${hash} 55% 35%)`;
  };

  return (
    <section aria-labelledby="desktop-project-heading" className={cardClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="desktop-project-heading"
            className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
          >
            Desktop session project (schema v2)
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Playback uses the captured frames only. Studio does not re-execute desktop actions.
          </p>
        </div>
        <span className="rounded-full border border-neutral-700 px-2 py-0.5 text-xs text-neutral-400">
          {project.target.platform}
          {project.target.app ? ` · ${project.target.app}` : ''} · {project.steps.length} steps
        </span>
      </div>

      <input
        aria-label="Desktop project name"
        className={`${fieldClass} w-full`}
        value={project.name}
        onChange={(event) => onChange({ name: event.target.value })}
      />

      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryButton} disabled={saving} onClick={onSave}>
          {savedId ? 'Update saved project' : 'Save desktop project'}
        </button>
      </div>
      {sourceRunId && (
        <p className="text-xs text-neutral-400">
          Saving also updates the source run that Export re-exports.
        </p>
      )}

      {project.source && (
        <section
          aria-labelledby="desktop-source-heading"
          className="grid gap-2 rounded-md border border-neutral-800 bg-neutral-950/40 p-3 text-xs text-neutral-300"
        >
          <h3
            id="desktop-source-heading"
            className="font-medium uppercase tracking-wide text-neutral-400"
          >
            Session and redaction report
          </h3>
          <p>
            Session <span className="font-mono">{project.source.sessionId}</span> · model{' '}
            {project.source.model.name} · {project.source.recording.frames} frame(s) ·{' '}
            {(project.source.recording.durationMs / 1000).toFixed(1)}s
          </p>
          {redaction && (
            <p data-testid="redaction-report">
              Redaction: {redaction.redactedEntries} of {redaction.totalEntries} journal entr
              {redaction.totalEntries === 1 ? 'y' : 'ies'} redacted ({redaction.executedEntries}{' '}
              executed)
              {redaction.redactedActionIds.length > 0
                ? ` · ids: ${redaction.redactedActionIds.join(', ')}`
                : ''}
            </p>
          )}
          {project.source.instruction && <p>Instruction: {project.source.instruction}</p>}
        </section>
      )}

      <section aria-labelledby="desktop-timeline-heading" className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="desktop-timeline-heading"
            className="text-xs font-medium uppercase tracking-wide text-neutral-400"
          >
            Recording timeline ({scenes.length} scene{scenes.length === 1 ? '' : 's'})
          </h3>
          <span className="text-xs text-neutral-400">{(totalMs / 1000).toFixed(1)}s</span>
        </div>
        <div
          role="img"
          aria-label="Desktop recording timeline blocks"
          className="flex min-h-10 w-full overflow-hidden rounded-md border border-neutral-800 bg-neutral-950"
        >
          {project.steps.map((step, index) => (
            <div
              key={`${step.id}-${index}`}
              title={`${step.scene ?? 'Desktop'}: ${step.description ?? step.desktop.kind}`}
              style={{
                width: `${(durations[index]! / totalMs) * 100}%`,
                background: sceneColor(step.scene),
              }}
              className="flex min-w-0 items-center overflow-hidden border-r border-neutral-950 px-1.5 text-[10px] text-white last:border-r-0"
            >
              <span className="truncate">{step.description ?? step.desktop.kind}</span>
            </div>
          ))}
        </div>
      </section>

      <ol className="grid gap-2">
        {project.steps.map((step, index) => (
          <li
            key={`${step.id}-${index}`}
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-sm"
          >
            <span className="w-5 shrink-0 text-right text-xs text-neutral-400">{index + 1}</span>
            <span className="w-16 shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-center text-[11px] font-medium uppercase tracking-wide text-neutral-300">
              {step.desktop.kind}
            </span>
            <span className="min-w-0 flex-1 truncate text-neutral-300">
              {step.description ?? step.desktop.kind}
            </span>
            <label className="flex items-center gap-1 text-xs text-neutral-400">
              Scene
              <input
                aria-label={`Scene for desktop step ${index + 1}`}
                list="desktop-scenes"
                className={`${fieldClass} w-32 py-0.5 text-xs`}
                value={step.scene ?? ''}
                onChange={(event) => updateStep(index, { scene: event.target.value || undefined })}
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-neutral-400">
              Hold ms
              <input
                aria-label={`Hold ms for desktop step ${index + 1}`}
                type="number"
                min={0}
                max={30_000}
                className={`${fieldClass} w-20 py-0.5 text-xs`}
                value={step.holdMs ?? 800}
                onChange={(event) => {
                  const holdMs = Math.max(0, Math.min(30_000, Number(event.target.value) || 0));
                  updateStep(index, { holdMs });
                }}
              />
            </label>
            {step.focus && (
              <span className="shrink-0 text-[11px] text-neutral-400">
                focus {Math.round(step.focus.x * 100)}%,{Math.round(step.focus.y * 100)}%{' '}
                {Math.round(step.focus.width * 100)}%×{Math.round(step.focus.height * 100)}%
              </span>
            )}
            <span className="flex shrink-0 gap-1">
              <button
                type="button"
                aria-label={`Move desktop step ${index + 1} up`}
                className={smallButtonClass}
                disabled={index === 0}
                onClick={() => moveStep(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move desktop step ${index + 1} down`}
                className={smallButtonClass}
                disabled={index === project.steps.length - 1}
                onClick={() => moveStep(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={`Remove desktop step ${index + 1}`}
                className={smallButtonClass}
                disabled={project.steps.length <= 1}
                onClick={() =>
                  updateSteps(project.steps.filter((_, position) => position !== index))
                }
              >
                ✕
              </button>
            </span>
          </li>
        ))}
      </ol>
      <datalist id="desktop-scenes">
        {scenes.map((scene) => (
          <option key={scene} value={scene} />
        ))}
      </datalist>

      <PresentationControls presentation={project.presentation} onChange={updatePresentation} />
      <PresentationElements
        presentation={project.presentation}
        title={project.name}
        compositionMs={totalMs}
        onChange={updatePresentation}
      />
    </section>
  );
}
