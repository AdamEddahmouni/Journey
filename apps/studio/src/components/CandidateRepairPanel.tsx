import type { DriftRepairCandidate, DriftRepairCandidates } from '@journey/core';
import type {
  DriftRepairApplyResponse,
  DriftRepairCandidatePreviewResponse,
  DriftRepairDiscoverResponse,
  DriftRepairHistoryEntry,
  DriftRepairUndoResponse,
} from '@shared/types';
import { useState, type ReactNode } from 'react';
import { postJson } from '@/lib/api';
import { errorMessage } from '@/lib/utils';

const primaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'min-h-9 w-full min-w-0 rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const badgeClass = 'rounded-full border border-line px-2 py-0.5 text-xs font-medium text-secondary';

function Message({
  role,
  tone,
  children,
}: {
  role: 'status' | 'alert';
  tone: 'success' | 'danger' | 'warning' | 'info';
  children: ReactNode;
}) {
  const classes =
    tone === 'success'
      ? 'border-success-border bg-success/10 text-success'
      : tone === 'danger'
        ? 'border-danger-border bg-danger-soft text-danger'
        : tone === 'warning'
          ? 'border-warning-border bg-warning-soft text-warning'
          : 'border-info-border bg-info-soft text-info';
  return (
    <p role={role} className={`rounded-md border px-3 py-2 text-sm ${classes}`}>
      {children}
    </p>
  );
}

function CandidateCard({
  candidate,
  selected,
  disabled,
  name,
  onSelect,
}: {
  candidate: DriftRepairCandidate;
  selected: boolean;
  disabled: boolean;
  name: string;
  onSelect: () => void;
}) {
  const evidence = candidate.evidence;
  const stable = [
    evidence.attributes.id ? `id=${evidence.attributes.id}` : null,
    evidence.attributes.testId ? `testId=${evidence.attributes.testId}` : null,
    evidence.attributes.name ? `name=${evidence.attributes.name}` : null,
  ]
    .filter((entry): entry is string => entry !== null)
    .join(' · ');
  return (
    <li>
      <label
        className={`grid min-w-0 cursor-pointer gap-2 rounded-md border p-2.5 text-xs ${
          selected ? 'border-selected bg-selected/10' : 'border-line hover:border-line-hover'
        } ${disabled ? 'cursor-not-allowed opacity-70' : ''}`}
      >
        <span className="flex flex-wrap items-start gap-2">
          <input
            type="radio"
            name={name}
            value={candidate.candidateId}
            checked={selected}
            disabled={disabled}
            onChange={onSelect}
            className="mt-0.5"
            aria-label={`Select candidate ${candidate.rank}: ${evidence.role} ${evidence.name}`}
          />
          <span className="min-w-0 flex-1 font-medium text-strong">
            {candidate.rank}. {evidence.role} “{evidence.name}”
          </span>
          <span className={badgeClass}>{candidate.confidence} confidence</span>
          <span className={badgeClass}>score {candidate.score}</span>
        </span>
        <span className="grid min-w-0 gap-1 pl-5 text-muted">
          {stable !== '' && (
            <span>
              Evidence: <span className="font-mono text-secondary">{stable}</span>
            </span>
          )}
          {evidence.heading !== null && <span>Heading context: “{evidence.heading}”</span>}
          {evidence.landmark !== null && (
            <span>
              Landmark: {evidence.landmark.role}
              {evidence.landmark.name ? ` “${evidence.landmark.name}”` : ''}
            </span>
          )}
          {evidence.contextText !== null && (
            <span className="break-words">Context: “{evidence.contextText}”</span>
          )}
          <span className="break-words">
            Target:{' '}
            <span className="font-mono text-secondary">
              {candidate.target === null
                ? 'no unique target (cannot apply)'
                : JSON.stringify(candidate.target)}
            </span>
          </span>
          {candidate.reasons.length > 0 && (
            <ul className="list-disc pl-4">
              {candidate.reasons.slice(0, 5).map((reason) => (
                <li key={reason.code}>
                  <span className="font-mono">{reason.code}</span> · {reason.message}
                </li>
              ))}
            </ul>
          )}
        </span>
      </label>
    </li>
  );
}

/**
 * Deterministic candidate repair controls for the selected drift step.
 * Candidates are never auto-selected: the reviewer chooses one explicitly,
 * ambiguity requires an extra confirmation, the server revalidates immediately
 * before writing, and repaired copies can be undone with confirmation.
 */
export function CandidateRepairPanel({
  baselineId,
  runId,
  stepId,
  baselineStepId,
  repairs,
  onApplied,
  onUndone,
}: {
  baselineId: string;
  runId: string;
  stepId: string;
  baselineStepId?: string | undefined;
  repairs: readonly DriftRepairHistoryEntry[];
  onApplied: (result: DriftRepairApplyResponse) => void | Promise<void>;
  onUndone: (result: DriftRepairUndoResponse) => void | Promise<void>;
}) {
  const [discovery, setDiscovery] = useState<DriftRepairCandidates | null>(null);
  const [discoverySource, setDiscoverySource] = useState<'live' | 'snapshot' | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [confirmAmbiguous, setConfirmAmbiguous] = useState(false);
  const [reason, setReason] = useState('The application control changed.');
  const [reviewer, setReviewer] = useState('');
  const [preview, setPreview] = useState<DriftRepairCandidatePreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<DriftRepairApplyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [undoTarget, setUndoTarget] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  const basePath = `/api/drift/baselines/${encodeURIComponent(baselineId)}`;
  const stepContext = {
    runId,
    stepId,
    ...(baselineStepId === undefined ? {} : { baselineStepId }),
  };
  const selectedCandidate =
    discovery === null || selectedId === ''
      ? null
      : (discovery.candidates.find((candidate) => candidate.candidateId === selectedId) ?? null);
  const blocked =
    discovery !== null &&
    (discovery.blockers.length > 0 || discovery.classification === 'unsupported');
  const requiresExplicitConfirmation =
    discovery !== null &&
    selectedId !== '' &&
    (discovery.classification !== 'high-confidence' ||
      discovery.recommendedCandidateId !== selectedId);
  const undoable = repairs.filter((entry) => entry.repairs[0]?.action === 'apply');

  const discover = async (): Promise<void> => {
    if (discovering) return;
    setDiscovering(true);
    setDiscovery(null);
    setDiscoverySource(null);
    setSelectedId('');
    setPreview(null);
    setConfirmApply(false);
    setConfirmAmbiguous(false);
    setApplied(null);
    setError(null);
    setNotice(null);
    try {
      const payload = await postJson<DriftRepairDiscoverResponse>(
        `${basePath}/repair/discover`,
        stepContext,
      );
      setDiscovery(payload.discovery);
      setDiscoverySource(payload.source);
      setNotice(
        payload.source === 'live'
          ? 'Candidates discovered from the live application state. Select a candidate explicitly.'
          : 'Candidates discovered from the supplied page snapshot. Select a candidate explicitly.',
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDiscovering(false);
    }
  };

  const selectCandidate = (candidateId: string): void => {
    setSelectedId(candidateId);
    setPreview(null);
    setConfirmApply(false);
    setConfirmAmbiguous(false);
    setApplied(null);
    setError(null);
    setNotice(null);
  };

  const previewCandidate = async (): Promise<void> => {
    if (discovery === null || selectedId === '' || blocked || previewing) return;
    if (requiresExplicitConfirmation && !confirmAmbiguous) {
      setError('Confirm the non-high-confidence candidate explicitly before previewing.');
      return;
    }
    setPreviewing(true);
    setError(null);
    setNotice(null);
    setPreview(null);
    setConfirmApply(false);
    setApplied(null);
    try {
      const payload = await postJson<DriftRepairCandidatePreviewResponse>(
        `${basePath}/repair/candidates/preview`,
        {
          ...stepContext,
          discovery,
          candidateId: selectedId,
          ...(confirmAmbiguous ? { confirmAmbiguous: true } : {}),
          ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
        },
      );
      setPreview(payload);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPreviewing(false);
    }
  };

  const applyCandidate = async (): Promise<void> => {
    if (preview === null || !confirmApply || applying) return;
    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const result = await postJson<DriftRepairApplyResponse>(
        `${basePath}/repair/candidates/apply`,
        {
          ...stepContext,
          proposal: preview.proposal,
          ...(reviewer.trim() === '' ? {} : { reviewer: reviewer.trim() }),
          confirmApply: true,
        },
      );
      setApplied(result);
      setConfirmApply(false);
      setNotice(
        `Applied candidate repair ${result.outputId}. The source run project was not changed; the repaired copy is ready for regeneration.`,
      );
      await onApplied(result);
    } catch (cause) {
      setConfirmApply(false);
      setError(errorMessage(cause));
    } finally {
      setApplying(false);
    }
  };

  const undoRepair = async (): Promise<void> => {
    if (undoTarget === '' || !confirmUndo || undoing) return;
    setUndoing(true);
    setUndoError(null);
    setNotice(null);
    try {
      const result = await postJson<DriftRepairUndoResponse>(
        `${basePath}/repairs/${encodeURIComponent(undoTarget)}/undo`,
        {
          confirmUndo: true,
          ...(reviewer.trim() === '' ? {} : { reviewer: reviewer.trim() }),
        },
      );
      setConfirmUndo(false);
      setUndoTarget('');
      setNotice(
        `Undid the last repair in ${result.outputId}. The repaired copy is restored to “${result.projectName}”.`,
      );
      await onUndone(result);
    } catch (cause) {
      setConfirmUndo(false);
      setUndoError(errorMessage(cause));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-line bg-sunken p-3">
      <div className="grid gap-1">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
          Candidate repair
        </h4>
        <p className="text-xs text-muted">
          Discover ranked replacement candidates for this step, review their evidence, then
          explicitly select and preview one. The top candidate is never applied automatically.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <button
          type="button"
          className={secondaryButton}
          disabled={discovering}
          onClick={() => void discover()}
        >
          {discovering ? 'Discovering candidates…' : 'Discover candidates'}
        </button>
        {discovery !== null && (
          <span className={badgeClass}>
            {discovery.classification} · {discovery.summary.elementsInspected} elements inspected
            {discoverySource === 'live' ? ' · live' : ' · snapshot'}
          </span>
        )}
      </div>

      {discovering && (
        <p role="status" className="text-xs text-muted">
          Replaying earlier steps and inspecting the current page for replacement candidates…
        </p>
      )}
      {error !== null && (
        <Message role="alert" tone="danger">
          {error}
        </Message>
      )}
      {notice !== null && (
        <Message role="status" tone="success">
          {notice}
        </Message>
      )}

      {discovery !== null && (
        <div className="grid min-w-0 gap-3">
          <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-strong">Step {discovery.stepId}</span>
              <span className={badgeClass}>{discovery.classification}</span>
              <span className={badgeClass}>original target: {discovery.originalTargetStatus}</span>
            </div>
            <p className="break-words text-muted">
              Original target:{' '}
              <span className="font-mono text-secondary">
                {discovery.originalTarget === null
                  ? 'none'
                  : JSON.stringify(discovery.originalTarget)}
              </span>
            </p>
            {discovery.reasons.length > 0 && (
              <ul className="list-disc pl-4 text-secondary">
                {discovery.reasons.map((entry, index) => (
                  <li key={`${entry.code}-${index}`}>
                    <span className="font-mono">{entry.code}</span> · {entry.message}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {blocked && (
            <Message role="alert" tone="warning">
              Candidate repair is refused for this step.{' '}
              {discovery.blockers.length > 0
                ? `Blockers: ${discovery.blockers.join(', ')}.`
                : 'No unique high-confidence or selectable replacement candidate was found.'}{' '}
              Use the manual repair fields below instead.
            </Message>
          )}

          {discovery.candidates.length === 0 ? (
            <p className="text-xs text-muted">No replacement candidates were found.</p>
          ) : (
            <fieldset className="grid min-w-0 gap-2" disabled={blocked}>
              <legend className="text-xs font-medium text-secondary">
                Ranked candidates — select one explicitly
              </legend>
              <ul className="grid min-w-0 gap-2">
                {discovery.candidates.map((candidate) => (
                  <CandidateCard
                    key={candidate.candidateId}
                    candidate={candidate}
                    selected={selectedId === candidate.candidateId}
                    disabled={blocked || candidate.target === null || discovering}
                    name={`candidate-repair-${baselineId}-${stepId}`}
                    onSelect={() => selectCandidate(candidate.candidateId)}
                  />
                ))}
              </ul>
            </fieldset>
          )}

          {selectedCandidate !== null && !blocked && (
            <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-2.5 text-xs">
              <p className="break-words text-muted">
                Selected replacement target:{' '}
                <span className="font-mono text-secondary">
                  {JSON.stringify(selectedCandidate.target)}
                </span>
              </p>
              {discovery.classification === 'ambiguous' && (
                <Message role="status" tone="warning">
                  Ambiguous matches: automatic repair is refused. The highest score is not accepted
                  automatically; confirm your explicit choice before previewing.
                </Message>
              )}
              {requiresExplicitConfirmation && (
                <label className="flex items-start gap-2 text-secondary">
                  <input
                    type="checkbox"
                    checked={confirmAmbiguous}
                    onChange={(event) => {
                      setConfirmAmbiguous(event.target.checked);
                      setPreview(null);
                      setConfirmApply(false);
                    }}
                  />
                  <span>Confirm selecting this non-high-confidence candidate explicitly</span>
                </label>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1 text-muted">
                  Candidate repair reason
                  <input
                    className={fieldClass}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-muted">
                  Candidate repair reviewer (optional)
                  <input
                    className={fieldClass}
                    value={reviewer}
                    onChange={(event) => setReviewer(event.target.value)}
                  />
                </label>
              </div>
              <div>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={
                    previewing ||
                    applying ||
                    selectedId === '' ||
                    (requiresExplicitConfirmation && !confirmAmbiguous)
                  }
                  onClick={() => void previewCandidate()}
                >
                  {previewing ? 'Previewing candidate repair…' : 'Preview candidate repair'}
                </button>
              </div>
            </div>
          )}

          {preview !== null && (
            <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-2.5 text-xs">
              <h5 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Candidate repair preview
              </h5>
              <pre
                aria-label="Candidate repair project diff"
                className="max-h-64 overflow-auto rounded-md border border-line bg-canvas p-2.5 font-mono text-xs text-secondary"
              >
                {preview.proposal.unifiedDiff}
              </pre>
              <p className="break-words text-muted">
                Proposed for step <span className="font-mono">{preview.proposal.stepId}</span>:
              </p>
              <ul className="grid gap-1 text-muted">
                {preview.proposal.changes.map((change, index) => (
                  <li key={`${change.field}-${index}`} className="break-words">
                    <span className="font-mono">{change.field}</span>:{' '}
                    {JSON.stringify(change.before)} → {JSON.stringify(change.after)}
                  </li>
                ))}
              </ul>
              {preview.proposal.candidate !== undefined && (
                <p className="break-words text-muted">
                  Candidate{' '}
                  <span className="font-mono">{preview.proposal.candidate.candidateId}</span> ·{' '}
                  {preview.proposal.candidate.classification} · selection{' '}
                  {preview.proposal.candidate.selection}
                </p>
              )}
              <label className="flex items-start gap-2 text-secondary">
                <input
                  type="checkbox"
                  checked={confirmApply}
                  onChange={(event) => setConfirmApply(event.target.checked)}
                />
                <span>Confirm applying this candidate repair copy</span>
              </label>
              <div>
                <button
                  type="button"
                  className={primaryButton}
                  disabled={!confirmApply || applying}
                  onClick={() => void applyCandidate()}
                >
                  {applying ? 'Revalidating and applying…' : 'Apply candidate repair'}
                </button>
              </div>
              <p className="text-muted">
                The server revalidates the selected target against the application immediately
                before writing the repaired copy.
              </p>
            </div>
          )}

          {applied !== null && (
            <div className="grid gap-1">
              <Message role="status" tone="success">
                Applied candidate repair {applied.outputId} to project “{applied.projectName}”. The
                source run project was not changed.
              </Message>
              {applied.revalidation !== undefined && (
                <p role="status" className="text-xs text-secondary">
                  Revalidated immediately before apply: {applied.revalidation.matchCount} unique
                  match ({applied.revalidation.matches[0]?.candidateId ?? 'none'}),{' '}
                  {applied.revalidation.reasons.map((entry) => entry.message).join(' ')}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-2.5 text-xs">
        <h5 className="text-xs font-semibold uppercase tracking-wide text-muted">
          Undo a repaired copy
        </h5>
        {undoable.length === 0 ? (
          <p className="text-muted">No applied repair in this baseline can be undone.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-muted">
              Repaired copy to undo
              <select
                className={fieldClass}
                value={undoTarget}
                onChange={(event) => {
                  setUndoTarget(event.target.value);
                  setConfirmUndo(false);
                  setUndoError(null);
                }}
              >
                <option value="">Select a repaired copy</option>
                {undoable.map((entry) => (
                  <option key={entry.outputId} value={entry.outputId}>
                    {entry.outputId} · {entry.projectName ?? 'repaired project'}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid content-end gap-2">
              <label className="flex items-start gap-2 text-secondary">
                <input
                  type="checkbox"
                  checked={confirmUndo}
                  onChange={(event) => setConfirmUndo(event.target.checked)}
                />
                <span>Confirm undoing the last repair in this copy</span>
              </label>
              <div>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={undoTarget === '' || !confirmUndo || undoing}
                  onClick={() => void undoRepair()}
                >
                  {undoing ? 'Undoing repair…' : 'Undo last repair'}
                </button>
              </div>
            </div>
          </div>
        )}
        {undoError !== null && (
          <Message role="alert" tone="danger">
            {undoError}
          </Message>
        )}
      </div>
    </div>
  );
}
