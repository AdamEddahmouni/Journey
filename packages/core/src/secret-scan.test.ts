import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CANARY_PREFIX,
  previewRedaction,
  scanArtifacts,
  scanHtml,
  scanText,
  seedCanaryToken,
  seedFakeSecrets,
  verifyRedaction,
} from './secret-scan.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-scan-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('secret seeding and scanning', () => {
  it('seeds deterministic synthetic canary tokens', () => {
    expect(seedCanaryToken('demo')).toBe(`${CANARY_PREFIX}demo_9f4c2a7e1b8d`);
    expect(seedCanaryToken('demo')).toBe(seedCanaryToken('demo'));
    expect(seedCanaryToken('weird label!')).toMatch(/^JOURNEY_CANARY_weirdlabel_/);
  });

  it('finds synthetic credentials in URLs, JSON, logs and captions', () => {
    const secrets = seedFakeSecrets();
    const kinds = secrets.map((entry) => entry.kind);
    expect(new Set(kinds)).toEqual(
      new Set([
        'canary-token',
        'bearer-token',
        'jwt',
        'sensitive-parameter',
        'credential-url',
        'email',
      ]),
    );
    for (const secret of secrets) {
      const findings = scanText(`prefix ${secret.value} suffix`, 'sample.txt');
      expect(
        findings.some((finding) => finding.kind === secret.kind),
        secret.kind,
      ).toBe(true);
    }
    const html = `<p>Contact demo-user@example.test</p><a href="?token=${seedCanaryToken('cap')}">x</a>`;
    const findings = scanHtml(html, 'page.html');
    expect(findings.map((finding) => finding.kind)).toContain('canary-token');
    expect(findings.map((finding) => finding.kind)).toContain('email');
    const privateKey = scanText('-----BEGIN RSA PRIVATE KEY-----\nabc', 'key.txt');
    expect(privateKey[0]?.kind).toBe('private-key');
  });

  it('decodes HTML entities once so double-encoded values stay hidden', () => {
    expect(scanHtml('<p>demo-user&#64;example.test</p>').some((hit) => hit.kind === 'email')).toBe(
      true,
    );
    expect(
      scanHtml('<p>demo-user&amp;#64;example.test</p>').some((hit) => hit.kind === 'email'),
    ).toBe(false);
  });

  it('redacts findings and previews without echoing full secret values', () => {
    const canary = seedCanaryToken('preview');
    const preview = previewRedaction(
      `https://user:fake-pass@app.example.test/run?token=${canary}&tab=2`,
    );
    expect(preview.preview).toContain('[redacted]');
    expect(preview.preview).not.toContain('fake-pass');
    expect(preview.preview).not.toContain(canary.split('_').pop());
    expect(preview.preview).toContain('tab=2');
    expect(preview.findings.map((finding) => finding.kind)).toContain('canary-token');
    const findings = scanText(`token=${canary}`, 'file.txt');
    expect(JSON.stringify(findings)).not.toContain(canary);
    expect(findings[0]?.redacted).toContain('…[redacted]');
  });

  it('scans a directory tree, skips media honestly and reports leaks by file and line', () => {
    const dir = tempDir();
    const runDir = join(dir, 'run');
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const canary = seedCanaryToken('artifact');
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify(
        { status: 'completed', guard: [{ url: `http://app.test/?token=${canary}` }] },
        null,
        2,
      ),
    );
    writeFileSync(
      join(runDir, 'capture.log'),
      `line one\nAuthorization: Bearer fake-token-1234567890abcdef\n`,
    );
    writeFileSync(join(runDir, 'frames', '001.png'), 'not-a-real-image');
    writeFileSync(join(runDir, `${canary}.txt`), 'clean');

    const result = scanArtifacts(dir);
    expect(result.ok).toBe(false);
    expect(result.findings.some((finding) => finding.file === 'run/run.json')).toBe(true);
    expect(
      result.findings.some(
        (finding) => finding.file === 'run/capture.log' && finding.kind === 'bearer-token',
      ),
    ).toBe(true);
    expect(
      result.findings.some(
        (finding) =>
          finding.file.includes(canary) && finding.line === null && finding.kind === 'canary-token',
      ),
    ).toBe(true);
    expect(result.skipped.some((entry) => entry.file === 'run/frames/001.png')).toBe(true);
    // The file name is the location of the leak; every reported value is redacted.
    expect(result.findings.map((finding) => finding.redacted).join('|')).not.toContain(canary);
  });

  it('scans a single file root', () => {
    const dir = tempDir();
    const file = join(dir, 'note.txt');
    writeFileSync(file, `x ${seedCanaryToken('single')}\n`);
    const result = scanArtifacts(file);
    expect(result.findings[0]?.file).toBe('note.txt');
    expect(result.ok).toBe(false);
  });

  it('fails closed when a required surface is unverifiable', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'run.json'), '{"ok":true}\n');
    const clean = verifyRedaction(dir, { required: ['json-artifacts', 'logs'] });
    expect(clean.ok).toBe(true);
    expect(clean.surfaces.find((surface) => surface.surface === 'screenshots')?.status).toBe(
      'unverifiable',
    );

    writeFileSync(join(dir, 'frame.png'), 'binary-ish');
    const withMedia = verifyRedaction(dir, { required: ['json-artifacts'] });
    expect(withMedia.ok).toBe(true);
    const requiredScreenshots = verifyRedaction(dir, { required: ['screenshots'] });
    expect(requiredScreenshots.ok).toBe(false);

    writeFileSync(join(dir, 'leak.log'), `token=${seedCanaryToken('leak')}\n`);
    const leaky = verifyRedaction(dir, { required: ['logs'] });
    expect(leaky.ok).toBe(false);
    expect(leaky.findings.length).toBeGreaterThan(0);
  });
});
