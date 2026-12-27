import type { JobResult } from '@shared/types';
import type { DiagnosticsView } from '@/lib/diagnostics';
import { DiagnosticsPanel } from './DiagnosticsPanel';

const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The produced demonstration. A GIF is an image, not a video stream, so it is
 * rendered as an image; everything else uses the native player. Metadata and
 * the re-export actions always describe the run being shown, not the last job.
 * A draft preview re-renders stored frames without opening a browser.
 */
export function VideoPanel({
  videoUrl,
  videoFormat,
  previewUrl,
  previewFormat,
  meta,
  previewMeta,
  diagnostics,
  reExportRunId,
  busy,
  onReExport,
  onPreviewDraft,
}: {
  videoUrl?: string | null;
  videoFormat: 'mp4' | 'webm' | 'gif';
  previewUrl?: string | null;
  previewFormat?: 'mp4' | 'webm' | 'gif';
  meta: Pick<JobResult, 'durationMs' | 'output' | 'quality' | 'cacheHit'> | null;
  previewMeta?: Pick<JobResult, 'durationMs' | 'output' | 'quality' | 'cacheHit'> | null;
  diagnostics?: DiagnosticsView | null;
  reExportRunId: string | null;
  busy?: boolean;
  onReExport: (runId: string) => void;
  onPreviewDraft?: (runId: string) => void;
}) {
  const previewKind = previewFormat ?? videoFormat;
  return (
    <section
      aria-labelledby="video-heading"
      className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="video-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Demonstration video
        </h2>
        {reExportRunId && (
          <div className="flex flex-wrap items-center gap-2">
            {onPreviewDraft && (
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                title="Re-render stored frames at draft quality without opening a browser"
                onClick={() => onPreviewDraft(reExportRunId)}
              >
                Draft preview
              </button>
            )}
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              title="Re-render stored frames with the current theme, pace and format"
              onClick={() => onReExport(reExportRunId)}
            >
              Re-export with current theme
            </button>
          </div>
        )}
      </div>
      {videoUrl &&
        (videoFormat === 'gif' ? (
          <img
            className="w-full rounded-lg border border-neutral-800"
            src={videoUrl}
            alt="Demonstration GIF"
          />
        ) : (
          <video
            aria-label="Demonstration video"
            className="w-full rounded-lg border border-neutral-800"
            controls
            src={videoUrl}
          />
        ))}
      {meta?.durationMs != null && (
        <p className="text-xs text-neutral-400">
          {(meta.durationMs / 1000).toFixed(1)}s
          {meta.output
            ? ` · ${meta.output.width}×${meta.output.height} · ${meta.output.fps} fps`
            : ''}{' '}
          · {videoFormat === 'mp4' ? 'H.264 MP4' : videoFormat.toUpperCase()}
          {meta.quality === 'draft' ? ' · Draft quality' : ''}
          {meta.cacheHit === true ? ' · Cached' : ''}
        </p>
      )}
      {previewUrl && (
        <div className="grid gap-2 rounded-lg border border-dashed border-neutral-700 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-300">
              Draft preview
            </h3>
            <span className="text-xs text-neutral-400">
              Temporary preview · saved final export unchanged
            </span>
          </div>
          {previewKind === 'gif' ? (
            <img
              className="w-full rounded-lg border border-neutral-800"
              src={previewUrl}
              alt="Draft preview GIF"
            />
          ) : (
            <video
              aria-label="Draft preview video"
              className="w-full rounded-lg border border-neutral-800"
              controls
              src={previewUrl}
            />
          )}
          {previewMeta?.durationMs != null && (
            <p className="text-xs text-neutral-400">
              {(previewMeta.durationMs / 1000).toFixed(1)}s
              {previewMeta.output
                ? ` · ${previewMeta.output.width}×${previewMeta.output.height} · ${previewMeta.output.fps} fps`
                : ''}{' '}
              · {previewKind === 'mp4' ? 'H.264 MP4' : previewKind.toUpperCase()}
              {previewMeta.quality === 'draft' ? ' · Draft quality' : ''}
              {previewMeta.cacheHit === true ? ' · Cached' : ''}
            </p>
          )}
        </div>
      )}
      {diagnostics && <DiagnosticsPanel diagnostics={diagnostics} />}
    </section>
  );
}
