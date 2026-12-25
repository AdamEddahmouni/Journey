import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeChanges, changedFiles, inspectRepository } from './index.js';

const directory = mkdtempSync(join(tmpdir(), 'journey-repo-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function write(path: string, contents: string): void {
  mkdirSync(join(directory, path, '..'), { recursive: true });
  writeFileSync(join(directory, path), contents);
}

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: directory, stdio: 'ignore' });
}

describe('repository intelligence', () => {
  it('detects the app shape, changed routes and existing demonstrations', () => {
    write(
      'package.json',
      JSON.stringify({
        name: 'demo-shop',
        scripts: { dev: 'vite', test: 'vitest' },
        dependencies: { react: '18.0.0' },
      }),
    );
    write(
      'app/pricing/page.tsx',
      "import { PriceTable } from '../../components/price-table';\nexport default function Page() { return <PriceTable />; }\n",
    );
    write('app/about/page.tsx', 'export default function Page() { return <p>About</p>; }\n');
    write('components/price-table.tsx', 'export function PriceTable() { return <table />; }\n');
    write(
      'app/pricing/pricing.journey.json',
      JSON.stringify({
        schemaVersion: 1,
        name: 'Pricing demo',
        target: { url: 'http://localhost:3000' },
        presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [{ id: 'a', action: 'navigate', url: 'http://localhost:3000/pricing' }],
      }),
    );
    git('init');
    git('config', 'user.email', 'probe@example.test');
    git('config', 'user.name', 'Probe');
    git('add', '-A');
    git('commit', '-m', 'initial');
    write(
      'components/price-table.tsx',
      'export function PriceTable() { return <table className="x" />; }\n',
    );
    git('add', '-A');
    git('commit', '-m', 'change the price table');

    const profile = inspectRepository(directory);
    expect(profile.framework).toBe('react');
    expect(profile.devCommands).toEqual(['dev: vite']);
    expect(profile.routes.map((entry) => entry.route).sort()).toEqual(['/about', '/pricing']);

    expect(changedFiles(directory, 'HEAD~1', 'HEAD')).toEqual(['components/price-table.tsx']);
    const changes = analyzeChanges(directory, 'HEAD~1', 'HEAD');
    expect(changes.changedRoutes).toEqual([]);
    expect(changes.affectedRoutes).toEqual([
      { route: '/pricing', file: 'app/pricing/page.tsx', via: 'components/price-table.tsx' },
    ]);
    expect(changes.demonstrations.map((entry) => entry.name)).toEqual(['Pricing demo']);
    expect(changes.objective).toContain('/pricing');
  });

  it('reports a missing manifest without running anything', () => {
    const empty = mkdtempSync(join(tmpdir(), 'journey-repo-empty-'));
    try {
      const profile = inspectRepository(empty);
      expect(profile.name).toBeNull();
      expect(profile.framework).toBeNull();
      expect(profile.devCommands).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
