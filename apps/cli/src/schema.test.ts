import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-schema-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe('journey schema', () => {
  it('prints the v1 JSON Schema by default', async () => {
    const writes: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    await createProgram().parseAsync(['node', 'journey', 'schema']);
    const schema = JSON.parse(writes.join('')) as Record<string, unknown>;
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.title).toBe('Journey project (schemaVersion 1)');
    expect((schema.properties as Record<string, unknown>).schemaVersion).toBeDefined();
  });

  it('writes the v2 schema to a file and reports the output', async () => {
    const root = tempDir();
    const output = join(root, 'nested', 'desktop.schema.json');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node',
      'journey',
      'schema',
      '--schema-version',
      '2',
      '--out',
      output,
    ]);
    const schema = JSON.parse(readFileSync(output, 'utf8')) as Record<string, unknown>;
    expect(schema.title).toBe('Journey desktop project (schemaVersion 2)');
    expect(log.mock.calls.flat().join('\n')).toContain(`Wrote project JSON Schema v2 to ${output}`);
  });

  it('rejects an unknown schema version', async () => {
    await expect(
      createProgram().parseAsync(['node', 'journey', 'schema', '--schema-version', '3']),
    ).rejects.toThrow(/Unknown project schema version "3"/);
  });

  it('requires --out in CI mode so stdout stays one JSON document', async () => {
    await expect(createProgram().parseAsync(['node', 'journey', 'schema', '--ci'])).rejects.toThrow(
      /Use --out <file>/,
    );
  });
});
