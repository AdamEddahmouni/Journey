import type { HealthResponse } from '@shared/types';

const fieldClass =
  'min-h-9 w-full rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const primaryButton =
  'inline-flex min-h-9 w-full items-center justify-center rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto';

export interface SourceOptions {
  url: string;
  goal: string;
  mode: 'automatic' | 'ai';
  theme: 'dark' | 'light';
  pace: 'fast' | 'normal' | 'slow';
  /** Discovery budgets as typed strings; empty means the explorer default. */
  maxPages: string;
  maxDepth: string;
  timeoutSeconds: string;
}

/**
 * The application to demonstrate plus the demonstration options. Purely
 * presentational: all state lives in the editor above it.
 */
export function SourcePanel({
  options,
  onChange,
  aiInfo,
  busy,
  notes,
  onPlan,
}: {
  options: SourceOptions;
  onChange: (patch: Partial<SourceOptions>) => void;
  aiInfo: HealthResponse['ai'] | null;
  busy: boolean;
  notes: string[];
  onPlan: () => void;
}) {
  return (
    <section
      aria-labelledby="source-heading"
      className="grid min-w-0 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5"
    >
      <h2
        id="source-heading"
        className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
      >
        Source application
      </h2>
      <label className="grid gap-2 text-sm font-medium">
        URL
        <input
          type="url"
          className={fieldClass}
          placeholder="http://localhost:3000"
          value={options.url}
          onChange={(event) => onChange({ url: event.target.value })}
        />
      </label>
      <label className="grid gap-2 text-sm font-medium">
        Demonstration objective <span className="font-normal text-neutral-400">(optional)</span>
        <textarea
          rows={2}
          className={fieldClass}
          placeholder="Show the main features of the application."
          value={options.goal}
          onChange={(event) => onChange({ goal: event.target.value })}
        />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Planner
          <select
            className={fieldClass}
            value={options.mode}
            onChange={(event) => onChange({ mode: event.target.value as 'automatic' | 'ai' })}
          >
            <option value="automatic">Automatic (no AI)</option>
            <option value="ai">AI-assisted (experimental)</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Theme
          <select
            className={fieldClass}
            value={options.theme}
            onChange={(event) => onChange({ theme: event.target.value as 'dark' | 'light' })}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
          Pace
          <select
            className={fieldClass}
            value={options.pace}
            onChange={(event) =>
              onChange({ pace: event.target.value as 'fast' | 'normal' | 'slow' })
            }
          >
            <option value="fast">Fast</option>
            <option value="normal">Normal</option>
            <option value="slow">Slow</option>
          </select>
        </label>
      </div>
      <details className="rounded-md border border-neutral-800 px-3 py-2">
        <summary className="cursor-pointer text-xs text-neutral-400">Discovery limits</summary>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
            Max pages
            <input
              type="number"
              min={1}
              max={100}
              className={fieldClass}
              value={options.maxPages}
              onChange={(event) => onChange({ maxPages: event.target.value })}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
            Max depth
            <input
              type="number"
              min={0}
              max={10}
              className={fieldClass}
              value={options.maxDepth}
              onChange={(event) => onChange({ maxDepth: event.target.value })}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-xs text-neutral-400">
            Timeout (s)
            <input
              type="number"
              min={1}
              max={600}
              className={fieldClass}
              value={options.timeoutSeconds}
              onChange={(event) => onChange({ timeoutSeconds: event.target.value })}
            />
          </label>
        </div>
      </details>
      {options.mode === 'ai' && (
        <p className="text-xs leading-relaxed text-neutral-400">
          AI-assisted planning is experimental: it sends the objective and the discovered
          application map (page URLs, titles, headings, landmarks, control labels with roles, states
          and select options - never typed values, cookies or screenshots) to{' '}
          {aiInfo?.endpoint ? (
            <>
              <code className="text-neutral-300">{aiInfo.endpoint}</code> (
              {aiInfo.local ? 'local model endpoint' : 'remote AI provider'})
            </>
          ) : (
            'the configured AI provider (JOURNEY_AI_PROVIDER or JOURNEY_AI_BASE_URL)'
          )}
          {aiInfo && !aiInfo.configured
            ? ' - none configured, so deterministic planning will be used'
            : ''}
          .
        </p>
      )}
      <div>
        <button
          type="button"
          className={primaryButton}
          disabled={busy || !options.url.trim()}
          onClick={onPlan}
        >
          {busy ? 'Inspecting application…' : 'Discover & plan'}
        </button>
      </div>
      {notes.length > 0 && (
        <ul aria-live="polite" className="grid gap-1 text-xs text-amber-300/80">
          {notes.map((note, index) => (
            <li key={index}>Note: {note}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
