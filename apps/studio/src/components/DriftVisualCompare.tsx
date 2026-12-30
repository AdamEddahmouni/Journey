import type { DriftStepVisual } from '@shared/types';
import { useState } from 'react';

const secondaryButton =
  'inline-flex min-h-8 items-center justify-center rounded-md border border-line-strong px-2.5 py-1 text-xs font-medium text-strong hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const activeButton =
  'inline-flex min-h-8 items-center justify-center rounded-md border border-selected bg-selected/15 px-2.5 py-1 text-xs font-medium text-strong';

type ViewMode = 'side-by-side' | 'overlay' | 'difference';

/**
 * Reviewer evidence for one changed step: side-by-side, overlay and a
 * difference-blended view, with changed-region bounding boxes and quick mask
 * proposals. Every image comes from the same-origin contained frame routes.
 */
export function DriftVisualCompare({
  stepId,
  visual,
  onMaskRegion,
}: {
  stepId: string;
  visual: DriftStepVisual;
  onMaskRegion: (region: {
    x: number;
    y: number;
    width: number;
    height: number;
    index: number;
  }) => void;
}) {
  const [mode, setMode] = useState<ViewMode>('side-by-side');
  const beforeUrl = visual.beforeUrl;
  const afterUrl = visual.afterUrl;
  const comparison = visual.visual;
  const width = comparison?.width ?? visual.width;
  const height = comparison?.height ?? visual.height;
  const hasFrames = beforeUrl !== null && afterUrl !== null;

  const regionBoxes =
    comparison !== null && width !== null && height !== null && width > 0 && height > 0
      ? comparison.regions.map((region, index) => (
          <div
            key={`${region.x}-${region.y}-${region.width}-${region.height}-${index}`}
            className="pointer-events-none absolute border-2 border-warning bg-warning-soft"
            style={{
              left: `${(region.x / width) * 100}%`,
              top: `${(region.y / height) * 100}%`,
              width: `${(region.width / width) * 100}%`,
              height: `${(region.height / height) * 100}%`,
            }}
            data-testid={`changed-region-${index}`}
          />
        ))
      : null;

  return (
    <div className="grid min-w-0 gap-3" aria-label={`Visual comparison for step ${stepId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Frame comparison view" className="flex flex-wrap gap-1.5">
          {(
            [
              ['side-by-side', 'Side by side'],
              ['overlay', 'Overlay'],
              ['difference', 'Difference'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              className={mode === value ? activeButton : secondaryButton}
              onClick={() => setMode(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {comparison !== null && (
          <span className="text-xs text-muted">
            {comparison.changedPixelCount} changed px · {(comparison.changedRatio * 100).toFixed(2)}
            % of compared frame
            {comparison.truncated ? ' · more regions not shown' : ''}
          </span>
        )}
      </div>

      {!hasFrames ? (
        <p className="rounded-md border border-line bg-sunken px-3 py-2 text-sm text-muted">
          No settled frame pair is available for this step. The comparison still reports semantic
          and outcome differences.
        </p>
      ) : (
        <>
          {visual.error !== null && (
            <p
              role="alert"
              className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning"
            >
              {visual.error}
            </p>
          )}
          {mode === 'side-by-side' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <figure className="grid min-w-0 gap-1.5">
                <figcaption className="text-xs font-medium text-muted">Baseline</figcaption>
                <img
                  src={beforeUrl}
                  alt={`Baseline frame for ${stepId}`}
                  className="w-full rounded-md border border-line bg-sunken"
                />
              </figure>
              <figure className="grid min-w-0 gap-1.5">
                <figcaption className="text-xs font-medium text-muted">Candidate</figcaption>
                <img
                  src={afterUrl}
                  alt={`Candidate frame for ${stepId}`}
                  className="w-full rounded-md border border-line bg-sunken"
                />
              </figure>
            </div>
          ) : (
            <div
              className="relative isolate w-full overflow-hidden rounded-md border border-line bg-sunken"
              style={
                width !== null && height !== null && width > 0 && height > 0
                  ? { aspectRatio: `${width} / ${height}` }
                  : undefined
              }
            >
              <img
                src={beforeUrl}
                alt={`Baseline frame for ${stepId}`}
                className="absolute inset-0 h-full w-full object-fill"
              />
              <img
                src={afterUrl}
                alt={`Candidate frame for ${stepId}`}
                className={`absolute inset-0 h-full w-full object-fill ${
                  mode === 'overlay' ? 'opacity-60' : 'opacity-100'
                }`}
                style={mode === 'difference' ? { mixBlendMode: 'difference' } : undefined}
              />
              {regionBoxes}
            </div>
          )}
        </>
      )}

      {comparison !== null && comparison.regions.length > 0 && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
              Changed regions
            </h4>
            <span className="text-xs text-muted">
              Bounding boxes are relative to the full frame.
            </span>
          </div>
          <ul className="grid gap-1.5">
            {comparison.regions.map((region, index) => (
              <li
                key={`${region.x}-${region.y}-${region.width}-${region.height}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-2.5 py-1.5 text-xs"
              >
                <span className="font-mono text-secondary">
                  Region {index + 1}: x={region.x} y={region.y} · {region.width}×{region.height} px
                  · {region.changedPixels} px changed
                </span>
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() =>
                    onMaskRegion({
                      x: region.x,
                      y: region.y,
                      width: region.width,
                      height: region.height,
                      index,
                    })
                  }
                >
                  Mask region {index + 1}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
