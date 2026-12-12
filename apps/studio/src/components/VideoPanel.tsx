import type { JobResult } from '@shared/types';

const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';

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
      className="grid gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2
          id="video-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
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
      {videoFormat === 'gif' ? (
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
      )}
      {meta?.durationMs != null && (
        <p className="text-xs text-neutral-400">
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
