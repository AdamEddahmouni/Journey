import {
  ACTION_NAMES,
  type ActionName,
  type ElementTarget,
  type JourneyStep,
} from '@journey/protocol';
import { useState, type FormEvent } from 'react';
import { describeStep, newStepId } from '@/lib/steps';
import { errorMessage } from '@/lib/utils';

const TARGET_STRATEGIES = ['heading', 'role', 'label', 'testId', 'text', 'css'] as const;
type TargetStrategyName = (typeof TARGET_STRATEGIES)[number];

const fieldClass =
  'rounded-md border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-neutral-400 focus:outline-none';
const smallButtonClass =
  'rounded border border-neutral-700 px-2 py-0.5 text-xs text-neutral-300 hover:border-neutral-500 disabled:opacity-40';

export function StepList({
  steps,
  onChange,
}: {
  steps: JourneyStep[];
  onChange: (steps: JourneyStep[]) => void;
}) {
  const move = (index: number, delta: number) => {
    const next = [...steps];
    const destination = index + delta;
    if (destination < 0 || destination >= next.length) return;
    const [item] = next.splice(index, 1);
    if (item) next.splice(destination, 0, item);
    onChange(next);
  };

  return (
    <div className="grid gap-4">
      <ol className="grid gap-2">
        {steps.map((step, index) => (
          <li
            key={`${step.id}-${index}`}
            className="flex items-center gap-3 rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-sm"
          >
            <span className="w-5 shrink-0 text-right text-xs text-neutral-500">{index + 1}</span>
            <span className="w-20 shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-center text-[11px] font-medium uppercase tracking-wide text-neutral-300">
              {step.action}
            </span>
            <span className="min-w-0 flex-1 truncate text-neutral-300">{describeStep(step)}</span>
            <span className="flex shrink-0 gap-1">
              <button
                type="button"
                aria-label={`Move step ${index + 1} up`}
                className={smallButtonClass}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move step ${index + 1} down`}
                className={smallButtonClass}
                disabled={index === steps.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={`Remove step ${index + 1}`}
                className={smallButtonClass}
                onClick={() => onChange(steps.filter((_, position) => position !== index))}
              >
                ✕
              </button>
            </span>
          </li>
        ))}
        {steps.length === 0 && (
          <li className="rounded-md border border-dashed border-neutral-800 px-3 py-4 text-sm text-neutral-500">
            No steps yet.
          </li>
        )}
      </ol>
      <StepForm onAdd={(step) => onChange([...steps, step])} />
    </div>
  );
}

function StepForm({ onAdd }: { onAdd: (step: JourneyStep) => void }) {
  const [action, setAction] = useState<ActionName>('scroll');
  const [strategy, setStrategy] = useState<TargetStrategyName>('heading');
  const [primary, setPrimary] = useState('');
  const [role, setRole] = useState('button');
  const [payload, setPayload] = useState('');
  const [duration, setDuration] = useState('1000');
  const [error, setError] = useState<string | null>(null);

  const needsTarget = action !== 'navigate' && action !== 'wait';

  const buildTarget = (): ElementTarget => {
    switch (strategy) {
      case 'role':
        return { strategy: 'role', role: role || 'button', name: primary };
      case 'label':
        return { strategy: 'label', name: primary };
      case 'heading':
        return { strategy: 'heading', name: primary };
      case 'testId':
        return { strategy: 'testId', value: primary };
      case 'text':
        return { strategy: 'text', text: primary };
      case 'css':
        return { strategy: 'css', selector: primary };
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const id = newStepId();
    try {
      if (action === 'navigate') {
        if (!primary.trim()) throw new Error('Enter a URL.');
        onAdd({ id, action, url: primary.trim() });
      } else if (action === 'wait') {
        const durationMs = Number(duration);
        if (!Number.isFinite(durationMs) || durationMs < 0) {
          throw new Error('Enter a valid duration.');
        }
        onAdd({ id, action, durationMs });
      } else {
        if (!primary.trim()) throw new Error('Enter a target name.');
        const target = buildTarget();
        switch (action) {
          case 'click':
          case 'hover':
          case 'scroll':
          case 'focus':
            onAdd({ id, action, target });
            break;
          case 'type':
            if (!payload) throw new Error('Enter text to type.');
            onAdd({ id, action, target, text: payload });
            break;
          case 'select':
            if (!payload) throw new Error('Enter an option value.');
            onAdd({ id, action, target, value: payload });
            break;
          case 'assert':
            onAdd({ id, action, target });
            break;
        }
      }
      setPrimary('');
      setPayload('');
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <form
      onSubmit={submit}
      className="grid gap-3 rounded-md border border-neutral-800 bg-neutral-900/40 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Action"
          className={fieldClass}
          value={action}
          onChange={(event) => setAction(event.target.value as ActionName)}
        >
          {ACTION_NAMES.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>

        {action === 'navigate' && (
          <input
            aria-label="URL"
            className={`${fieldClass} min-w-64 flex-1`}
            placeholder="http://localhost:3000"
            value={primary}
            onChange={(event) => setPrimary(event.target.value)}
          />
        )}

        {action === 'wait' && (
          <input
            aria-label="Duration in milliseconds"
            type="number"
            min={0}
            className={`${fieldClass} w-32`}
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
          />
        )}

        {needsTarget && (
          <>
            <select
              aria-label="Target strategy"
              className={fieldClass}
              value={strategy}
              onChange={(event) => setStrategy(event.target.value as TargetStrategyName)}
            >
              {TARGET_STRATEGIES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            {strategy === 'role' && (
              <input
                aria-label="ARIA role"
                className={`${fieldClass} w-28`}
                placeholder="button"
                value={role}
                onChange={(event) => setRole(event.target.value)}
              />
            )}
            <input
              aria-label="Target name"
              className={`${fieldClass} min-w-48 flex-1`}
              placeholder={strategy === 'css' ? '.selector' : 'Accessible name'}
              value={primary}
              onChange={(event) => setPrimary(event.target.value)}
            />
            {(action === 'type' || action === 'select') && (
              <input
                aria-label={action === 'type' ? 'Text to type' : 'Option value'}
                className={`${fieldClass} min-w-40`}
                placeholder={action === 'type' ? 'Text to type' : 'Option value'}
                value={payload}
                onChange={(event) => setPayload(event.target.value)}
              />
            )}
          </>
        )}

        <button
          type="submit"
          className="rounded-md border border-neutral-600 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-400"
        >
          Add step
        </button>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </form>
  );
}
