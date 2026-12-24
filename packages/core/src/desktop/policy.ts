import type {
  AgentAction,
  GroundingEvidence,
  JournalEntry,
  PolicyDecision,
  RiskClass,
} from '@journey/protocol';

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
 * The default policy: allow what is safe, confirm what is consequential, and
 * deny consequential actions outright when no human is present (decision D4).
 * An unverified vision click inherits the same posture: confirm when attended,
 * deny when unattended, whatever its risk class.
 */
export function decidePolicy(action: AgentAction, context: PolicyContext = {}): PolicyResult {
  const { risk, reasons } = classifyRisk(action, context);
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
