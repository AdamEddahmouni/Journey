import type { JobSummary } from '@shared/types';

const secondaryButton =
  'rounded-md border border-neutral-700 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-500 disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The produced demonstration. A GIF is an image, not a video stream, so it is
 * rendered as an image; everything else uses the native player.
 */
export function VideoPanel({
  videoUrl,
  videoFormat,
  job,
  onReExport,
}: {
  videoUrl: string;
  videoFormat: 'mp4' | 'webm' | 'gif';
  job: JobSummary | null;
  onReExport: () => void;
}) {
  const runId = job?.result?.runId;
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
        {runId && (
          <button type="button" className={secondaryButton} onClick={onReExport}>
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
      {job?.result?.durationMs != null && (
        <p className="text-xs text-neutral-400">
          {(job.result.durationMs / 1000).toFixed(1)}s
          {job.result.output
            ? ` · ${job.result.output.width}×${job.result.output.height} · ${job.result.output.fps} fps`
            : ''}{' '}
          · {videoFormat === 'mp4' ? 'H.264 MP4' : videoFormat.toUpperCase()}
        </p>
      )}
    </section>
  );
}
