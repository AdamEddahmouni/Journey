import { useState } from 'react';
import type { OrchestrationPlanResponse } from '@shared/types';
import { postJson } from '@/lib/api';
import { errorMessage } from '@/lib/utils';

const cardClass = 'grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-4 sm:p-5';
const buttonClass =
  'justify-self-start rounded-md border border-line-strong px-3 py-1.5 text-sm hover:border-line-hover disabled:opacity-50';

/**
 * Review a `journey.orchestration` document without running it. Studio shows
 * the protocol validation, static policy checks and risk classes. Execution
 * stays with the CLI because terminal profiles and project mappings are local.
 */
export function OrchestrationPanel() {
  const [documentText, setDocumentText] = useState('');
  const [review, setReview] = useState<OrchestrationPlanResponse['review'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(documentText) as unknown;
    } catch {
      setReview(null);
      setError('The orchestration document is not valid JSON.');
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      setReview(null);
      setError('The orchestration document must be a JSON object.');
      return;
    }
    setBusy(true);
    try {
      const payload = await postJson<OrchestrationPlanResponse>('/api/orchestrations/plan', {
        document: parsed,
      });
      setReview(payload.review);
      setError(null);
    } catch (cause) {
      setReview(null);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="orchestration-heading" className={cardClass}>
      <div className="grid gap-1">
        <h2
          id="orchestration-heading"
          className="text-sm font-semibold uppercase tracking-wide text-muted"
        >
          Orchestration documents
        </h2>
        <p className="text-sm text-muted">
          Review a <code>journey.orchestration</code> document without running it. Review applies
          the schema and static policy checks only. To run a document, use{' '}
          <code>journey orchestrate</code>; private local profiles and project mappings never enter
          Studio.
        </p>
      </div>
      <label className="grid gap-1 text-sm">
        <span>Orchestration JSON</span>
        <textarea
          aria-label="Orchestration document JSON"
          spellCheck={false}
          className="min-h-32 rounded-md border border-line bg-canvas p-2 font-mono text-xs"
          value={documentText}
          onChange={(event) => setDocumentText(event.target.value)}
        />
      </label>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void submit()}>
        {busy ? 'Reviewing...' : 'Review document'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {review && (
        <div className="grid gap-3 text-sm">
          <p>
            <span className="font-semibold">{review.name}</span>{' '}
            <span className="text-muted">
              ({review.id}, failure policy {review.failurePolicy})
            </span>
          </p>
          <ul className="flex flex-wrap gap-2 text-xs">
            {review.targets.map((target) => (
              <li key={target.id} className="rounded border border-line px-2 py-1">
                <span className="font-mono">{target.id}</span> · {target.family}
                {target.origin === undefined ? '' : ` · ${target.origin}`}
              </li>
            ))}
          </ul>
          <ol className="grid gap-2">
            {review.steps.map((step) => (
              <li key={step.id} className="grid gap-1 rounded-md border border-line px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted">{step.id}</span>
                  <span>{step.type}</span>
                  {step.risk !== undefined && (
                    <span className="rounded border border-line px-1.5 py-0.5 text-xs">
                      {step.risk}
                    </span>
                  )}
                </div>
                <p>{step.summary}</p>
                {step.notes.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-muted">
                    {step.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
