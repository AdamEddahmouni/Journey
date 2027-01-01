import type { TerminalProfile } from './adapter.js';

/** Field a profile validation issue refers to, when it names one. */
export type TerminalProfileField =
  | 'id'
  | 'program'
  | 'args'
  | 'cwd'
  | 'env'
  | 'secretEnv'
  | 'home'
  | 'temp'
  | 'allowUnattendedCommands';

export type TerminalProfileParseResult =
  | { ok: true; profile: TerminalProfile }
  | { ok: false; issue: string; field?: TerminalProfileField };

export interface ParseTerminalProfileOptions {
  /** Require the launch fields (`program` and `cwd`) of a real terminal adapter. */
  requireLaunch?: boolean;
}

const PROFILE_FIELDS = new Set([
  'id',
  'program',
  'args',
  'cwd',
  'env',
  'secretEnv',
  'home',
  'temp',
  'allowUnattendedCommands',
]);

const TERMINAL_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function hasNul(value: string): boolean {
  return value.includes('\0');
}

/** Escape control characters in an echoed field name; profile values are never echoed. */
function printableKey(key: string): string {
  let out = '';
  for (const char of key.slice(0, 60)) {
    const code = char.codePointAt(0) ?? 0;
    const visible = code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f);
    out += visible ? char : `\\x${code.toString(16).padStart(2, '0')}`;
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function fail(issue: string, field?: TerminalProfileField): TerminalProfileParseResult {
  return field === undefined ? { ok: false, issue } : { ok: false, issue, field };
}

/**
 * Validate one private local terminal profile object. Errors name only the
 * field or the field name: env and secretEnv entries may hold private data, so
 * their values are never echoed. Env names, secret names and NUL bytes are
 * checked here so every consumer (CLI, PTY adapter, a later Studio parser)
 * rejects the same profiles before launch. With `requireLaunch`, the launch
 * fields `program` and `cwd` must be non-empty; without it a profile with only
 * `id` stays valid for the fake adapter.
 */
export function parseTerminalProfile(
  input: unknown,
  options: ParseTerminalProfileOptions = {},
): TerminalProfileParseResult {
  if (!isPlainObject(input)) return fail('must be a JSON object');
  for (const key of Object.keys(input)) {
    if (!PROFILE_FIELDS.has(key)) {
      return fail(`has an unknown field "${printableKey(key)}"`);
    }
  }
  const raw = input;
  const id = raw.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    return fail('needs a non-empty string "id"', 'id');
  }
  if (hasNul(id)) return fail('has an invalid "id"', 'id');
  const profile: TerminalProfile = { id };

  const requireLaunch = options.requireLaunch === true;
  if (raw.program !== undefined) {
    if (typeof raw.program !== 'string' || hasNul(raw.program)) {
      return fail('has an invalid "program"', 'program');
    }
    if (requireLaunch && raw.program.trim().length === 0) {
      return fail('needs a non-empty string "program"', 'program');
    }
    profile.program = raw.program;
  } else if (requireLaunch) {
    return fail('needs a non-empty string "program"', 'program');
  }

  const args = raw.args;
  if (args !== undefined) {
    if (!isStringArray(args) || args.some((arg) => hasNul(arg))) {
      return fail('has an invalid "args"', 'args');
    }
    profile.args = [...args];
  }

  if (raw.cwd !== undefined) {
    if (typeof raw.cwd !== 'string' || hasNul(raw.cwd)) {
      return fail('has an invalid "cwd"', 'cwd');
    }
    if (requireLaunch && raw.cwd.trim().length === 0) {
      return fail('needs a non-empty string "cwd"', 'cwd');
    }
    profile.cwd = raw.cwd;
  } else if (requireLaunch) {
    return fail('needs a non-empty string "cwd"', 'cwd');
  }

  const env = raw.env;
  if (env !== undefined) {
    if (!isPlainObject(env)) return fail('has an invalid "env"', 'env');
    const entries: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(env)) {
      if (!TERMINAL_ENV_NAME.test(name) || typeof value !== 'string' || hasNul(value)) {
        return fail('has an invalid "env"', 'env');
      }
      entries.push([name, value]);
    }
    profile.env = Object.fromEntries(entries);
  }

  const secretEnv = raw.secretEnv;
  if (secretEnv !== undefined) {
    if (!isStringArray(secretEnv) || secretEnv.some((name) => !TERMINAL_ENV_NAME.test(name))) {
      return fail('has an invalid "secretEnv"', 'secretEnv');
    }
    profile.secretEnv = [...secretEnv];
  }

  const rootValue = (value: unknown): { ok: true; value: string | string[] } | { ok: false } => {
    if (typeof value === 'string') {
      return hasNul(value) ? { ok: false } : { ok: true, value };
    }
    if (Array.isArray(value) && value.every((item) => typeof item === 'string' && !hasNul(item))) {
      return { ok: true, value: [...value] };
    }
    return { ok: false };
  };
  if (raw.home !== undefined) {
    const home = rootValue(raw.home);
    if (!home.ok) return fail('has an invalid "home"', 'home');
    profile.home = home.value;
  }
  if (raw.temp !== undefined) {
    const temp = rootValue(raw.temp);
    if (!temp.ok) return fail('has an invalid "temp"', 'temp');
    profile.temp = temp.value;
  }

  if (raw.allowUnattendedCommands !== undefined) {
    if (typeof raw.allowUnattendedCommands !== 'boolean') {
      return fail('has an invalid "allowUnattendedCommands"', 'allowUnattendedCommands');
    }
    profile.allowUnattendedCommands = raw.allowUnattendedCommands;
  }
  return { ok: true, profile };
}
