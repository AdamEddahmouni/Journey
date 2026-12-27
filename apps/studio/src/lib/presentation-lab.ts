import type {
  DiagnosticEvidenceValue,
  PresentationDiagnosticView,
  PresentationDiagnosticsReportView,
  PresentationVariantInfo,
} from '@shared/types';

/** How the diagnostics result must be presented: clean, findings, or partial. */
export interface EvaluationBanner {
  evaluation: 'complete' | 'partial';
  tone: 'clean' | 'findings' | 'partial';
  title: string;
  detail: string;
}

function checkList(report: PresentationDiagnosticsReportView): string {
  const names = report.notEvaluated.map((entry) => entry.check);
  return names.length === 0 ? 'no evidence' : names.join(', ');
}

/**
 * A partial evaluation is never shown as a clean result. Zero findings only
 * reads as clean when the analyzer evaluated every check with real evidence.
 */
export function evaluationBanner(report: PresentationDiagnosticsReportView): EvaluationBanner {
  const { summary, notEvaluated } = report;
  if (report.evaluationStatus === 'partial') {
    const skipped = notEvaluated.length;
    const missing = `${skipped} check${skipped === 1 ? '' : 's'} could not be evaluated (${checkList(report)})`;
    return {
      evaluation: 'partial',
      tone: 'partial',
      title: 'Partially evaluated — not a clean result',
      detail:
        summary.total === 0
          ? `0 findings reported, but ${missing}. Add the missing evidence before treating this run as clean.`
          : `${summary.total} finding${summary.total === 1 ? '' : 's'} reported, and ${missing}.`,
    };
  }
  if (summary.total === 0) {
    return {
      evaluation: 'complete',
      tone: 'clean',
      title: 'Fully evaluated — no findings',
      detail: `${report.evaluatedChecks.length} checks ran against the stored timeline and frames.`,
    };
  }
  return {
    evaluation: 'complete',
    tone: 'findings',
    title: `Fully evaluated — ${summary.total} finding${summary.total === 1 ? '' : 's'}`,
    detail: `${summary.errors} error, ${summary.warnings} warning, ${summary.infos} info · ${summary.deterministicDefects} deterministic, ${summary.heuristicRecommendations} heuristic.`,
  };
}

export function formatTimestamp(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return 'time unknown';
  return `${(ms / 1000).toFixed(2)} s (${Math.round(ms)} ms)`;
}

export function formatEvidenceValue(value: DiagnosticEvidenceValue): string {
  if (value === null) return '—';
  if (Array.isArray(value)) {
    return value.map((entry) => formatEvidenceValue(entry)).join(', ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Evidence rows in stable key order; every evidence value stays visible. */
export function evidenceEntries(
  evidence: PresentationDiagnosticView['evidence'],
): Array<{ key: string; value: string }> {
  return Object.entries(evidence).map(([key, value]) => ({
    key,
    value: formatEvidenceValue(value),
  }));
}

export function variantSettingRows(variant: PresentationVariantInfo): Array<{
  label: string;
  value: string;
}> {
  return [
    {
      label: 'Output',
      value: `${variant.exportOptions.stage.width}×${variant.exportOptions.stage.height}`,
    },
    { label: 'Frame rate', value: `${variant.exportOptions.fps} fps` },
    { label: 'Theme', value: variant.exportOptions.theme },
    { label: 'Motion', value: variant.exportOptions.motion },
    { label: 'Pace', value: variant.exportOptions.pace },
    { label: 'Format', value: variant.exportOptions.format.toUpperCase() },
    { label: 'Quality', value: variant.exportOptions.quality },
  ];
}

/** One-line settings summary for the comparison table. */
export function variantSummary(variant: PresentationVariantInfo): string {
  const options = variant.exportOptions;
  return `${options.stage.width}×${options.stage.height} · ${options.fps} fps · ${options.theme} · ${options.quality} · pace ${options.pace}`;
}

/**
 * Recapture guidance for a variant. Exporting any variant re-renders stored
 * frames, but a portrait stage fitted from a landscape capture is not readable;
 * that needs a portrait-viewport capture and reframing, which does not exist.
 */
export function recaptureGuidance(variant: PresentationVariantInfo): {
  portrait: boolean;
  tone: 'info' | 'warning';
  text: string;
} {
  const portrait =
    variant.direction.framing === 'portrait' ||
    variant.exportOptions.stage.height > variant.exportOptions.stage.width;
  if (portrait) {
    return {
      portrait: true,
      tone: 'warning',
      text: 'Export without recapture is possible — the variant re-renders the stored frames. Readable portrait is not supported for landscape captures: the page is fitted into a 1080×1920 stage and visual review rated the result unreadable. A readable portrait film needs a portrait-viewport capture and reframing, which Journey does not provide yet.',
    };
  }
  return {
    portrait: false,
    tone: 'info',
    text: 'Recapture required: No — the variant re-renders the stored frames.',
  };
}
