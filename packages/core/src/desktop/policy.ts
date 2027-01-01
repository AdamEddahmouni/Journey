import type {
  AgentAction,
  GroundingEvidence,
  JourneyStep,
  JournalEntry,
  PolicyDecision,
  RiskClass,
  TerminalAction,
} from '@journey/protocol';
import { isPotentiallyDestructive, isSensitiveField } from '../safety/index.js';

/**
 * Terminal policy inputs. `allowCommands` is the exact-match command allowlist
 * from the local terminal profile, never model output. `allowUnattendedCommands`
 * is the profile's explicit opt-in for unattended exact allowlist matches;
 * absent means off.
 */
export interface TerminalPolicyContext {
  allowCommands?: readonly string[];
  allowUnattendedCommands?: boolean;
}

/** What the policy knows about the situation when an action is proposed. */
export interface PolicyContext {
  /** Application identity the action targets, such as "notepad.exe". */
  app?: string;
  /**
   * The front window's title. It is recorded for the journal but deliberately
   * never used for classification: on-screen text is untrusted data.
   */
  windowTitle?: string;
  /**
   * The accessible name of the grounded target, when the proposal named an
   * element. It is context for the journal and the confirmation only, never a
   * classification input: an application controls its own accessible names.
   */
  elementName?: string;
  /**
   * The grounding evidence for an element target, when the loop resolved one.
   * It never changes the risk class: an unverified click is extra caution on
   * top of the classification, not a different one.
   */
  grounding?: GroundingEvidence;
  /** True when no human is present to answer a confirmation. */
  unattended?: boolean;
  /** Terminal target policy inputs, used only for `terminal` actions. */
  terminal?: TerminalPolicyContext;
}

export interface PolicyResult {
  risk: RiskClass;
  decision: PolicyDecision;
  reasons: string[];
}

/**
 * Applications where any click or keystroke is treated as consequential:
 * credentials, code execution, money and system configuration.
 */
const HIGH_RISK_APPS: RegExp[] = [
  // Credential stores, on every platform Journey targets.
  /password/i,
  /1password/i,
  /bitwarden/i,
  /keepass/i,
  /keychain/i, // macOS Keychain Access
  /seahorse/i, // GNOME Passwords and Keys
  // Terminals run arbitrary commands from a click or a keystroke.
  /terminal/i,
  /iterm/i, // iTerm2
  /kitty/i,
  /konsole/i,
  /xterm/i,
  /alacritty/i,
  /wezterm/i,
  /powershell/i,
  /^cmd\.exe$/i,
  /^wt\.exe$/i,
  // Money and system configuration.
  /bank/i,
  /wallet/i,
  /settings/i,
];

export function isHighRiskApp(app: string | undefined): boolean {
  return app !== undefined && HIGH_RISK_APPS.some((pattern) => pattern.test(app));
}

/** Sensitive `key=value` or `key: value` forms whose value is not an env reference or placeholder. */
function hasLiteralSensitiveAssignment(value: string): boolean {
  const pattern =
    /(\b(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|api[_-]?key|apikey|authorization|cookie|session(?:[_-]?id)?)\b\s*[=:]\s*)(["']?)([^\s&"',;]+)\2/gi;
  for (const match of value.matchAll(pattern)) {
    const assigned = (match[3] ?? '').trim();
    if (assigned === 'Bearer' || assigned === 'Basic') continue;
    if (/^[$%]/.test(assigned) || /^<.*>$/.test(assigned) || /^\{\{.*\}\}$/.test(assigned))
      continue;
    if (assigned === '[redacted]' || /^\*+$/.test(assigned)) continue;
    return true;
  }
  return false;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isSchemeChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2b ||
    code === 0x2d ||
    code === 0x2e
  );
}

function isWordChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 0x30 && code <= 0x39) || code === 0x5f;
}

/**
 * True when the text contains a URL with `user:password@` userinfo, such as
 * `postgres://user:pass@host`. Scanned without a backtracking regular
 * expression so long adversarial input stays linear.
 */
function hasCredentialedUrl(value: string): boolean {
  for (let colon = value.indexOf(':'); colon !== -1; colon = value.indexOf(':', colon + 1)) {
    if (value.charCodeAt(colon + 1) !== 0x2f || value.charCodeAt(colon + 2) !== 0x2f) continue;
    let runStart = colon;
    while (runStart > 0 && isSchemeChar(value.charCodeAt(runStart - 1))) runStart -= 1;
    let hasScheme = false;
    for (let index = runStart; index < colon; index += 1) {
      if (!isAsciiLetter(value.charCodeAt(index))) continue;
      if (index === 0 || !isWordChar(value.charCodeAt(index - 1))) {
        hasScheme = true;
        break;
      }
    }
    if (!hasScheme) continue;
    let hasUserChar = false;
    let hasSeparator = false;
    let hasValueAfterSeparator = false;
    for (let index = colon + 3; index < value.length; index += 1) {
      const char = value[index]!;
      if (char === '@') {
        if (hasSeparator && hasValueAfterSeparator) return true;
        break;
      }
      if (char === '/' || /\s/.test(char)) break;
      if (char === ':') {
        if (hasSeparator) hasValueAfterSeparator = true;
        else if (hasUserChar) hasSeparator = true;
        else hasUserChar = true;
      } else if (hasSeparator) {
        hasValueAfterSeparator = true;
      } else {
        hasUserChar = true;
      }
    }
  }
  return false;
}

/**
 * True when terminal text holds a literal credential shape. Environment
 * references such as `$GH_TOKEN` and placeholder values stay allowed, because
 * the command can use them without storing the secret.
 */
export function isSecretBearingTerminalText(value: string): boolean {
  if (/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/i.test(value)) return true;
  if (/\bBasic\s+[A-Za-z0-9+/=]{8,}/i.test(value)) return true;
  if (/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/.test(value)) return true;
  if (
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AKIA|AIza|hf_|xai-|gsk_|pplx-|npm_|nvapi-|csk-|sbp_)[A-Za-z0-9_=-]{6,}\b/.test(
      value,
    )
  ) {
    return true;
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return true;
  if (hasCredentialedUrl(value)) return true;
  return hasLiteralSensitiveAssignment(value);
}

/**
 * Validate a terminal profile's exact command allowlist before a run. The
 * returned reason never echoes an entry. Entries themselves are bounded by the
 * protocol schema; policy re-checks the safety rules at dispatch.
 */
export function terminalAllowlistIssue(
  allowCommands: readonly string[] | undefined,
): string | undefined {
  if (allowCommands === undefined) return undefined;
  if (allowCommands.length > 50) return 'The terminal allowlist exceeds 50 entries';
  if (new Set(allowCommands).size !== allowCommands.length) {
    return 'The terminal allowlist contains duplicate entries';
  }
  if (allowCommands.some((entry) => isSecretBearingTerminalText(entry))) {
    return 'The terminal allowlist must not contain secret-bearing entries';
  }
  return undefined;
}

const TERMINAL_NAVIGATION_KEYS = new Set([
  'Tab',
  'Shift+Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);
const TERMINAL_CONSEQUENTIAL_CHORDS = new Set(['Ctrl+C', 'Ctrl+D', 'Ctrl+L', 'Ctrl+Z']);

/** Classify one terminal key chord. Only documented safe keys leave the consequential class. */
function classifyTerminalKey(key: string): { risk: RiskClass; reasons: string[] } {
  if (TERMINAL_NAVIGATION_KEYS.has(key)) {
    return { risk: 'navigate', reasons: [`${key} moves within the terminal`] };
  }
  if (key === 'Backspace' || key === 'Space') {
    return { risk: 'reversible', reasons: [`${key} edits terminal input`] };
  }
  const base = key.slice(key.lastIndexOf('+') + 1);
  if (base === 'Enter' || base === 'Delete' || TERMINAL_CONSEQUENTIAL_CHORDS.has(key)) {
    return { risk: 'consequential', reasons: [`${key} can commit or interrupt terminal input`] };
  }
  return { risk: 'consequential', reasons: ['unclassified terminal key chord'] };
}

/** Classify what an action could do. Depends only on the action and the app. */
export function classifyRisk(
  action: AgentAction,
  context: PolicyContext = {},
): { risk: RiskClass; reasons: string[] } {
  const risky = isHighRiskApp(context.app);
  const reasons: string[] = [];

  switch (action.kind) {
    case 'waitFor':
      return { risk: 'observe', reasons: ['waiting changes nothing'] };

    case 'window':
      if (action.operation === 'close') {
        return {
          risk: risky ? 'consequential' : 'reversible',
          reasons: ['closing a window can discard unsaved work'],
        };
      }
      return { risk: 'navigate', reasons: [`window ${action.operation}`] };

    case 'pointer': {
      const gesture = action.gesture.type;
      if (gesture === 'move') return { risk: 'observe', reasons: ['pointer movement'] };
      if (gesture === 'scroll')
        return { risk: 'navigate', reasons: ['scrolling changes the view'] };
      if (risky)
        return { risk: 'consequential', reasons: [`${gesture} in a high-risk application`] };
      return { risk: 'reversible', reasons: [`${gesture} is reversible by the user`] };
    }

    case 'keys': {
      if (action.input.type === 'text') {
        if (risky)
          return { risk: 'consequential', reasons: ['typing into a high-risk application'] };
        return { risk: 'reversible', reasons: ['typed text is editable'] };
      }
      const { chord } = action.input;
      if (/Enter|Delete/.test(chord)) {
        return { risk: 'consequential', reasons: [`${chord} can commit or destroy`] };
      }
      return { risk: 'reversible', reasons: [`${chord} does not commit`] };
    }

    case 'terminal': {
      switch (action.operation) {
        case 'command':
          return {
            risk: 'consequential',
            reasons: ['terminal command execution is consequential'],
          };
        case 'type':
          return { risk: 'reversible', reasons: ['typed terminal input is editable'] };
        case 'key':
          return classifyTerminalKey(action.key);
        case 'resize':
          return { risk: 'navigate', reasons: ['resizing changes the terminal view'] };
        case 'waitFor':
          return { risk: 'observe', reasons: ['waiting changes nothing'] };
      }
    }
  }

  reasons.push('unclassified action');
  return { risk: 'consequential', reasons };
}

/**
 * A click that only vision could place and that no accessibility tree could
 * verify. Its point is somewhere inside the model's claim, not a known control,
 * so it is never dispatched on trust.
 */
export function isUnverifiedClick(
  action: AgentAction,
  grounding: GroundingEvidence | undefined,
): boolean {
  if (grounding?.strategy !== 'vision-unverified') return false;
  return (
    action.kind === 'pointer' &&
    (action.gesture.type === 'click' || action.gesture.type === 'doubleClick')
  );
}

/**
 * Terminal decisions. The allowlist covers only `command`; `type` and `key`
 * are interactive input and are never allowlist-authorized. An exact allowlist
 * match is the explicit grant: allowed when attended, and allowed unattended
 * only when the profile policy opts in. A secret-bearing allowlist or command
 * is refused outright. Other consequential terminal operations confirm when
 * attended and deny when unattended.
 */
function decideTerminalPolicy(
  action: TerminalAction,
  risk: RiskClass,
  reasons: string[],
  context: PolicyContext,
): PolicyResult {
  const allowlistIssue = terminalAllowlistIssue(context.terminal?.allowCommands);
  if (allowlistIssue !== undefined) {
    return { risk, decision: 'deny', reasons: [...reasons, allowlistIssue] };
  }
  if (action.operation === 'command') {
    if (isSecretBearingTerminalText(action.command)) {
      return {
        risk,
        decision: 'deny',
        reasons: [
          ...reasons,
          'terminal commands must not contain secret-like text; use an environment variable reference',
        ],
      };
    }
    const allowCommands = context.terminal?.allowCommands ?? [];
    if (!allowCommands.includes(action.command)) {
      if (context.unattended) {
        return {
          risk,
          decision: 'deny',
          reasons: [
            ...reasons,
            'command is not in the terminal allowlist',
            'consequential actions are never taken unattended',
          ],
        };
      }
      return {
        risk,
        decision: 'confirm',
        reasons: [
          ...reasons,
          'command is not in the terminal allowlist',
          'consequential actions need confirmation',
        ],
      };
    }
    if (context.unattended && context.terminal?.allowUnattendedCommands !== true) {
      return {
        risk,
        decision: 'deny',
        reasons: [
          ...reasons,
          'exact allowlist match',
          'the terminal profile does not allow unattended commands',
        ],
      };
    }
    return { risk, decision: 'allow', reasons: [...reasons, 'exact allowlist match'] };
  }
  if (context.unattended && risk === 'consequential') {
    return {
      risk,
      decision: 'deny',
      reasons: [...reasons, 'consequential actions are never taken unattended'],
    };
  }
  if (risk === 'consequential') {
    return {
      risk,
      decision: 'confirm',
      reasons: [...reasons, 'consequential actions need confirmation'],
    };
  }
  return { risk, decision: 'allow', reasons };
}

/** Browser step policy inputs: approved origins and whether a human is present. */
export interface BrowserPolicyContext {
  /** Origins approved for live navigation; absent means the caller checks containment. */
  approvedOrigins?: readonly string[];
  /** True when no human is present to answer a confirmation. */
  unattended?: boolean;
}

/** The label a browser step acts on, using the same rules as plan validation. */
export function browserStepTargetName(step: JourneyStep): string | undefined {
  if (!('target' in step)) return undefined;
  const target = step.target;
  switch (target.strategy) {
    case 'role':
    case 'label':
    case 'heading':
      return target.name;
    case 'text':
      return target.text;
    case 'testId':
      return target.value;
    case 'css':
      return target.selector;
  }
}

/** Origin of a URL string, or undefined when it does not parse. */
export function urlOrigin(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

/** True when a URL parses and its origin is one of the approved origins. */
export function isApprovedBrowserUrl(url: string, approvedOrigins: readonly string[]): boolean {
  const origin = urlOrigin(url);
  return origin !== undefined && approvedOrigins.includes(origin);
}

/** True when a browser step types into a field whose target label looks sensitive. */
export function isSensitiveBrowserStep(step: JourneyStep): boolean {
  return step.action === 'type' && isSensitiveField(browserStepTargetName(step) ?? '');
}

/**
 * True when a browser click, type or select target looks consequential from
 * its label (and chosen option for `select`). Other actions are never
 * consequential by label.
 */
export function hasConsequentialBrowserLabel(step: JourneyStep): boolean {
  switch (step.action) {
    case 'click':
    case 'type':
      return isPotentiallyDestructive(browserStepTargetName(step) ?? '');
    case 'select':
      return isPotentiallyDestructive(`${browserStepTargetName(step) ?? ''} ${step.value}`);
    default:
      return false;
  }
}

/**
 * Classify one browser step. The rules mirror the Actor's safety checks:
 * navigation changes the page, reading and hovering observe, scrolling and
 * focusing change the view, and clicks, typing and selection are reversible
 * unless the target label or chosen option looks consequential.
 */
export function classifyBrowserStep(step: JourneyStep): { risk: RiskClass; reasons: string[] } {
  switch (step.action) {
    case 'navigate':
      return { risk: 'navigate', reasons: ['navigation changes the page'] };
    case 'wait':
    case 'assert':
    case 'hover':
      return { risk: 'observe', reasons: [`${step.action} does not change application state`] };
    case 'scroll':
    case 'focus':
      return { risk: 'navigate', reasons: [`${step.action} changes the view`] };
    case 'click': {
      if (hasConsequentialBrowserLabel(step)) {
        return { risk: 'consequential', reasons: ['click target looks consequential'] };
      }
      return { risk: 'reversible', reasons: ['click is reversible by the user'] };
    }
    case 'type': {
      if (isSensitiveBrowserStep(step)) {
        return { risk: 'consequential', reasons: ['type target is a sensitive field'] };
      }
      if (hasConsequentialBrowserLabel(step)) {
        return { risk: 'consequential', reasons: ['type target looks consequential'] };
      }
      return { risk: 'reversible', reasons: ['typed text is editable'] };
    }
    case 'select': {
      if (hasConsequentialBrowserLabel(step)) {
        return { risk: 'consequential', reasons: ['selected option looks consequential'] };
      }
      return { risk: 'reversible', reasons: ['select is reversible by the user'] };
    }
  }
}

/**
 * Decide one browser step through the shared policy engine. Navigation outside
 * the approved origins and typing into a sensitive field are denied outright.
 * Consequential steps need confirmation when attended and are denied when
 * unattended; the runner decides the risk before the Actor dispatches a step.
 */
export function decideBrowserPolicy(
  step: JourneyStep,
  context: BrowserPolicyContext = {},
): PolicyResult {
  const { risk, reasons } = classifyBrowserStep(step);
  if (
    step.action === 'navigate' &&
    context.approvedOrigins !== undefined &&
    !isApprovedBrowserUrl(step.url, context.approvedOrigins)
  ) {
    return {
      risk,
      decision: 'deny',
      reasons: [...reasons, 'navigation is outside the approved origins'],
    };
  }
  if (isSensitiveBrowserStep(step)) {
    return {
      risk: 'consequential',
      decision: 'deny',
      reasons: [...reasons, 'typing into a sensitive field is not allowed'],
    };
  }
  if (risk !== 'consequential') {
    return { risk, decision: 'allow', reasons };
  }
  if (context.unattended) {
    return {
      risk,
      decision: 'deny',
      reasons: [...reasons, 'consequential actions are never taken unattended'],
    };
  }
  return {
    risk,
    decision: 'confirm',
    reasons: [...reasons, 'consequential actions need confirmation'],
  };
}

/**
 * The default policy: allow what is safe, confirm what is consequential, and
 * deny consequential actions outright when no human is present (decision D4).
 * An unverified vision click inherits the same posture: confirm when attended,
 * deny when unattended, whatever its risk class. Terminal actions use their
 * own allowlist and commit-key rules through the same policy entry point.
 */
export function decidePolicy(action: AgentAction, context: PolicyContext = {}): PolicyResult {
  const { risk, reasons } = classifyRisk(action, context);
  if (action.kind === 'terminal') {
    return decideTerminalPolicy(action, risk, reasons, context);
  }
  const unverified = isUnverifiedClick(action, context.grounding);
  let decision: PolicyDecision;
  if (context.unattended && (risk === 'consequential' || unverified)) {
    decision = 'deny';
    if (risk === 'consequential') reasons.push('consequential actions are never taken unattended');
    if (unverified) reasons.push('an unverified click is never taken unattended');
  } else if (risk === 'consequential' || unverified) {
    decision = 'confirm';
    if (risk === 'consequential') reasons.push('consequential actions need confirmation');
    if (unverified) reasons.push('an unverified click needs confirmation');
  } else {
    decision = 'allow';
  }
  return { risk, decision, reasons };
}

/** How long synthetic input pauses after real input. */
export const REAL_INPUT_COOLDOWN_MS = 250;

/**
 * Keeps the user ahead of the agent: real input pauses synthetic dispatch for
 * a cooldown, and the kill switch blocks it entirely until resumed.
 */
export class InputArbiter {
  private lastRealInputAt = Number.NEGATIVE_INFINITY;
  private engaged = false;
  private engagedReason: string | undefined;

  noteRealInput(now = Date.now()): void {
    this.lastRealInputAt = now;
  }

  engage(reason: string): void {
    this.engaged = true;
    this.engagedReason = reason;
  }

  disengage(): void {
    this.engaged = false;
    this.engagedReason = undefined;
    this.lastRealInputAt = Number.NEGATIVE_INFINITY;
  }

  get isEngaged(): boolean {
    return this.engaged;
  }

  get reason(): string | undefined {
    return this.engagedReason;
  }

  canDispatch(now = Date.now()): boolean {
    return !this.engaged && now - this.lastRealInputAt >= REAL_INPUT_COOLDOWN_MS;
  }
}

export interface RedactionOptions {
  /** Extra application matchers whose typed text is never stored. */
  sensitiveApps?: RegExp[];
}

/**
 * Redacts what must never reach the journal: text typed into sensitive
 * applications and window titles. Applied at write time, not at read time.
 */
export function redactJournalEntry(
  entry: JournalEntry,
  options: RedactionOptions = {},
): JournalEntry {
  // A refused proposal never carries typed text or a window action to redact.
  if (!('action' in entry)) return entry;
  const extraSensitive = (options.sensitiveApps ?? []).some(
    (pattern) => entry.app !== undefined && pattern.test(entry.app),
  );
  const sensitive = isHighRiskApp(entry.app) || extraSensitive;
  const { action } = entry;

  if (sensitive && action.kind === 'keys' && action.input.type === 'text') {
    return {
      ...entry,
      action: {
        ...action,
        input: { type: 'text', text: `[redacted ${action.input.text.length} chars]` },
      },
    };
  }
  if (action.kind === 'window' && action.titleMatch !== undefined) {
    return { ...entry, action: { ...action, titleMatch: '[redacted]' } };
  }
  return entry;
}
