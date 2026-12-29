/**
 * Secret seeding, leakage scanning and redaction coverage (roadmap L4/L5).
 *
 * The scanner looks for obvious synthetic credentials (canary tokens, bearer
 * tokens, password-like URL parameters, private keys, e-mail-shaped values)
 * in distributable artifacts: run JSON, project files, logs, captions, HTML
 * and file names. Reports name the file, line and kind, never the full
 * secret value. Screenshots and frames cannot be OCR'd without a dependency;
 * the coverage report states that limitation and a surface declared required
 * but unverifiable fails closed.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

export type SecretKind =
  | 'canary-token'
  | 'bearer-token'
  | 'jwt'
  | 'private-key'
  | 'credential-url'
  | 'sensitive-parameter'
  | 'email';

export interface SecretFinding {
  /** Path relative to the scanned root (POSIX separators). */
  file: string;
  /** 1-based line number when the finding is in text; null for a file name. */
  line: number | null;
  kind: SecretKind;
  /** Short redacted excerpt, never the full secret. */
  redacted: string;
}

export interface SecretScanResult {
  root: string;
  filesScanned: number;
  findings: SecretFinding[];
  ok: boolean;
  skipped: Array<{ file: string; reason: string }>;
}

export const CANARY_PREFIX = 'JOURNEY_CANARY_';

const TEXT_EXTENSIONS = new Set([
  '.json',
  '.jsonl',
  '.log',
  '.txt',
  '.md',
  '.html',
  '.htm',
  '.xml',
  '.yml',
  '.yaml',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.svg',
  '.csv',
  '.srt',
  '.vtt',
]);
const BINARY_MEDIA_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.mp4',
  '.webm',
  '.gif',
  '.mov',
]);
const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;

/** Seed a deterministic synthetic secret value that is safe to commit in tests. */
export function seedCanaryToken(label = 'default'): string {
  const safe = label.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'default';
  return `${CANARY_PREFIX}${safe}_9f4c2a7e1b8d`;
}

/** A small set of synthetic credentials for tests, docs and self-checks. */
export function seedFakeSecrets(): Array<{ kind: SecretKind; value: string }> {
  return [
    { kind: 'canary-token', value: seedCanaryToken('url') },
    { kind: 'bearer-token', value: 'Bearer fake-token-1234567890abcdef' },
    {
      kind: 'jwt',
      // Assembled at runtime so no complete token-shaped literal is committed.
      value: [
        'eyJhbGciOiJIUzI1NiJ9',
        'eyJzdWIiOiJqb3VybmV5Iiwic2NvcGUiOiJkZW1vIn0',
        'c2VlZC1ub3QtcmVhbC1zaWduYXR1cmU',
      ].join('.'),
    },
    { kind: 'sensitive-parameter', value: 'password=fake-p4ssw0rd' },
    { kind: 'credential-url', value: 'https://user:fake-pass@app.example.test/path' },
    { kind: 'email', value: 'demo-user@example.test' },
  ];
}

const PATTERNS: Array<{ kind: SecretKind; expression: RegExp; replace: number }> = [
  {
    kind: 'canary-token',
    expression: new RegExp(`${CANARY_PREFIX}[A-Za-z0-9_-]{4,}`, 'g'),
    replace: 1,
  },
  { kind: 'private-key', expression: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, replace: 0 },
  {
    kind: 'jwt',
    expression: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: 0,
  },
  { kind: 'bearer-token', expression: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, replace: 0 },
  {
    kind: 'credential-url',
    expression: /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@[^\s/]+/gi,
    replace: 0,
  },
  {
    kind: 'sensitive-parameter',
    expression:
      /(?:[?&"']|\b)((?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?token|auth|session|refresh[_-]?token)["']?\s*[=:]\s*["']?)([^&"'\s<>]+)/gi,
    replace: 2,
  },
  {
    kind: 'email',
    expression: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: 0,
  },
];

function redactMatch(kind: SecretKind, value: string): string {
  if (kind === 'private-key') return value;
  if (kind === 'canary-token') return `${value.slice(0, 16)}…[redacted]`;
  if (kind === 'sensitive-parameter') return '[redacted]';
  if (kind === 'email') {
    const [user = '', domain = ''] = value.split('@');
    return `${user.slice(0, 1)}***@${domain}`;
  }
  return `${value.slice(0, 8)}…[redacted ${kind}]`;
}

function scanLine(line: string): Array<{ kind: SecretKind; redacted: string }> {
  const found: Array<{ kind: SecretKind; redacted: string }> = [];
  for (const pattern of PATTERNS) {
    pattern.expression.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.expression.exec(line)) !== null) {
      const raw = match[pattern.replace] ?? match[0];
      if (raw.length === 0) continue;
      found.push({ kind: pattern.kind, redacted: redactMatch(pattern.kind, raw) });
      if (match[0].length === 0) pattern.expression.lastIndex += 1;
    }
  }
  return found;
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** Scan one text string for secret kinds and return redacted matches with 1-based lines. */
export function scanText(text: string, file = '<memory>'): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const hit of scanLine(line)) {
      findings.push({ file, line: index + 1, kind: hit.kind, redacted: hit.redacted });
    }
  });
  return findings;
}

/** Scan an HTML fragment (DOM text, captions) for secret-looking values. */
export function scanHtml(html: string, file = '<html>'): SecretFinding[] {
  // Decode the three entities that hide '@' or '&' in one pass. Repeated
  // replace calls would double-unescape values such as "&amp;#64;".
  const decoded = html.replace(/&(amp|#64|#x40);/gi, (match, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'amp':
        return '&';
      case '#64':
      case '#x40':
        return '@';
      default:
        return match;
    }
  });
  return scanText(decoded, file);
}

/** Scan a file or directory tree. Media frames are listed as skipped, not claimed safe. */
export function scanArtifacts(root: string): SecretScanResult {
  const findings: SecretFinding[] = [];
  const skipped: Array<{ file: string; reason: string }> = [];
  let filesScanned = 0;

  if (!existsSync(root)) {
    throw new Error(`Scan path does not exist: ${root}`);
  }

  const visit = (path: string): void => {
    const info = statSync(path);
    const relativePath = path === root ? basename(path) : toPosix(relative(root, path));
    if (info.isDirectory()) {
      for (const entry of readdirSync(path).sort()) visit(join(path, entry));
      return;
    }
    const lower = path.toLowerCase();
    for (const hit of scanLine(relativePath)) {
      findings.push({
        file: relativePath,
        line: null,
        kind: hit.kind,
        redacted: hit.redacted,
      });
    }
    const extension = /\.[A-Za-z0-9]+$/.exec(lower)?.[0] ?? '';
    if (BINARY_MEDIA_EXTENSIONS.has(extension)) {
      skipped.push({
        file: relativePath,
        reason: 'binary media: frame/screenshot text is not OCR-scanned in this build',
      });
      return;
    }
    if (!TEXT_EXTENSIONS.has(extension) && relativePath !== '') {
      skipped.push({ file: relativePath, reason: 'unsupported file type' });
      return;
    }
    if (info.size > MAX_TEXT_FILE_BYTES) {
      skipped.push({ file: relativePath, reason: 'file exceeds the 8 MiB text scan limit' });
      return;
    }
    filesScanned += 1;
    const text = readFileSync(path, 'utf8');
    lines: for (const finding of scanText(text, relativePath)) {
      // File names were scanned above; keep the content findings.
      findings.push(finding);
      if (findings.length > 5_000) break lines;
    }
  };

  visit(root);
  return { root, filesScanned, findings, ok: findings.length === 0, skipped };
}

export type RedactionSurface =
  'url' | 'json-artifacts' | 'logs' | 'captions' | 'html' | 'file-names' | 'screenshots';

export interface RedactionPreview {
  /** Redacted preview text for one source string. */
  preview: string;
  findings: SecretFinding[];
}

/**
 * Produce a redacted preview for a string (URL, caption, log line or HTML).
 * Existing secret-looking spans are replaced with stable placeholders.
 */
export function previewRedaction(value: string, file = '<preview>'): RedactionPreview {
  let preview = value;
  const findings: SecretFinding[] = [];
  for (const pattern of PATTERNS) {
    preview = preview.replace(pattern.expression, (...args) => {
      const match = args[0] as string;
      const groups = args.slice(1, -2) as Array<string | undefined>;
      const raw = groups[pattern.replace - 1] ?? match;
      findings.push({
        file,
        line: null,
        kind: pattern.kind,
        redacted: redactMatch(pattern.kind, raw),
      });
      if (pattern.kind === 'sensitive-parameter') {
        const prefix = groups[0] ?? '';
        return `${prefix}[redacted]`;
      }
      if (pattern.kind === 'email') {
        const [user = '', domain = ''] = match.split('@');
        return `${user.slice(0, 1)}***@${domain}`;
      }
      return '[redacted]';
    });
  }
  return { preview, findings };
}

export interface SurfaceCoverage {
  surface: RedactionSurface;
  status: 'covered' | 'partial' | 'unverifiable';
  note: string;
}

export interface RedactionVerification {
  ok: boolean;
  surfaces: SurfaceCoverage[];
  skipped: Array<{ file: string; reason: string }>;
  findings: SecretFinding[];
}

const SURFACES: Record<RedactionSurface, SurfaceCoverage> = {
  url: {
    surface: 'url',
    status: 'covered',
    note: 'URL userinfo and sensitive query values are redacted.',
  },
  'json-artifacts': {
    surface: 'json-artifacts',
    status: 'covered',
    note: 'Run manifests, timelines and projects are text-scanned.',
  },
  logs: { surface: 'logs', status: 'covered', note: 'Text logs are line-scanned.' },
  captions: {
    surface: 'captions',
    status: 'covered',
    note: 'Caption and overlay text is scanned.',
  },
  html: { surface: 'html', status: 'covered', note: 'Reports and HTML fragments are scanned.' },
  'file-names': {
    surface: 'file-names',
    status: 'covered',
    note: 'Artifact file names are scanned.',
  },
  screenshots: {
    surface: 'screenshots',
    status: 'unverifiable',
    note: 'Frame and screenshot pixels are not OCR-scanned in this build; review them manually.',
  },
};

/**
 * Verify a directory tree against a required surface list. Fails closed when
 * a required surface cannot be verified (for example screenshot redaction).
 */
export function verifyRedaction(
  root: string,
  options: { required?: readonly RedactionSurface[] } = {},
): RedactionVerification {
  const result = scanArtifacts(root);
  const required = options.required ?? ['json-artifacts', 'logs'];
  const surfaces = Object.values(SURFACES).map((surface) => ({ ...surface }));
  const skippedReasons = new Set(result.skipped.map((entry) => entry.reason));
  const hasMediaSkip = [...skippedReasons].some((reason) => reason.startsWith('binary media'));
  const screenshot = surfaces.find((surface) => surface.surface === 'screenshots');
  if (screenshot && hasMediaSkip) {
    screenshot.status = 'unverifiable';
  }
  const unverifiableRequired = required.some((surface) => {
    const coverage = surfaces.find((entry) => entry.surface === surface);
    return coverage === undefined || coverage.status !== 'covered';
  });
  return {
    ok: result.findings.length === 0 && !unverifiableRequired,
    surfaces,
    skipped: result.skipped,
    findings: result.findings,
  };
}
