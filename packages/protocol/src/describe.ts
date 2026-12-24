import type { ElementTarget } from './schema.js';

/**
 * Human-readable form of a target, used in errors, job logs and the editor.
 * It lives in the protocol package so the engine, the CLI and the Studio UI
 * share one wording instead of three copies.
 */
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
