import {
  CLIP_RETENTION_MAX_DAYS,
  CLIP_RETENTION_MAX_NEWEST,
  type ClipRetentionSetting,
} from '@shared/clip-retention';
import { useEffect, useState } from 'react';

const controlClass =
  'min-h-7 rounded border border-line-strong bg-input px-1.5 text-[11px] text-ink focus:border-line-focus focus:outline-none disabled:opacity-40';
const applyButton =
  'inline-flex min-h-7 items-center rounded border border-line-strong px-2 text-[11px] font-medium hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';

function boundedNumber(text: string, min: number, max: number): number | null {
  const parsed = Number(text);
  if (text.trim() === '' || !Number.isInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

/**
 * Draft editor for the automatic clip retention rule. Editing only changes
 * local text; nothing is deleted until the user presses Apply retention rule,
 * so typing a multi-digit value can never act on an early digit. Both numbers
 * are kept while switching modes.
 */
export function ClipRetentionControls({
  setting,
  busy = false,
  onApply,
}: {
  setting: ClipRetentionSetting;
  busy?: boolean | undefined;
  onApply: (setting: ClipRetentionSetting) => void;
}) {
  const [draft, setDraft] = useState<ClipRetentionSetting>(setting);
  const [keepText, setKeepText] = useState(String(setting.keep));
  const [daysText, setDaysText] = useState(String(setting.days));

  useEffect(() => {
    setDraft(setting);
    setKeepText(String(setting.keep));
    setDaysText(String(setting.days));
  }, [setting]);

  const keep = boundedNumber(keepText, 1, CLIP_RETENTION_MAX_NEWEST);
  const days = boundedNumber(daysText, 1, CLIP_RETENTION_MAX_DAYS);
  const activeValueValid =
    draft.mode === 'newest' ? keep !== null : draft.mode === 'days' ? days !== null : true;
  const changed =
    draft.mode !== setting.mode || draft.keep !== setting.keep || draft.days !== setting.days;

  const commitKeep = () => {
    if (keep === null) {
      setKeepText(String(draft.keep));
      return;
    }
    setKeepText(String(keep));
    setDraft((current) => (current.keep === keep ? current : { ...current, keep }));
  };

  const commitDays = () => {
    if (days === null) {
      setDaysText(String(draft.days));
      return;
    }
    setDaysText(String(days));
    setDraft((current) => (current.days === days ? current : { ...current, days }));
  };

  const applyDraft = () => {
    if (busy || !activeValueValid) return;
    const next: ClipRetentionSetting = {
      mode: draft.mode,
      keep: keep ?? draft.keep,
      days: days ?? draft.days,
    };
    setDraft(next);
    setKeepText(String(next.keep));
    setDaysText(String(next.days));
    if (next.mode === setting.mode && next.keep === setting.keep && next.days === setting.days) {
      return;
    }
    onApply(next);
  };

  return (
    <div
      role="group"
      aria-label="Automatic clip retention"
      className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted"
    >
      <label className="flex items-center gap-1">
        <span>Automatic clip retention</span>
        <select
          aria-label="Clip retention rule"
          className={controlClass}
          value={draft.mode}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              mode: event.target.value as ClipRetentionSetting['mode'],
            }))
          }
        >
          <option value="off">Off</option>
          <option value="newest">Keep newest clips</option>
          <option value="days">Keep clips from recent days</option>
        </select>
      </label>
      {draft.mode === 'newest' && (
        <label className="flex items-center gap-1">
          Keep newest
          <input
            aria-label="Newest clips to keep"
            type="number"
            min={1}
            max={CLIP_RETENTION_MAX_NEWEST}
            step={1}
            value={keepText}
            onChange={(event) => setKeepText(event.target.value)}
            onBlur={commitKeep}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className={`${controlClass} w-16`}
          />
          clips
        </label>
      )}
      {draft.mode === 'days' && (
        <label className="flex items-center gap-1">
          Keep clips from the last
          <input
            aria-label="Clip retention days"
            type="number"
            min={1}
            max={CLIP_RETENTION_MAX_DAYS}
            step={1}
            value={daysText}
            onChange={(event) => setDaysText(event.target.value)}
            onBlur={commitDays}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className={`${controlClass} w-16`}
          />
          days
        </label>
      )}
      <button
        type="button"
        className={applyButton}
        disabled={busy || !changed || !activeValueValid}
        onClick={applyDraft}
      >
        Apply retention rule
      </button>
      <span>
        Old clips are removed after you apply a rule, when a run opens, and after a clip export. The
        main video and export record stay.
      </span>
    </div>
  );
}
