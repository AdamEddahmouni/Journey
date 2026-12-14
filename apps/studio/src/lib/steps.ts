import type { ElementTarget, JourneyStep } from '@journey/protocol';

export function describeTarget(target: ElementTarget): string {
  switch (target.strategy) {
    case 'role':
      return `${target.role} "${target.name}"`;
    case 'label':
      return `label "${target.name}"`;
    case 'heading':
      return `heading "${target.name}"`;
    case 'testId':
      return `test id "${target.value}"`;
    case 'text':
      return `text "${target.text}"`;
    case 'css':
      return `css "${target.selector}"`;
  }
}

export function describeStep(step: JourneyStep): string {
  const base = describeAction(step);
  const motion = [
    step.motion?.zoom === undefined ? null : `zoom ${step.motion.zoom}`,
    step.motion?.durationMs === undefined ? null : `hold ${step.motion.durationMs} ms`,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
  return motion ? `${base} · ${motion}` : base;
}

function describeAction(step: JourneyStep): string {
  switch (step.action) {
    case 'navigate':
      return `navigate ${step.url}`;
    case 'wait':
      return `wait ${step.durationMs} ms`;
    case 'type':
      return `type "${step.text}" into ${describeTarget(step.target)}`;
    case 'select':
      return `select "${step.value}" in ${describeTarget(step.target)}`;
    case 'assert':
      return `assert ${describeTarget(step.target)}${step.state ? ` is ${step.state}` : ''}`;
    default:
      return `${step.action} ${describeTarget(step.target)}`;
  }
}

let stepCounter = 0;

/**
 * A step id that is unique even when steps are created in the same
 * millisecond (a duplicated step followed by another edit, for example).
 */
export function newStepId(): string {
  stepCounter += 1;
  return `step-${Date.now().toString(36)}-${stepCounter.toString(36)}`;
}
