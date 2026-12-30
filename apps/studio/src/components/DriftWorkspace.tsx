import type { DriftMask, StepDifference } from '@journey/core';
import type {
  DriftAcceptResponse,
  DriftBaselineDetailResponse,
  DriftBaselineListResponse,
  DriftCompareResponse,
  DriftRegenerateResponse,
  DriftRegenerationResponse,
  DriftRepairApplyResponse,
  DriftRepairPreviewResponse,
  DriftRollbackResponse,
  DriftStepVisual,
  JobEvent,
  RunSummary,
} from '@shared/types';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { CandidateRepairPanel } from '@/components/CandidateRepairPanel';
import { DriftVisualCompare } from '@/components/DriftVisualCompare';
import { useJobStream } from '@/hooks/useJobStream';
import { api, postJson } from '@/lib/api';
import { errorMessage } from '@/lib/utils';

const cardClass =
  'grid min-w-0 content-start gap-4 rounded-xl border border-line bg-surface p-4 sm:p-5';
const primaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40';
const secondaryButton =
  'inline-flex min-h-9 items-center justify-center rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const smallButton =
  'inline-flex min-h-7 items-center justify-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const fieldClass =
  'min-h-9 w-full min-w-0 rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const smallFieldClass =
  'min-h-8 w-full min-w-0 rounded-md border border-line-strong bg-input px-2 py-1 text-xs text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const badgeClass = 'rounded-full border border-line px-2 py-0.5 text-xs font-medium text-secondary';

function shortDigest(value: string | null | undefined): string {
  if (!value) return 'none';
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return 'not recorded';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

function StatusMessage({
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

function runLabel(run: RunSummary): string {
  const duration = run.durationMs ? ` · ${(run.durationMs / 1000).toFixed(1)}s` : '';
  return `${run.id} · ${run.status}${duration}`;
}

/**
 * Demo-maintenance workspace: create and review drift baselines, compare a
 * fresh run, inspect visual and semantic differences, review masks, apply a
 * confirmed repair copy, regenerate affected scenes and review the output.
 */
export function DriftWorkspace({
  runs,
  onRunsChanged,
}: {
  runs: RunSummary[];
  onRunsChanged?: () => void | Promise<void>;
}) {
  const [baselines, setBaselines] = useState<DriftBaselineListResponse['baselines']>([]);
  const [baselinesLoading, setBaselinesLoading] = useState(true);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [selectedBaselineId, setSelectedBaselineId] = useState('');
  const [detail, setDetail] = useState<DriftBaselineDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createBaselineId, setCreateBaselineId] = useState('main');
  const [createRunId, setCreateRunId] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [candidateRunId, setCandidateRunId] = useState('');
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareResult, setCompareResult] = useState<DriftCompareResponse | null>(null);
  const [selectedStepId, setSelectedStepId] = useState('');

  const [extraMasks, setExtraMasks] = useState<DriftMask[]>([]);
  const [maskId, setMaskId] = useState('');
  const [maskReason, setMaskReason] = useState('');
  const [maskX, setMaskX] = useState('');
  const [maskY, setMaskY] = useState('');
  const [maskWidth, setMaskWidth] = useState('');
  const [maskHeight, setMaskHeight] = useState('');
  const [maskUnit, setMaskUnit] = useState<'px' | 'ratio'>('px');
  const [maskError, setMaskError] = useState<string | null>(null);

  const [repairStrategy, setRepairStrategy] = useState<
    'role' | 'label' | 'heading' | 'css' | 'text' | 'testId' | 'url'
  >('role');
  const [repairRole, setRepairRole] = useState('button');
  const [repairName, setRepairName] = useState('');
  const [repairLabel, setRepairLabel] = useState('');
  const [repairHeading, setRepairHeading] = useState('');
  const [repairSelector, setRepairSelector] = useState('');
  const [repairText, setRepairText] = useState('');
  const [repairTestId, setRepairTestId] = useState('');
  const [repairUrl, setRepairUrl] = useState('');
  const [repairReason, setRepairReason] = useState('The application control changed.');
  const [repairReviewer, setRepairReviewer] = useState('');
  const [repairPreview, setRepairPreview] = useState<DriftRepairPreviewResponse | null>(null);
  const [repairPreviewing, setRepairPreviewing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [applyingRepair, setApplyingRepair] = useState(false);
  const [repaired, setRepaired] = useState<DriftRepairApplyResponse | null>(null);

  const [acceptRunId, setAcceptRunId] = useState('');
  const [acceptReviewer, setAcceptReviewer] = useState('');
  const [acceptNote, setAcceptNote] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [allowEnvironmentMismatch, setAllowEnvironmentMismatch] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [rollbackReviewer, setRollbackReviewer] = useState('');
  const [rollbackNote, setRollbackNote] = useState('');
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  const [sourceRunId, setSourceRunId] = useState('');
  const [regenStepIds, setRegenStepIds] = useState<string[]>([]);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [regenJobId, setRegenJobId] = useState<string | null>(null);
  const [regenJobStatus, setRegenJobStatus] = useState<
    'idle' | 'running' | 'completed' | 'failed' | 'cancelled'
  >('idle');
  const [regenProgress, setRegenProgress] = useState(0);
  const [regenMessage, setRegenMessage] = useState('');
  const [regenError, setRegenError] = useState<string | null>(null);
  const [regenRunId, setRegenRunId] = useState<string | null>(null);
  const [regenInfo, setRegenInfo] = useState<DriftRegenerationResponse | null>(null);
  const [regenInfoError, setRegenInfoError] = useState<string | null>(null);
  const [loadingRegenInfo, setLoadingRegenInfo] = useState(false);

  const loadBaselines = useCallback(async (preferId?: string) => {
    setBaselinesLoading(true);
    setBaselineError(null);
    try {
      const payload = await api<DriftBaselineListResponse>('/api/drift/baselines');
      setBaselines(payload.baselines);
      setSelectedBaselineId((current) => {
        const wanted = preferId ?? current;
        if (wanted !== '' && payload.baselines.some((baseline) => baseline.id === wanted)) {
          return wanted;
        }
        return payload.baselines[0]?.id ?? '';
      });
    } catch (cause) {
      setBaselineError(errorMessage(cause));
    } finally {
      setBaselinesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBaselines();
  }, [loadBaselines]);

  useEffect(() => {
    const fallback = runs[0]?.id ?? '';
    setCreateRunId((current) =>
      current !== '' && runs.some((run) => run.id === current) ? current : fallback,
    );
    setCandidateRunId((current) =>
      current !== '' && runs.some((run) => run.id === current) ? current : fallback,
    );
  }, [runs]);

  const loadDetail = useCallback(async (baselineId: string) => {
    if (baselineId === '') {
      setDetail(null);
      return null;
    }
    setDetailLoading(true);
    setDetailError(null);
    try {
      const payload = await api<DriftBaselineDetailResponse>(
        `/api/drift/baselines/${encodeURIComponent(baselineId)}`,
      );
      setDetail(payload);
      return payload;
    } catch (cause) {
      setDetailError(errorMessage(cause));
      setDetail(null);
      return null;
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    setCompareResult(null);
    setSelectedStepId('');
    setExtraMasks([]);
    setRepairPreview(null);
    setRepairError(null);
    setConfirmApply(false);
    setRepaired(null);
    setAcceptError(null);
    setRollbackError(null);
    setCompareError(null);
    setRegenError(null);
    setRegenInfo(null);
    setRegenInfoError(null);
    setRegenRunId(null);
    setConfirmRegenerate(false);
    setConfirmRollback(false);
    setConfirmReplace(false);
    setAllowEnvironmentMismatch(false);
    setSourceRunId('');
    setAcceptRunId('');
    if (selectedBaselineId !== '') void loadDetail(selectedBaselineId);
  }, [selectedBaselineId, loadDetail]);

  useEffect(() => {
    if (!detail) return;
    const preferredSource = detail.summary.sourceRunId;
    setSourceRunId((current) => {
      if (current !== '' && runs.some((run) => run.id === current)) return current;
      if (preferredSource && runs.some((run) => run.id === preferredSource)) return preferredSource;
      return runs[0]?.id ?? '';
    });
    setAcceptRunId((current) =>
      current !== '' && runs.some((run) => run.id === current) ? current : candidateRunId,
    );
  }, [detail, runs, candidateRunId]);

  const changes = compareResult?.comparison.differences ?? [];
  const changedChanges = useMemo(
    () =>
      changes.filter(
        (difference) => difference.classification !== 'pass' || difference.candidateStepId === null,
      ),
    [changes],
  );
  const selectedDifference =
    changes.find((difference) => difference.stepId === selectedStepId) ?? null;
  const selectedVisual =
    compareResult?.visuals.find((visual) => visual.stepId === selectedStepId) ?? null;
  const mismatches = compareResult?.comparison.environment.mismatches ?? [];

  const createBaseline = async () => {
    const baselineId = createBaselineId.trim();
    if (baselineId === '' || createRunId === '' || creating) return;
    setCreating(true);
    setCreateError(null);
    setNotice(null);
    try {
      const payload = await postJson<DriftBaselineDetailResponse>('/api/drift/baselines', {
        baselineId,
        runId: createRunId,
      });
      setNotice(
        `Baseline "${payload.summary.id}" created from run ${payload.summary.sourceRunId ?? 'unknown'}.`,
      );
      setSelectedBaselineId(payload.summary.id);
      setDetail(payload);
      await loadBaselines(payload.summary.id);
    } catch (cause) {
      setCreateError(errorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  const runCompare = async (runIdOverride?: string) => {
    const runId = runIdOverride ?? candidateRunId;
    if (selectedBaselineId === '' || runId === '') return;
    setComparing(true);
    setCompareError(null);
    setNotice(null);
    setRepairPreview(null);
    setRepairError(null);
    setConfirmApply(false);
    setRepairPreviewing(false);
    try {
      const payload = await postJson<DriftCompareResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/compare`,
        {
          runId,
          ...(extraMasks.length > 0 ? { masks: extraMasks } : {}),
        },
      );
      setCompareResult(payload);
      const changed = payload.comparison.differences.filter(
        (difference) => difference.classification !== 'pass' || difference.candidateStepId === null,
      );
      const first = changed[0] ?? payload.comparison.differences[0];
      setSelectedStepId(first?.stepId ?? '');
      setAcceptRunId(runId);
      setRegenStepIds(changed.map((difference) => difference.candidateStepId ?? difference.stepId));
      setConfirmRegenerate(false);
    } catch (cause) {
      setCompareError(errorMessage(cause));
    } finally {
      setComparing(false);
    }
  };

  const addMask = () => {
    const id = maskId.trim();
    const reason = maskReason.trim();
    const numbers = [maskX, maskY, maskWidth, maskHeight].map((value) => Number(value));
    if (id === '' || reason === '') {
      setMaskError('A reviewed mask needs an id and a reason.');
      return;
    }
    if (
      numbers.some((value) => !Number.isFinite(value)) ||
      (numbers[2] ?? 0) <= 0 ||
      (numbers[3] ?? 0) <= 0
    ) {
      setMaskError('Mask coordinates must be finite numbers with a positive width and height.');
      return;
    }
    const known = [...(detail?.baseline.masks ?? []), ...extraMasks];
    if (known.some((mask) => mask.id === id)) {
      setMaskError(`Mask id "${id}" is already used.`);
      return;
    }
    const [x = 0, y = 0, width = 0, height = 0] = numbers;
    setExtraMasks((current) => [
      ...current,
      {
        id,
        reason,
        x,
        y,
        width,
        height,
        ...(maskUnit === 'ratio' ? { unit: 'ratio' as const } : {}),
      },
    ]);
    setMaskError(null);
    setMaskId('');
    setMaskReason('');
    setMaskX('');
    setMaskY('');
    setMaskWidth('');
    setMaskHeight('');
  };

  const maskRegion = (stepId: string, visual: DriftStepVisual, index: number) => {
    const region = visual.visual?.regions[index];
    if (!region) return;
    const known = [...(detail?.baseline.masks ?? []), ...extraMasks];
    let id = `region-${stepId}-${index + 1}`;
    let suffix = 2;
    while (known.some((mask) => mask.id === id)) {
      id = `region-${stepId}-${index + 1}-${suffix}`;
      suffix += 1;
    }
    setMaskError(null);
    setExtraMasks((current) => [
      ...current,
      {
        id,
        reason: `Volatile changed region on ${stepId}`,
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
      },
    ]);
    setNotice(
      `Mask "${id}" added for review. Compare again to apply it; nothing is masked until then.`,
    );
  };

  const repairFields = (): { target?: unknown; url?: string } | null => {
    switch (repairStrategy) {
      case 'role': {
        if (repairRole.trim() === '' || repairName.trim() === '') return null;
        return {
          target: { strategy: 'role', role: repairRole.trim(), name: repairName.trim() },
        };
      }
      case 'label':
        return repairLabel.trim() === ''
          ? null
          : { target: { strategy: 'label', name: repairLabel.trim() } };
      case 'heading':
        return repairHeading.trim() === ''
          ? null
          : { target: { strategy: 'heading', name: repairHeading.trim() } };
      case 'css':
        return repairSelector.trim() === ''
          ? null
          : { target: { strategy: 'css', selector: repairSelector.trim() } };
      case 'text':
        return repairText.trim() === ''
          ? null
          : { target: { strategy: 'text', text: repairText.trim() } };
      case 'testId':
        return repairTestId.trim() === ''
          ? null
          : { target: { strategy: 'testId', value: repairTestId.trim() } };
      case 'url':
        return repairUrl.trim() === '' ? null : { url: repairUrl.trim() };
    }
  };

  const previewRepair = async () => {
    if (!compareResult || selectedDifference === null || repairPreviewing) return;
    const request = repairFields();
    if (request === null) {
      setRepairError('Enter the replacement target fields before previewing the repair.');
      return;
    }
    setRepairPreviewing(true);
    setRepairError(null);
    setRepairPreview(null);
    setConfirmApply(false);
    try {
      const payload = await postJson<DriftRepairPreviewResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/repair/preview`,
        {
          runId: compareResult.runId,
          stepId: selectedDifference.candidateStepId ?? selectedDifference.stepId,
          baselineStepId: selectedDifference.stepId,
          ...(repairReason.trim() === '' ? {} : { reason: repairReason.trim() }),
          ...request,
        },
      );
      setRepairPreview(payload);
    } catch (cause) {
      setRepairError(errorMessage(cause));
    } finally {
      setRepairPreviewing(false);
    }
  };

  const applyRepair = async () => {
    if (!compareResult || repairPreview === null || !confirmApply || applyingRepair) {
      return;
    }
    setApplyingRepair(true);
    setRepairError(null);
    setNotice(null);
    try {
      const result = await postJson<DriftRepairApplyResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/repairs`,
        {
          runId: compareResult.runId,
          proposal: repairPreview.proposal,
          ...(repairReviewer.trim() === '' ? {} : { reviewer: repairReviewer.trim() }),
          confirmApply: true,
        },
      );
      setRepaired(result);
      setConfirmApply(false);
      setNotice(
        `Repair applied to ${result.outputId}. The source run project is unchanged; the repaired copy is ready for regeneration.`,
      );
      await loadDetail(selectedBaselineId);
    } catch (cause) {
      setRepairError(errorMessage(cause));
    } finally {
      setApplyingRepair(false);
    }
  };

  const acceptBaseline = async () => {
    if (
      selectedBaselineId === '' ||
      acceptRunId === '' ||
      acceptReviewer.trim() === '' ||
      !confirmReplace ||
      accepting
    ) {
      return;
    }
    setAccepting(true);
    setAcceptError(null);
    setNotice(null);
    try {
      const payload = await postJson<DriftAcceptResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/accept`,
        {
          runId: acceptRunId,
          reviewer: acceptReviewer.trim(),
          ...(acceptNote.trim() === '' ? {} : { note: acceptNote.trim() }),
          confirmReplace: true,
          ...(allowEnvironmentMismatch ? { allowEnvironmentMismatch: true } : {}),
          ...(extraMasks.length > 0 ? { masks: extraMasks } : {}),
        },
      );
      setNotice(
        `Baseline "${selectedBaselineId}" accepted${payload.mismatches.length > 0 ? ' with a recorded environment override' : ''}. The previous baseline is kept for rollback.`,
      );
      setConfirmReplace(false);
      setAllowEnvironmentMismatch(false);
      setExtraMasks([]);
      setCompareResult(null);
      setSelectedStepId('');
      setRepairPreview(null);
      await loadBaselines(selectedBaselineId);
      await loadDetail(selectedBaselineId);
    } catch (cause) {
      setAcceptError(errorMessage(cause));
    } finally {
      setAccepting(false);
    }
  };

  const rollback = async () => {
    if (selectedBaselineId === '' || !confirmRollback || rollingBack) return;
    setRollingBack(true);
    setRollbackError(null);
    setNotice(null);
    try {
      await postJson<DriftRollbackResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/rollback`,
        {
          ...(rollbackReviewer.trim() === '' ? {} : { reviewer: rollbackReviewer.trim() }),
          ...(rollbackNote.trim() === '' ? {} : { note: rollbackNote.trim() }),
          confirmRollback: true,
        },
      );
      setNotice(`Baseline "${selectedBaselineId}" rolled back to the previous version.`);
      setConfirmRollback(false);
      setExtraMasks([]);
      setCompareResult(null);
      setSelectedStepId('');
      setRepairPreview(null);
      await loadBaselines(selectedBaselineId);
      await loadDetail(selectedBaselineId);
    } catch (cause) {
      setRollbackError(errorMessage(cause));
    } finally {
      setRollingBack(false);
    }
  };

  const loadRegenInfo = useCallback(async (runId: string) => {
    setLoadingRegenInfo(true);
    setRegenInfoError(null);
    try {
      const payload = await api<DriftRegenerationResponse>(
        `/api/drift/regenerations/${encodeURIComponent(runId)}`,
      );
      setRegenInfo(payload);
    } catch (cause) {
      setRegenInfoError(errorMessage(cause));
    } finally {
      setLoadingRegenInfo(false);
    }
  }, []);

  const handleRegenEvent = useCallback(
    (event: JobEvent) => {
      if (event.type === 'progress') {
        setRegenProgress(event.progress ?? 0);
        if (event.message) setRegenMessage(event.message);
        return;
      }
      if (event.type === 'log') {
        if (event.message) setRegenMessage(event.message);
        return;
      }
      const status =
        event.status === 'completed'
          ? 'completed'
          : event.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
      setRegenJobStatus(status);
      setRegenProgress(status === 'completed' ? 1 : 0);
      setConfirmRegenerate(false);
      if (status === 'completed' && event.result?.runId) {
        const runId = event.result.runId;
        setRegenRunId(runId);
        setAcceptRunId(runId);
        setRegenError(null);
        setNotice(`Regenerated run ${runId} is ready for review.`);
        void loadRegenInfo(runId);
        void onRunsChanged?.();
      } else {
        setRegenError(event.error ?? 'Regeneration did not complete.');
      }
    },
    [loadRegenInfo, onRunsChanged],
  );

  useJobStream(regenJobId, handleRegenEvent);

  const startRegeneration = async () => {
    if (
      selectedBaselineId === '' ||
      sourceRunId === '' ||
      !confirmRegenerate ||
      regenJobStatus === 'running'
    ) {
      return;
    }
    if (repaired === null && regenStepIds.length === 0) {
      setRegenError('Apply a repair or select at least one changed step before regenerating.');
      return;
    }
    setRegenError(null);
    setRegenInfo(null);
    setRegenInfoError(null);
    setRegenJobStatus('running');
    setRegenProgress(0);
    setRegenMessage('Starting regeneration');
    setNotice(null);
    try {
      const payload = await postJson<DriftRegenerateResponse>(
        `/api/drift/baselines/${encodeURIComponent(selectedBaselineId)}/regenerate`,
        {
          sourceRunId,
          confirmRegenerate: true,
          ...(repaired === null ? {} : { project: repaired.project }),
          ...(regenStepIds.length > 0 ? { stepIds: regenStepIds } : {}),
        },
      );
      setRegenJobId(payload.jobId);
    } catch (cause) {
      setRegenJobStatus('failed');
      setRegenError(errorMessage(cause));
    }
  };

  const cancelRegeneration = async () => {
    if (regenJobId === null) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(regenJobId)}/cancel`, {});
    } catch (cause) {
      setRegenError(errorMessage(cause));
    }
  };

  const toggleRegenStep = (stepId: string) => {
    setRegenStepIds((current) =>
      current.includes(stepId) ? current.filter((entry) => entry !== stepId) : [...current, stepId],
    );
  };

  const selectedBaselineSummary =
    baselines.find((baseline) => baseline.id === selectedBaselineId) ?? detail?.summary ?? null;
  const regenRunning = regenJobStatus === 'running';
  const regeneratePossible =
    selectedBaselineId !== '' &&
    sourceRunId !== '' &&
    confirmRegenerate &&
    !regenRunning &&
    (repaired !== null || regenStepIds.length > 0);
  const acceptRunValid = runs.some((run) => run.id === acceptRunId) || acceptRunId === regenRunId;
  const acceptanceMismatches =
    compareResult !== null && compareResult.runId === acceptRunId ? mismatches : [];

  return (
    <section aria-labelledby="drift-heading" className="grid min-w-0 gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="drift-heading" className="text-xl font-semibold tracking-tight sm:text-2xl">
            Drift workspace
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Keep a demonstration aligned with your application. Compare a fresh run against a
            reviewed baseline, inspect visual and semantic differences, repair affected steps and
            regenerate the video.
          </p>
        </div>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => void loadBaselines(selectedBaselineId)}
        >
          Refresh baselines
        </button>
      </div>

      {notice !== null && (
        <StatusMessage role="status" tone="success">
          {notice}
        </StatusMessage>
      )}
      {baselineError !== null && (
        <StatusMessage role="alert" tone="danger">
          {baselineError}
        </StatusMessage>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.4fr)]">
        <div className="grid min-w-0 gap-6">
          <section aria-labelledby="drift-baselines-heading" className={cardClass}>
            <h3
              id="drift-baselines-heading"
              className="text-sm font-semibold uppercase tracking-wide text-muted"
            >
              Baselines
            </h3>
            {baselinesLoading ? (
              <p role="status" className="text-sm text-muted">
                Loading baselines…
              </p>
            ) : baselines.length === 0 ? (
              <p className="text-sm text-muted">
                No drift baselines yet. Record a completed run you trust, then create a baseline
                from it below.
              </p>
            ) : (
              <label className="grid gap-1.5 text-sm font-medium">
                Active baseline
                <select
                  className={fieldClass}
                  value={selectedBaselineId}
                  onChange={(event) => setSelectedBaselineId(event.target.value)}
                >
                  {baselines.map((baseline) => (
                    <option key={baseline.id} value={baseline.id}>
                      {baseline.id} · {baseline.stepCount} steps · {formatTime(baseline.createdAt)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="grid gap-3 rounded-lg border border-line bg-sunken p-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Create baseline
              </h4>
              <label className="grid gap-1 text-xs text-muted">
                New baseline id
                <input
                  className={fieldClass}
                  value={createBaselineId}
                  placeholder="main"
                  onChange={(event) => setCreateBaselineId(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-xs text-muted">
                Run for new baseline
                <select
                  className={fieldClass}
                  value={createRunId}
                  onChange={(event) => setCreateRunId(event.target.value)}
                  disabled={runs.length === 0}
                >
                  {runs.length === 0 ? <option value="">No runs available</option> : null}
                  {runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      {runLabel(run)}
                    </option>
                  ))}
                </select>
              </label>
              {runs.length === 0 && (
                <p className="text-xs text-muted">
                  Record a demonstration in Studio first. Completed runs appear here.
                </p>
              )}
              <button
                type="button"
                className={primaryButton}
                disabled={creating || createBaselineId.trim() === '' || createRunId === ''}
                onClick={() => void createBaseline()}
              >
                {creating ? 'Creating baseline…' : 'Create baseline'}
              </button>
              {createError !== null && (
                <StatusMessage role="alert" tone="danger">
                  {createError}
                </StatusMessage>
              )}
            </div>
          </section>

          {detailLoading && (
            <p role="status" className="text-sm text-muted">
              Loading baseline details…
            </p>
          )}
          {detailError !== null && (
            <StatusMessage role="alert" tone="danger">
              {detailError}
            </StatusMessage>
          )}

          {detail !== null && selectedBaselineSummary !== null && (
            <section aria-labelledby="drift-detail-heading" className={cardClass}>
              <h3
                id="drift-detail-heading"
                className="text-sm font-semibold uppercase tracking-wide text-muted"
              >
                Baseline “{detail.summary.id}”
              </h3>
              <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted">Created</dt>
                  <dd className="text-secondary">{formatTime(detail.summary.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-muted">Source run</dt>
                  <dd className="break-all font-mono text-secondary">
                    {detail.summary.sourceRunId ?? 'not recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Digest</dt>
                  <dd className="font-mono text-secondary" title={detail.summary.digest}>
                    {shortDigest(detail.summary.digest)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Steps · reviews</dt>
                  <dd className="text-secondary">
                    {detail.summary.stepCount} steps · {detail.summary.reviewCount} review
                    {detail.summary.reviewCount === 1 ? '' : 's'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">App revision</dt>
                  <dd className="break-all text-secondary">
                    {detail.summary.appRevision ?? 'not recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Browser</dt>
                  <dd className="break-all text-secondary">
                    {detail.summary.browserVersion ?? 'not recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Presentation</dt>
                  <dd className="text-secondary">
                    {detail.summary.presentation
                      ? `${detail.summary.presentation.width}×${detail.summary.presentation.height} · ${detail.summary.presentation.fps} fps · ${detail.summary.presentation.theme}`
                      : 'not recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Masked frame area</dt>
                  <dd className="text-secondary">
                    {(detail.summary.maskedAreaRatio * 100).toFixed(2)}%
                  </dd>
                </div>
              </dl>

              <div className="grid gap-1.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Reviewed baseline masks
                </h4>
                {detail.baseline.masks.length === 0 ? (
                  <p className="text-xs text-muted">No masks are stored in this baseline.</p>
                ) : (
                  <ul className="grid gap-1 text-xs">
                    {detail.baseline.masks.map((mask) => (
                      <li key={mask.id} className="rounded border border-line px-2 py-1">
                        <span className="font-mono">{mask.id}</span> · {mask.reason} · x={mask.x} y=
                        {mask.y} · {mask.width}×{mask.height}{' '}
                        {mask.unit === 'ratio' ? '(ratio)' : 'px'}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid gap-1.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Baseline history
                </h4>
                {detail.history.length === 0 ? (
                  <p className="text-xs text-muted">No reviewed acceptances or rollbacks yet.</p>
                ) : (
                  <ol className="grid gap-1.5 text-xs">
                    {[...detail.history].reverse().map((review, index) => (
                      <li
                        key={`${review.reviewedAt}-${index}`}
                        className="grid gap-0.5 rounded border border-line px-2 py-1.5"
                      >
                        <span className="font-medium text-secondary">
                          {review.action === 'accept' ? 'Accepted' : 'Rolled back'} by{' '}
                          {review.reviewer || 'unspecified'} · {formatTime(review.reviewedAt)}
                        </span>
                        {review.note && <span className="text-muted">“{review.note}”</span>}
                        <span className="font-mono text-muted">
                          {shortDigest(review.previousDigest)} → {shortDigest(review.newDigest)}
                          {review.comparison ? ` · ${review.comparison.classification}` : ''}
                          {review.environmentOverrideUsed ? ' · environment override' : ''}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <div className="grid gap-1.5">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Repair history
                </h4>
                {detail.repairs.length === 0 ? (
                  <p className="text-xs text-muted">
                    No repair copies have been applied for this baseline.
                  </p>
                ) : (
                  <ul className="grid gap-1.5 text-xs">
                    {detail.repairs.map((entry) => (
                      <li
                        key={entry.outputId}
                        className="grid gap-0.5 rounded border border-line px-2 py-1.5"
                      >
                        <span className="break-all font-mono text-secondary">
                          {entry.outputId} · {entry.projectName ?? 'repaired project'}
                        </span>
                        {entry.repairs.map((repair, index) => (
                          <span key={`${repair.appliedAt}-${index}`} className="text-muted">
                            step {repair.stepId} · {repair.reason} ·{' '}
                            {repair.reviewer ?? 'unspecified reviewer'} ·{' '}
                            {formatTime(repair.appliedAt)}
                          </span>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid gap-3 rounded-lg border border-line bg-sunken p-3">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Review and accept a new baseline
                </h4>
                <label className="grid gap-1 text-xs text-muted">
                  Run to accept as new baseline
                  <select
                    className={fieldClass}
                    value={acceptRunId}
                    onChange={(event) => setAcceptRunId(event.target.value)}
                  >
                    {!acceptRunValid && <option value="">Select a run</option>}
                    {runs.map((run) => (
                      <option key={run.id} value={run.id}>
                        {runLabel(run)}
                      </option>
                    ))}
                    {regenRunId !== null && !runs.some((run) => run.id === regenRunId) && (
                      <option value={regenRunId}>{regenRunId} · regenerated</option>
                    )}
                  </select>
                </label>
                <label className="grid gap-1 text-xs text-muted">
                  Reviewer
                  <input
                    className={fieldClass}
                    value={acceptReviewer}
                    placeholder="Your name"
                    onChange={(event) => setAcceptReviewer(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-xs text-muted">
                  Review note (optional)
                  <input
                    className={fieldClass}
                    value={acceptNote}
                    onChange={(event) => setAcceptNote(event.target.value)}
                  />
                </label>
                {acceptanceMismatches.length > 0 && (
                  <div className="grid gap-1.5 rounded border border-warning-border bg-warning-soft px-2.5 py-2 text-xs text-warning">
                    <p>
                      Environment mismatch on this candidate run:{' '}
                      {acceptanceMismatches.map((mismatch) => mismatch.field).join(', ')}. Re-run in
                      the baseline environment, or explicitly override and record it in history.
                    </p>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={allowEnvironmentMismatch}
                        onChange={(event) => setAllowEnvironmentMismatch(event.target.checked)}
                      />
                      <span>Override the environment mismatch and record it in the review</span>
                    </label>
                  </div>
                )}
                <label className="flex items-start gap-2 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(event) => setConfirmReplace(event.target.checked)}
                  />
                  <span>
                    Confirm replacing the baseline. The previous baseline stays available for
                    rollback.
                  </span>
                </label>
                <button
                  type="button"
                  className={primaryButton}
                  disabled={
                    accepting || !acceptRunValid || acceptReviewer.trim() === '' || !confirmReplace
                  }
                  onClick={() => void acceptBaseline()}
                >
                  {accepting ? 'Accepting baseline…' : 'Accept baseline'}
                </button>
                {acceptError !== null && (
                  <StatusMessage role="alert" tone="danger">
                    {acceptError}
                  </StatusMessage>
                )}
              </div>

              <div className="grid gap-3 rounded-lg border border-line bg-sunken p-3">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Roll back baseline
                </h4>
                {detail.canRollback ? (
                  <>
                    <label className="grid gap-1 text-xs text-muted">
                      Rollback reviewer (optional)
                      <input
                        className={fieldClass}
                        value={rollbackReviewer}
                        onChange={(event) => setRollbackReviewer(event.target.value)}
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-muted">
                      Rollback note (optional)
                      <input
                        className={fieldClass}
                        value={rollbackNote}
                        onChange={(event) => setRollbackNote(event.target.value)}
                      />
                    </label>
                    <label className="flex items-start gap-2 text-xs text-secondary">
                      <input
                        type="checkbox"
                        checked={confirmRollback}
                        onChange={(event) => setConfirmRollback(event.target.checked)}
                      />
                      <span>Confirm rolling back to the previous baseline</span>
                    </label>
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={rollingBack || !confirmRollback}
                      onClick={() => void rollback()}
                    >
                      {rollingBack ? 'Rolling back…' : 'Roll back baseline'}
                    </button>
                  </>
                ) : (
                  <p className="text-xs text-muted">
                    No previous baseline backup is available to roll back to.
                  </p>
                )}
                {rollbackError !== null && (
                  <StatusMessage role="alert" tone="danger">
                    {rollbackError}
                  </StatusMessage>
                )}
              </div>
            </section>
          )}
        </div>

        <div className="grid min-w-0 gap-6">
          <section aria-labelledby="drift-compare-heading" className={cardClass}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3
                  id="drift-compare-heading"
                  className="text-sm font-semibold uppercase tracking-wide text-muted"
                >
                  Compare current run
                </h3>
                <p className="mt-1 text-xs text-muted">
                  Record a fresh run of the changed application in Studio, then compare it with the
                  selected baseline.
                </p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <label className="grid gap-1 text-xs text-muted">
                Candidate run
                <select
                  className={fieldClass}
                  value={candidateRunId}
                  onChange={(event) => setCandidateRunId(event.target.value)}
                  disabled={runs.length === 0}
                >
                  {runs.length === 0 ? <option value="">No runs available</option> : null}
                  {runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      {runLabel(run)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={primaryButton}
                disabled={comparing || selectedBaselineId === '' || candidateRunId === ''}
                onClick={() => void runCompare()}
              >
                {comparing ? 'Comparing…' : 'Compare current run'}
              </button>
            </div>

            <div className="grid gap-3 rounded-lg border border-line bg-sunken p-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Reviewed masks
              </h4>
              <p className="text-xs text-muted">
                Masks hide volatile regions such as clocks and live counters. Reviewed masks may
                hide at most 20% of a frame; critical target regions must not be masked to conceal a
                failure.
              </p>
              {extraMasks.length > 0 && (
                <ul className="grid gap-1 text-xs">
                  {extraMasks.map((mask) => (
                    <li
                      key={mask.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-line px-2 py-1"
                    >
                      <span>
                        <span className="font-mono">{mask.id}</span> · {mask.reason} · x={mask.x} y=
                        {mask.y} · {mask.width}×{mask.height}{' '}
                        {mask.unit === 'ratio' ? '(ratio)' : 'px'}
                      </span>
                      <button
                        type="button"
                        className={smallButton}
                        aria-label={`Remove mask ${mask.id}`}
                        onClick={() =>
                          setExtraMasks((current) =>
                            current.filter((entry) => entry.id !== mask.id),
                          )
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask id
                  <input
                    className={smallFieldClass}
                    value={maskId}
                    placeholder="clock"
                    onChange={(event) => setMaskId(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted sm:col-span-3">
                  Mask reason
                  <input
                    className={smallFieldClass}
                    value={maskReason}
                    placeholder="Live clock"
                    onChange={(event) => setMaskReason(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask x
                  <input
                    className={smallFieldClass}
                    value={maskX}
                    inputMode="decimal"
                    onChange={(event) => setMaskX(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask y
                  <input
                    className={smallFieldClass}
                    value={maskY}
                    inputMode="decimal"
                    onChange={(event) => setMaskY(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask width
                  <input
                    className={smallFieldClass}
                    value={maskWidth}
                    inputMode="decimal"
                    onChange={(event) => setMaskWidth(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask height
                  <input
                    className={smallFieldClass}
                    value={maskHeight}
                    inputMode="decimal"
                    onChange={(event) => setMaskHeight(event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-[11px] text-muted">
                  Mask unit
                  <select
                    className={smallFieldClass}
                    value={maskUnit}
                    onChange={(event) => setMaskUnit(event.target.value as 'px' | 'ratio')}
                  >
                    <option value="px">Pixels</option>
                    <option value="ratio">Ratio (0..1)</option>
                  </select>
                </label>
                <div className="flex items-end sm:col-span-3">
                  <button type="button" className={secondaryButton} onClick={addMask}>
                    Add mask
                  </button>
                </div>
              </div>
              {maskError !== null && (
                <StatusMessage role="alert" tone="danger">
                  {maskError}
                </StatusMessage>
              )}
            </div>

            {compareError !== null && (
              <StatusMessage role="alert" tone="danger">
                {compareError}
              </StatusMessage>
            )}

            {compareResult !== null && (
              <div className="grid min-w-0 gap-4">
                <div className="grid gap-2 rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold text-strong">Comparison result</h4>
                    <span className={badgeClass}>
                      {compareResult.comparison.ok ? 'aligned' : 'needs review'}
                    </span>
                    <span className="rounded-full border border-line px-2 py-0.5 text-xs text-secondary">
                      {compareResult.comparison.classification} · {compareResult.comparison.code}
                    </span>
                  </div>
                  <p className="text-xs text-muted">
                    Run <span className="font-mono">{compareResult.runId}</span> ·{' '}
                    {compareResult.comparison.summary.stepsCompared} steps compared ·{' '}
                    {compareResult.comparison.summary.passed} passed ·{' '}
                    {compareResult.comparison.summary.cosmetic} cosmetic ·{' '}
                    {compareResult.comparison.summary.targetLoss} target loss ·{' '}
                    {compareResult.comparison.summary.wrongOutcome} wrong outcome ·{' '}
                    {compareResult.comparison.summary.environmental} environmental ·{' '}
                    {compareResult.comparison.summary.missingSteps} missing ·{' '}
                    {compareResult.comparison.summary.addedSteps} added
                  </p>
                  {compareResult.comparison.reasons.length > 0 && (
                    <ul className="list-disc pl-4 text-xs text-secondary">
                      {compareResult.comparison.reasons.map((reason, index) => (
                        <li key={`${reason.code}-${index}`}>
                          <span className="font-mono">{reason.code}</span> · {reason.message}
                        </li>
                      ))}
                    </ul>
                  )}
                  {mismatches.length > 0 && (
                    <div className="grid gap-1 rounded border border-warning-border bg-warning-soft px-2.5 py-2 text-xs text-warning">
                      <p className="font-medium">Environment mismatches</p>
                      <ul className="grid gap-1">
                        {mismatches.map((mismatch) => (
                          <li key={mismatch.field}>
                            <span className="font-mono">{mismatch.field}</span>: {mismatch.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {compareResult.comparison.alignment.missingSteps.length > 0 && (
                    <p className="text-xs text-secondary">
                      Missing steps:{' '}
                      {compareResult.comparison.alignment.missingSteps
                        .map((step) => `${step.stepId} (${step.label})`)
                        .join(', ')}
                    </p>
                  )}
                  {compareResult.comparison.alignment.addedSteps.length > 0 && (
                    <p className="text-xs text-secondary">
                      Added steps:{' '}
                      {compareResult.comparison.alignment.addedSteps
                        .map((step) => `${step.stepId} (${step.label})`)
                        .join(', ')}
                    </p>
                  )}
                  {compareResult.comparison.alignment.renamedStepIds.length > 0 && (
                    <p className="text-xs text-secondary">
                      Renamed step ids:{' '}
                      {compareResult.comparison.alignment.renamedStepIds
                        .map((entry) => `${entry.baselineStepId} → ${entry.candidateStepId}`)
                        .join(', ')}
                    </p>
                  )}
                </div>

                <div className="grid gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Changed steps
                  </h4>
                  {changedChanges.length === 0 ? (
                    <p className="text-xs text-muted">
                      No changed steps. The candidate run aligns with the baseline.
                    </p>
                  ) : null}
                  <ul className="grid gap-1.5">
                    {changes.map((difference) => {
                      const isChanged =
                        difference.classification !== 'pass' || difference.candidateStepId === null;
                      return (
                        <li key={difference.stepId}>
                          <button
                            type="button"
                            aria-pressed={selectedStepId === difference.stepId}
                            aria-label={`Inspect step ${difference.stepId}: ${difference.label}`}
                            className={`flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs ${
                              selectedStepId === difference.stepId
                                ? 'border-selected bg-selected/10'
                                : 'border-line hover:border-line-hover'
                            }`}
                            onClick={() => {
                              setSelectedStepId(difference.stepId);
                              setRepairPreview(null);
                              setRepairError(null);
                              setConfirmApply(false);
                            }}
                          >
                            <span className="min-w-0 break-words font-medium text-secondary">
                              {difference.index + 1}. {difference.label}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 ${
                                isChanged
                                  ? 'border-warning-border bg-warning-soft text-warning'
                                  : 'border-line text-muted'
                              }`}
                            >
                              {isChanged ? difference.classification : 'pass'}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                {selectedDifference !== null && (
                  <div className="grid min-w-0 gap-4 rounded-lg border border-line p-3">
                    <StepReview
                      difference={selectedDifference}
                      visual={selectedVisual}
                      onMaskRegion={(index) => {
                        if (selectedVisual !== null)
                          maskRegion(selectedDifference.stepId, selectedVisual, index);
                      }}
                    />

                    <CandidateRepairPanel
                      key={`${selectedBaselineId}:${compareResult.runId}:${selectedDifference.stepId}:${selectedDifference.candidateStepId ?? ''}`}
                      baselineId={selectedBaselineId}
                      runId={compareResult.runId}
                      stepId={selectedDifference.candidateStepId ?? selectedDifference.stepId}
                      baselineStepId={selectedDifference.stepId}
                      repairs={detail?.repairs ?? []}
                      onApplied={async (result) => {
                        setRepaired(result);
                        await loadDetail(selectedBaselineId);
                      }}
                      onUndone={async (result) => {
                        setRepaired((current) =>
                          current !== null && current.outputId === result.outputId
                            ? {
                                ...current,
                                project: result.project,
                                projectName: result.projectName,
                              }
                            : current,
                        );
                        await loadDetail(selectedBaselineId);
                      }}
                    />

                    <div className="grid gap-3 rounded-lg border border-line bg-sunken p-3">
                      <div className="grid gap-1">
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                          Repair affected step
                        </h4>
                        <p className="text-xs text-muted">
                          Propose a replacement target or URL, inspect the project diff, then
                          confirm applying a repaired copy. The source run project is never
                          overwritten.
                        </p>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="grid gap-1 text-xs text-muted">
                          Repair strategy
                          <select
                            className={fieldClass}
                            value={repairStrategy}
                            onChange={(event) => {
                              setRepairStrategy(
                                event.target.value as
                                  'role' | 'label' | 'heading' | 'css' | 'text' | 'testId' | 'url',
                              );
                              setRepairPreview(null);
                              setConfirmApply(false);
                            }}
                          >
                            <option value="role">Accessible role and name</option>
                            <option value="label">Label</option>
                            <option value="heading">Heading</option>
                            <option value="css">CSS selector</option>
                            <option value="text">Text</option>
                            <option value="testId">Test id</option>
                            <option value="url">Navigate URL</option>
                          </select>
                        </label>
                        {repairStrategy === 'role' && (
                          <>
                            <label className="grid gap-1 text-xs text-muted">
                              Replacement role
                              <input
                                className={fieldClass}
                                value={repairRole}
                                onChange={(event) => setRepairRole(event.target.value)}
                              />
                            </label>
                            <label className="grid gap-1 text-xs text-muted">
                              Replacement accessible name
                              <input
                                className={fieldClass}
                                value={repairName}
                                onChange={(event) => setRepairName(event.target.value)}
                              />
                            </label>
                          </>
                        )}
                        {repairStrategy === 'label' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement label name
                            <input
                              className={fieldClass}
                              value={repairLabel}
                              onChange={(event) => setRepairLabel(event.target.value)}
                            />
                          </label>
                        )}
                        {repairStrategy === 'heading' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement heading name
                            <input
                              className={fieldClass}
                              value={repairHeading}
                              onChange={(event) => setRepairHeading(event.target.value)}
                            />
                          </label>
                        )}
                        {repairStrategy === 'css' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement CSS selector
                            <input
                              className={fieldClass}
                              value={repairSelector}
                              onChange={(event) => setRepairSelector(event.target.value)}
                            />
                          </label>
                        )}
                        {repairStrategy === 'text' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement text
                            <input
                              className={fieldClass}
                              value={repairText}
                              onChange={(event) => setRepairText(event.target.value)}
                            />
                          </label>
                        )}
                        {repairStrategy === 'testId' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement test id
                            <input
                              className={fieldClass}
                              value={repairTestId}
                              onChange={(event) => setRepairTestId(event.target.value)}
                            />
                          </label>
                        )}
                        {repairStrategy === 'url' && (
                          <label className="grid gap-1 text-xs text-muted">
                            Replacement URL
                            <input
                              className={fieldClass}
                              value={repairUrl}
                              onChange={(event) => setRepairUrl(event.target.value)}
                            />
                          </label>
                        )}
                        <label className="grid gap-1 text-xs text-muted sm:col-span-2">
                          Repair reason
                          <input
                            className={fieldClass}
                            value={repairReason}
                            onChange={(event) => setRepairReason(event.target.value)}
                          />
                        </label>
                        <label className="grid gap-1 text-xs text-muted">
                          Repair reviewer (optional)
                          <input
                            className={fieldClass}
                            value={repairReviewer}
                            onChange={(event) => setRepairReviewer(event.target.value)}
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className={secondaryButton}
                          disabled={repairPreviewing || applyingRepair}
                          onClick={() => void previewRepair()}
                        >
                          {repairPreviewing ? 'Building repair preview…' : 'Preview repair'}
                        </button>
                      </div>
                      {repairError !== null && (
                        <StatusMessage role="alert" tone="danger">
                          {repairError}
                        </StatusMessage>
                      )}
                      {repairPreview !== null && (
                        <div className="grid gap-2">
                          <h5 className="text-xs font-semibold uppercase tracking-wide text-muted">
                            Project change preview
                          </h5>
                          <pre
                            aria-label="Repair project diff"
                            className="max-h-64 overflow-auto rounded-md border border-line bg-canvas p-2.5 font-mono text-xs text-secondary"
                          >
                            {repairPreview.proposal.unifiedDiff}
                          </pre>
                          <ul className="grid gap-1 text-xs text-muted">
                            {repairPreview.proposal.changes.map((change, index) => (
                              <li key={`${change.field}-${index}`}>
                                Step{' '}
                                <span className="font-mono">{repairPreview.proposal.stepId}</span>{' '}
                                field <span className="font-mono">{change.field}</span>: change{' '}
                                {JSON.stringify(change.before)} → {JSON.stringify(change.after)}
                              </li>
                            ))}
                          </ul>
                          <label className="flex items-start gap-2 text-xs text-secondary">
                            <input
                              type="checkbox"
                              checked={confirmApply}
                              onChange={(event) => setConfirmApply(event.target.checked)}
                            />
                            <span>Confirm applying this repair copy</span>
                          </label>
                          <div>
                            <button
                              type="button"
                              className={primaryButton}
                              disabled={!confirmApply || applyingRepair}
                              onClick={() => void applyRepair()}
                            >
                              {applyingRepair ? 'Applying repair…' : 'Apply repair'}
                            </button>
                          </div>
                        </div>
                      )}
                      {repaired !== null && (
                        <StatusMessage role="status" tone="success">
                          Applied repair {repaired.outputId} to project “{repaired.projectName}”.
                          The source run project was not changed; regenerate the video below.
                        </StatusMessage>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <section aria-labelledby="drift-regenerate-heading" className={cardClass}>
            <div className="grid gap-1">
              <h3
                id="drift-regenerate-heading"
                className="text-sm font-semibold uppercase tracking-wide text-muted"
              >
                Regenerate video
              </h3>
              <p className="text-xs text-muted">
                Record only the affected scenes and reuse unchanged source frames when dependencies
                are proven safe; uncertain cases fall back to a full replay.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs text-muted">
                Source run for regeneration
                <select
                  className={fieldClass}
                  value={sourceRunId}
                  onChange={(event) => setSourceRunId(event.target.value)}
                  disabled={runs.length === 0}
                >
                  {runs.length === 0 ? <option value="">No runs available</option> : null}
                  {runs.map((run) => (
                    <option key={run.id} value={run.id}>
                      {runLabel(run)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid content-end gap-1 text-xs text-muted">
                <span>Target project</span>
                <span className="break-words text-secondary">
                  {repaired !== null
                    ? `Repaired copy “${repaired.projectName}” (${repaired.outputId})`
                    : 'Source run project with the selected changed steps'}
                </span>
              </div>
            </div>

            {repaired === null && changedChanges.length > 0 && (
              <fieldset className="grid gap-1.5 rounded-md border border-line px-2.5 py-2">
                <legend className="px-1 text-xs font-medium text-muted">
                  Changed steps to regenerate
                </legend>
                {changedChanges.map((difference) => {
                  const stepId = difference.candidateStepId ?? difference.stepId;
                  return (
                    <label
                      key={difference.stepId}
                      className="flex items-start gap-2 text-xs text-secondary"
                    >
                      <input
                        type="checkbox"
                        checked={regenStepIds.includes(stepId)}
                        onChange={() => toggleRegenStep(stepId)}
                      />
                      <span>
                        <span className="font-mono">{stepId}</span> · {difference.label}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            {repaired === null && changedChanges.length === 0 && (
              <p className="text-xs text-muted">
                Apply a repair above or compare a changed run to identify which steps to regenerate.
              </p>
            )}

            <label className="flex items-start gap-2 text-xs text-secondary">
              <input
                type="checkbox"
                checked={confirmRegenerate}
                onChange={(event) => setConfirmRegenerate(event.target.checked)}
              />
              <span>Confirm regenerate video</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={primaryButton}
                disabled={!regeneratePossible}
                onClick={() => void startRegeneration()}
              >
                {regenRunning ? 'Regenerating video…' : 'Regenerate video'}
              </button>
              {regenRunning && regenJobId !== null && (
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => void cancelRegeneration()}
                >
                  Cancel regeneration
                </button>
              )}
            </div>

            {regenJobStatus !== 'idle' && (
              <div className="grid gap-2 rounded-md border border-line px-2.5 py-2 text-xs">
                <p role="status" className="text-secondary">
                  Regeneration · {regenJobStatus}
                  {regenMessage !== '' ? ` — ${regenMessage}` : ''}
                </p>
                {regenRunning && (
                  <div
                    role="progressbar"
                    aria-label="regeneration progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(regenProgress * 100)}
                    className="h-1.5 overflow-hidden rounded-full bg-track"
                  >
                    <div
                      className="h-full bg-accent"
                      style={{ width: `${Math.round(regenProgress * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            )}
            {regenError !== null && (
              <StatusMessage role="alert" tone="danger">
                {regenError}
              </StatusMessage>
            )}
            {regenInfoError !== null && (
              <StatusMessage role="alert" tone="danger">
                {regenInfoError}
              </StatusMessage>
            )}
            {loadingRegenInfo && (
              <p role="status" className="text-xs text-muted">
                Loading regeneration details…
              </p>
            )}

            {regenInfo !== null && (
              <div className="grid min-w-0 gap-3 rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-strong">Regenerated output</h4>
                  <span className={badgeClass}>
                    {regenInfo.regeneration.mode === 'selective'
                      ? 'selective scene regeneration'
                      : 'full replay fallback'}
                  </span>
                </div>
                <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-muted">Run</dt>
                    <dd className="break-all font-mono text-secondary">
                      {regenInfo.regeneration.runId}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Project</dt>
                    <dd className="break-words text-secondary">
                      {regenInfo.regeneration.projectName ?? 'not recorded'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Reused scenes</dt>
                    <dd className="break-words text-secondary">
                      {regenInfo.regeneration.reusedSceneIds.length > 0
                        ? regenInfo.regeneration.reusedSceneIds.join(', ')
                        : 'none'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Recaptured scenes</dt>
                    <dd className="break-words text-secondary">
                      {regenInfo.regeneration.recapturedSceneIds.length > 0
                        ? regenInfo.regeneration.recapturedSceneIds.join(', ')
                        : 'none'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Frames · duration</dt>
                    <dd className="text-secondary">
                      {regenInfo.regeneration.frames} frames ·{' '}
                      {regenInfo.regeneration.durationMs === null
                        ? 'unknown duration'
                        : `${(regenInfo.regeneration.durationMs / 1000).toFixed(1)}s`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Timings</dt>
                    <dd className="text-secondary">
                      total {Math.round(regenInfo.regeneration.timings.totalMs)} ms · capture{' '}
                      {Math.round(regenInfo.regeneration.timings.captureMs)} ms · export{' '}
                      {Math.round(regenInfo.regeneration.timings.exportMs)} ms
                    </dd>
                  </div>
                </dl>
                {regenInfo.regeneration.fallbackReason !== null && (
                  <p className="text-xs text-warning">
                    Fallback reason: {regenInfo.regeneration.fallbackReason}
                  </p>
                )}
                {regenInfo.regeneration.videoUrl !== null ? (
                  <video
                    controls
                    preload="metadata"
                    src={regenInfo.regeneration.videoUrl}
                    aria-label="Regenerated video"
                    className="w-full rounded-md border border-line bg-sunken"
                  />
                ) : (
                  <p className="text-xs text-muted">No video URL was recorded for this output.</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={comparing}
                    onClick={() => {
                      setCandidateRunId(regenInfo.regeneration.runId);
                      void runCompare(regenInfo.regeneration.runId);
                    }}
                  >
                    Compare regenerated output
                  </button>
                  <span className="text-xs text-muted">
                    Review the output, then accept the new baseline with this run to make it the
                    current reference.
                  </span>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}

function StepReview({
  difference,
  visual,
  onMaskRegion,
}: {
  difference: StepDifference;
  visual: DriftStepVisual | null;
  onMaskRegion: (index: number) => void;
}) {
  const targetChanged =
    difference.baselineTargetIdentity !== difference.candidateTargetIdentity ||
    (difference.candidateStepId !== null && difference.candidateStepId !== difference.stepId);
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-strong">
          Step {difference.index + 1}: {difference.label}
        </h4>
        <span className={badgeClass}>{difference.classification}</span>
        <span className="font-mono text-xs text-muted">{difference.code}</span>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid gap-1 rounded-md border border-line px-2.5 py-2 text-xs">
          <h5 className="font-semibold uppercase tracking-wide text-muted">
            Semantic target differences
          </h5>
          <p className="text-secondary">
            Action <span className="font-mono">{difference.action}</span>
            {difference.candidateStepId !== null && difference.candidateStepId !== difference.stepId
              ? ` · candidate step id ${difference.candidateStepId}`
              : ''}
          </p>
          <p className="break-all font-mono text-muted">
            Baseline target: {shortDigest(difference.baselineTargetIdentity)}
          </p>
          <p className="break-all font-mono text-muted">
            Candidate target: {shortDigest(difference.candidateTargetIdentity)}
          </p>
          <p className={targetChanged ? 'text-warning' : 'text-muted'}>
            {targetChanged
              ? 'The step target identity changed or the step was renamed.'
              : 'The target identity is unchanged.'}
          </p>
        </div>

        <div className="grid gap-1 rounded-md border border-line px-2.5 py-2 text-xs">
          <h5 className="font-semibold uppercase tracking-wide text-muted">
            Objective differences
          </h5>
          <p className="text-secondary">
            Baseline outcome:{' '}
            <span className="font-mono">
              {difference.baselineOutcome
                ? `${difference.baselineOutcome.status}${difference.baselineOutcome.code ? ` · ${difference.baselineOutcome.code}` : ''}`
                : 'none recorded'}
            </span>
          </p>
          <p className="text-secondary">
            Candidate outcome:{' '}
            <span className="font-mono">
              {difference.outcome
                ? `${difference.outcome.status}${difference.outcome.code ? ` · ${difference.outcome.code}` : ''}`
                : 'none recorded'}
            </span>
          </p>
          {difference.outcome?.expected !== undefined && (
            <p className="break-words text-muted">Expected: {difference.outcome.expected}</p>
          )}
          {difference.outcome?.actual !== undefined && (
            <p className="break-words text-muted">Actual: {difference.outcome.actual}</p>
          )}
          {difference.outcome?.reason !== undefined && (
            <p className="break-words text-muted">Reason: {difference.outcome.reason}</p>
          )}
          {difference.reasons.length > 0 && (
            <ul className="grid gap-0.5 text-muted">
              {difference.reasons.map((reason, index) => (
                <li key={`${reason.code}-${index}`}>
                  <span className="font-mono">{reason.code}</span> · {reason.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {visual !== null ? (
        <DriftVisualCompare
          key={difference.stepId}
          stepId={difference.stepId}
          visual={visual}
          onMaskRegion={(region) => onMaskRegion(region.index)}
        />
      ) : (
        <p className="text-xs text-muted">No visual data is available for this step.</p>
      )}
    </div>
  );
}
