import type { DiagnosticsView } from '@/lib/diagnostics';

/**
 * Compact, collapsed-by-default run and export diagnostics: engine and probe
 * facts, cache and composition result, and honest warnings. Native <details>
 * keeps it unobtrusive and keyboard-accessible without extra state.
 */
export function DiagnosticsPanel({ diagnostics }: { diagnostics: DiagnosticsView }) {
  const { badges, sections, warnings } = diagnostics;
  if (badges.length === 0 && sections.length === 0 && warnings.length === 0) return null;
  return (
    <details className="rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-xs text-neutral-400">
      <summary className="cursor-pointer select-none py-1 font-medium text-neutral-300">
        Diagnostics
        {badges.length > 0 && (
          <span className="ml-2 font-normal text-neutral-400">{badges.join(' · ')}</span>
        )}
      </summary>
      {sections.map((section) => (
        <div key={section.title} className="mt-3 grid gap-1">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
            {section.title}
          </h3>
          <dl className="grid grid-cols-[minmax(5.5rem,auto)_1fr] gap-x-3 gap-y-1">
            {section.rows.map((entry) => (
              <div key={entry.label} className="contents">
                <dt className="text-neutral-400">{entry.label}</dt>
                <dd className="min-w-0 break-words text-neutral-200">{entry.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {warnings.length > 0 && (
        <ul aria-label="Diagnostic warnings" className="mt-3 grid gap-1 text-amber-300">
          {warnings.map((warning) => (
            <li key={warning} className="break-words">
              {warning}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
