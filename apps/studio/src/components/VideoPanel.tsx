import type { JobResult } from '@shared/types';

const secondaryButton =
  'rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The produced demonstration. A GIF is an image, not a video stream, so it is
 * rendered as an image; everything else uses the native player. Metadata and
 * the re-export action always describe the run being shown, not the last job.
 */
export function VideoPanel({
  videoUrl,
  videoFormat,
  meta,
  reExportRunId,
  onReExport,
}: {
  videoUrl: string;
  videoFormat: 'mp4' | 'webm' | 'gif';
  meta: Pick<JobResult, 'durationMs' | 'output'> | null;
  reExportRunId: string | null;
  onReExport: (runId: string) => void;
}) {
  return (
    <section
      aria-labelledby="video-heading"
      className="grid gap-4 rounded-xl border border-line bg-surface p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="video-heading" className="text-sm font-semibold uppercase tracking-wide text-muted">
          Demonstration video
        </h2>
        {reExportRunId && (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => onReExport(reExportRunId)}
          >
            Re-export with current theme
          </button>
        )}
      </div>
      <div>
        <div className="relative overflow-hidden rounded-lg border border-line">
          {videoFormat === 'gif' ? (
            <img className="block w-full" src={videoUrl} alt="Demonstration GIF" />
          ) : (
            <video
              aria-label="Demonstration video"
              className="block w-full"
              controls
              src={videoUrl}
            />
          )}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            <div
              data-safe-area="action"
              className="absolute inset-[5%] border border-dashed border-white/45"
            />
            <div
              data-safe-area="title"
              className="absolute inset-[10%] border border-dashed border-white/35"
            />
          </div>
        </div>
        <p className="mt-1 text-xs text-muted">
          Dashed guides: 90% action safe (outer) and 80% title safe (inner).
        </p>
      </div>
      {meta?.durationMs != null && (
        <p className="text-xs text-muted">
          {(meta.durationMs / 1000).toFixed(1)}s
          {meta.output
            ? ` · ${meta.output.width}×${meta.output.height} · ${meta.output.fps} fps`
            : ''}{' '}
          · {videoFormat === 'mp4' ? 'H.264 MP4' : videoFormat.toUpperCase()}
        </p>
      )}
    </section>
  );
}
