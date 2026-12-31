import { useEffect, useState } from 'react';

const defaultFieldClass =
  'min-h-9 w-full rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const defaultLabelClass = 'grid min-w-0 gap-1 text-xs text-muted';

function formatValue(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

/**
 * A bounded numeric input that can actually be typed into. The committed value
 * only changes when the draft is a valid number inside the bounds; intermediate
 * text ("12" on the way to "1280") is kept locally instead of being rejected.
 * Optional fields can clear to undefined with `onClear`.
 */
export function NumberField({
  label,
  ariaLabel,
  value,
  min,
  max,
  step,
  integer = true,
  placeholder,
  className = defaultLabelClass,
  inputClassName = defaultFieldClass,
  onCommit,
  onClear,
}: {
  label: string;
  ariaLabel?: string | undefined;
  value: number | undefined;
  min: number;
  max: number;
  step?: number | undefined;
  integer?: boolean | undefined;
  placeholder?: string | undefined;
  className?: string | undefined;
  inputClassName?: string | undefined;
  onCommit: (value: number) => void;
  onClear?: (() => void) | undefined;
}) {
  const [draft, setDraft] = useState(formatValue(value));
  useEffect(() => setDraft(formatValue(value)), [value]);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed === '') {
      if (onClear) {
        if (value !== undefined) onClear();
        else setDraft(formatValue(value));
      } else {
        setDraft(formatValue(value));
      }
      return;
    }
    const parsed = Number(trimmed);
    const valid =
      Number.isFinite(parsed) &&
      (!integer || Number.isInteger(parsed)) &&
      parsed >= min &&
      parsed <= max;
    if (valid) {
      setDraft(formatValue(parsed));
      if (parsed !== value) onCommit(parsed);
    } else {
      setDraft(formatValue(value));
    }
  };
  return (
    <label className={className}>
      {label}
      <input
        aria-label={ariaLabel ?? label}
        type="number"
        min={min}
        max={max}
        {...(step === undefined ? {} : { step })}
        {...(placeholder === undefined ? {} : { placeholder })}
        className={inputClassName}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            setDraft(formatValue(value));
          }
        }}
      />
    </label>
  );
}
