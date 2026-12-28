import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '@journey/core';
import type { JourneyStep } from '@journey/protocol';
import { useState } from 'react';
import { postJson } from '@/lib/api';
import {
  categorize,
  plannedPaths,
  stepForElement,
  targetIdentity,
  type MapCategory,
} from '@/lib/app-map';
import { newStepId } from '@/lib/steps';
import { errorMessage } from '@/lib/utils';

const secondaryButton =
  'inline-flex min-h-8 items-center justify-center rounded-md border border-neutral-700 px-3 py-1 text-xs font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';
const badge =
  'rounded-full border border-neutral-700 px-2 py-0.5 text-[11px] font-medium text-neutral-300';
const categoryLabel: Record<MapCategory, string> = {
  reachable: 'reachable',
  prerequisite: 'needs a prerequisite',
  blocked: 'blocked by safety',
  unsupported: 'not targetable',
};
const categoryClass: Record<MapCategory, string> = {
  reachable: 'border-emerald-800 text-emerald-300',
  prerequisite: 'border-amber-800 text-amber-300',
  blocked: 'border-rose-900 text-rose-300',
  unsupported: 'border-neutral-700 text-neutral-400',
};

/**
 * The application map: what discovery found, what is reachable, what the
 * project already plans, and what the user wants excluded from the next plan.
 * Every control here changes real state - an exclusion is sent to the planner
 * and an inclusion appends a grounded step - rather than decorating the view.
 */
export function ApplicationMap({
  url,
  steps,
  excluded,
  onToggleExcluded,
  onAddStep,
  notes,
}: {
  url: string;
  steps: JourneyStep[];
  excluded: ReadonlySet<string>;
  onToggleExcluded: (identity: string) => void;
  onAddStep: (step: JourneyStep) => void;
  notes: string[];
}) {
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const map = async () => {
    setLoading(true);
    setError(null);
    try {
      setDiscovery(await postJson<DiscoveryResult>('/api/discover', { url }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  const planned = plannedPaths(steps);

  return (
    <section className="grid min-w-0 grid-cols-1 gap-3" aria-label="Application map">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-200">Application map</h2>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => void map()}
          disabled={loading}
        >
          {loading ? 'Mapping…' : discovery ? 'Map again' : 'Map application'}
        </button>
      </div>
      <p className="text-xs text-neutral-400">
        Discovery is read-only and bounded. Excluded controls are not planned; included controls
        append a grounded step to this project.
      </p>
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
      {notes.length > 0 && <PlanningNotes notes={notes} />}
      {!discovery ? (
        <p className="rounded-md border border-dashed border-neutral-800 px-3 py-4 text-sm text-neutral-400">
          No map yet. Map the application to see its pages, views and reachable controls.
        </p>
      ) : (
        <ApplicationMapView
          discovery={discovery}
          planned={planned}
          excluded={excluded}
          onToggleExcluded={onToggleExcluded}
          onAddStep={onAddStep}
        />
      )}
    </section>
  );
}

function PlanningNotes({ notes }: { notes: string[] }) {
  return (
    <details className="text-xs text-neutral-400">
      <summary className="cursor-pointer">Planning explanations ({notes.length})</summary>
      <ul className="mt-1 grid gap-0.5 pl-4">
        {notes.map((note, index) => (
          <li key={`${index}-${note.slice(0, 24)}`} className="list-disc">
            {note}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The map itself, without the fetching: pure enough to render in a test. */
export function ApplicationMapView({
  discovery,
  planned,
  excluded,
  onToggleExcluded,
  onAddStep,
}: {
  discovery: DiscoveryResult;
  planned: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
  onToggleExcluded: (identity: string) => void;
  onAddStep: (step: JourneyStep) => void;
}) {
  return (
    <div className="grid gap-2">
      <p className="text-xs text-neutral-400" aria-live="polite">
        {discovery.pages.length} pages ·{' '}
        {discovery.pages.reduce((sum, page) => sum + page.elements.length, 0)} controls ·{' '}
        {discovery.pages.reduce(
          (sum, page) => sum + page.elements.filter((element) => element.sensitive).length,
          0,
        )}{' '}
        blocked by safety
      </p>
      {discovery.pages.map((page) => (
        <PageEntry
          key={page.url}
          page={page}
          planned={planned.has(pagePathOf(page.url).replace(/\/+$/, '') || '/')}
          excluded={excluded}
          onToggleExcluded={onToggleExcluded}
          onAddStep={onAddStep}
        />
      ))}
    </div>
  );
}

function PageEntry({
  page,
  planned,
  excluded,
  onToggleExcluded,
  onAddStep,
}: {
  page: DiscoveredPage;
  planned: boolean;
  excluded: ReadonlySet<string>;
  onToggleExcluded: (identity: string) => void;
  onAddStep: (step: JourneyStep) => void;
}) {
  const counts = new Map<MapCategory, number>();
  for (const element of page.elements) {
    const category = categorize(element);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return (
    <details
      open={page.depth === 0}
      className="rounded-md border border-neutral-800 bg-neutral-950/40 px-3 py-2"
    >
      <summary className="flex min-w-0 cursor-pointer flex-wrap items-center gap-2 text-sm text-neutral-200">
        <span className="min-w-0 truncate font-medium">{page.title || page.url}</span>
        <span className="min-w-0 truncate text-xs text-neutral-400">{pagePathOf(page.url)}</span>
        {page.depth === 0 && <span className={badge}>opening page</span>}
        {planned && <span className={`${badge} border-sky-800 text-sky-300`}>planned</span>}
        <span className={badge}>
          depth {page.depth} · {page.elements.length} controls
        </span>
      </summary>
      <div className="mt-2 grid gap-2 text-xs text-neutral-400">
        {page.parentUrl && <p>Linked from {pagePathOf(page.parentUrl)}</p>}
        {page.headings.length > 0 && (
          <p className="truncate">Headings: {page.headings.slice(0, 8).join(' · ')}</p>
        )}
        {(page.views ?? []).length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label="Views">
            {(page.views ?? []).map((view) => (
              <li key={view.id} className={badge}>
                {view.kind}: {view.name} ({view.active ? 'visible' : 'hidden'},{' '}
                {view.elements.length})
              </li>
            ))}
          </ul>
        )}
        <p>
          {[...counts.entries()]
            .map(([category, count]) => `${count} ${categoryLabel[category]}`)
            .join(' · ')}
        </p>
        <ul className="grid max-h-64 gap-1 overflow-y-auto pr-1" aria-label="Controls">
          {page.elements.map((element, index) => (
            <ElementRow
              key={`${index}-${element.role}-${element.name}`}
              element={element}
              excluded={excluded}
              onToggleExcluded={onToggleExcluded}
              onAddStep={onAddStep}
            />
          ))}
        </ul>
        {page.links.length > 0 && (
          <p className="truncate text-neutral-400">
            Links out: {page.links.map(pagePathOf).slice(0, 10).join(' · ')}
          </p>
        )}
      </div>
    </details>
  );
}

function ElementRow({
  element,
  excluded,
  onToggleExcluded,
  onAddStep,
}: {
  element: DiscoveredElement;
  excluded: ReadonlySet<string>;
  onToggleExcluded: (identity: string) => void;
  onAddStep: (step: JourneyStep) => void;
}) {
  const category = categorize(element);
  const identity = targetIdentity(element);
  const isExcluded = excluded.has(identity);
  const step = stepForElement(element, newStepId());
  return (
    <li className="flex min-w-0 items-center gap-2">
      <input
        type="checkbox"
        className="h-3.5 w-3.5 shrink-0 accent-neutral-300"
        aria-label={`Exclude ${element.name}`}
        checked={isExcluded}
        onChange={() => onToggleExcluded(identity)}
      />
      <span className="min-w-0 flex-1 truncate text-neutral-300" title={element.name}>
        {element.name}
      </span>
      <span className="shrink-0 text-neutral-400">{element.role}</span>
      <span className={`${badge} shrink-0 ${categoryClass[category]}`}>
        {category === 'prerequisite' && element.requires
          ? `needs ${element.requires.name}`
          : categoryLabel[category]}
      </span>
      {step && !isExcluded && (
        <button
          type="button"
          className={secondaryButton}
          aria-label={`Add a ${step.action} step for ${element.name}`}
          onClick={() => onAddStep(step)}
        >
          + step
        </button>
      )}
    </li>
  );
}

function pagePathOf(url: string): string {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return url;
  }
}
