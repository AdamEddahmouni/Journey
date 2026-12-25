/**
 * Read-only repository intelligence (v0.4.0 foundation) - isolated prototype.
 *
 * It answers, deterministically and without a model: what kind of application
 * is this, where are its routes, which routes changed in a revision range, and
 * which existing Journey projects already demonstrate them. It never executes
 * a discovered command: a script in a manifest is data, not authorization.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export interface RepositoryProfile {
  root: string;
  name: string | null;
  framework: string | null;
  /** Declared scripts, as data. Never executed by this module. */
  devCommands: string[];
  entrypoints: string[];
  routes: Array<{ route: string; file: string }>;
}

const ROUTE_PATTERNS: Array<{ pattern: RegExp; route: (file: string) => string }> = [
  // Next.js App Router: app/**/page.tsx -> /segment
  { pattern: /(^|\/)app\/(.+\/)?page\.(t|j)sx?$/, route: (file) => routeFromAppRouter(file) },
  // Next.js Pages Router: pages/**/*.tsx -> /segment
  { pattern: /(^|\/)pages\/(.+)\.(t|j)sx?$/, route: (file) => routeFromPages(file) },
  // Vite/React Router style: src/routes/**/*.tsx or src/pages/**/*.tsx
  { pattern: /(^|\/)src\/(routes|pages)\/(.+)\.(t|j)sx?$/, route: (file) => routeFromSrc(file) },
  // Vue Router style
  { pattern: /(^|\/)src\/views\/(.+)\.vue$/, route: (file) => routeFromSrc(file) },
  // SvelteKit: src/routes/**/+page.svelte
  {
    pattern: /(^|\/)src\/routes\/(.+\/)?\+page\.(svelte|tsx?)$/,
    route: (file) => routeFromSvelte(file),
  },
];

function posix(path: string): string {
  return path.split(sep).join('/');
}

function trimIndex(segments: string[]): string[] {
  return segments.filter((segment) => segment !== 'index');
}

function routeFromAppRouter(file: string): string {
  const parts = posix(file).split('/');
  const app = parts.indexOf('app');
  const segments = parts.slice(app + 1, -1).filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${trimIndex(segments).join('/')}`.replace(/\/$/, '') || '/';
}

function routeFromPages(file: string): string {
  const parts = posix(file).split('/');
  const pages = parts.indexOf('pages');
  const segments = parts.slice(pages + 1, -1);
  return `/${trimIndex(segments).join('/')}`.replace(/\/$/, '') || '/';
}

function routeFromSrc(file: string): string {
  const parts = posix(file).split('/');
  const marker = parts.findIndex((part) => ['routes', 'pages', 'views'].includes(part));
  const segments = parts.slice(marker + 1, -1);
  return `/${trimIndex(segments).join('/')}`.replace(/\/$/, '') || '/';
}

function routeFromSvelte(file: string): string {
  const parts = posix(file).split('/');
  const routes = parts.indexOf('routes');
  const segments = parts.slice(routes + 1, -1).filter((segment) => !segment.startsWith('('));
  return `/${segments.join('/')}`.replace(/\/$/, '') || '/';
}

/** Bounds: a prototype must not walk an arbitrarily large tree. */
const MAX_WALK_ENTRIES = 20_000;
const MAX_WALK_DEPTH = 24;

function walk(directory: string, base = directory, found: string[] = [], depth = 0): string[] {
  if (depth > MAX_WALK_DEPTH || found.length >= MAX_WALK_ENTRIES) return found;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (found.length >= MAX_WALK_ENTRIES) break;
    if (['node_modules', '.git', 'dist', 'build', 'artifacts', '.next'].includes(entry.name)) {
      continue;
    }
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, base, found, depth + 1);
    else found.push(posix(relative(base, path)));
  }
  return found;
}

function readManifest(root: string): Record<string, unknown> {
  const manifestPath = join(root, 'package.json');
  if (!existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch (cause) {
    throw new Error(
      `package.json in ${root} is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

/** A revision is one plain argument, never an option that git would consume. */
function revision(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._~^/@-]*$/.test(value)) {
    throw new Error(`Invalid git revision "${value}".`);
  }
  return value;
}

/** Read the repository shape. Pure filesystem inspection; nothing is run. */
export function inspectRepository(root: string): RepositoryProfile {
  const manifest = readManifest(root) as {
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const frameworks: Array<[string, string[]]> = [
    ['next', ['next']],
    ['expo', ['expo']],
    ['astro', ['astro']],
    ['svelte', ['svelte', '@sveltejs/kit']],
    ['vue', ['vue']],
    ['react', ['react']],
    ['vite', ['vite']],
  ];
  const framework =
    frameworks.find(([, names]) => names.some((name) => dependencies[name]))?.[0] ?? null;
  const devCommands = Object.entries(manifest.scripts ?? {})
    .filter(([name]) => /^(dev|start|serve|develop)/.test(name))
    .map(([name, command]) => `${name}: ${command}`);
  const files = walk(root);
  const routes = files.flatMap((file) => {
    for (const { pattern, route } of ROUTE_PATTERNS) {
      if (pattern.test(file)) return [{ route: route(file), file }];
    }
    return [];
  });
  const entrypoints = files.filter(
    (file) => /(^|\/)(main|index|app)\.(t|j)sx?$/.test(file) && !/routes|pages/.test(file),
  );
  return {
    root,
    name: manifest.name ?? null,
    framework,
    devCommands,
    entrypoints: entrypoints.slice(0, 10),
    routes: routes.sort((a, b) => a.route.localeCompare(b.route)),
  };
}

/** Files changed between two revisions, read-only through `git diff`. */
export function changedFiles(root: string, base: string, head = 'HEAD'): string[] {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', `${revision(base)}...${revision(head)}`],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(posix);
}

export interface RepositoryChanges {
  changedFiles: string[];
  /** Routes whose own file changed. */
  changedRoutes: Array<{ route: string; file: string }>;
  /** Routes that import a changed component (one static import level). */
  affectedRoutes: Array<{ route: string; file: string; via: string }>;
  /** Existing Journey projects, with their target. */
  demonstrations: Array<{
    file: string;
    name: string | null;
    target: string | null;
    steps: number;
  }>;
  /** Structured evidence, not a model's opinion. */
  objective: string | null;
}

/** Map a revision range onto routes, affected routes and existing demonstrations. */
export function analyzeChanges(root: string, base: string, head = 'HEAD'): RepositoryChanges {
  const profile = inspectRepository(root);
  const changed = changedFiles(root, base, head);
  const changedSet = new Set(changed);
  const changedRoutes = profile.routes.filter(({ file }) => changedSet.has(file));

  // One static import level: a changed component affects a route that imports
  // it by literal path. Dynamic imports and aliases are out of scope.
  const affectedRoutes: RepositoryChanges['affectedRoutes'] = [];
  for (const route of profile.routes) {
    if (changedSet.has(route.file)) continue;
    const source = readFileSync(join(root, route.file), 'utf8');
    for (const file of changed) {
      const stem = file
        .replace(/\.(t|j)sx?$/, '')
        .split('/')
        .pop();
      if (!stem) continue;
      const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`from\\s+['"][^'"]*${escaped}['"]`).test(source)) {
        affectedRoutes.push({ route: route.route, file: route.file, via: file });
        break;
      }
    }
  }

  const demonstrations = walk(root)
    .filter((file) => file.endsWith('.journey.json'))
    .map((file) => {
      try {
        const project = JSON.parse(readFileSync(join(root, file), 'utf8')) as {
          name?: string;
          target?: { url?: string };
          steps?: unknown[];
        };
        return {
          file,
          name: project.name ?? null,
          target: project.target?.url ?? null,
          steps: project.steps?.length ?? 0,
        };
      } catch {
        return { file, name: null, target: null, steps: 0 };
      }
    });

  const routes = [...new Set([...changedRoutes, ...affectedRoutes].map((entry) => entry.route))];
  const objective =
    routes.length === 0 ? null : `Demonstrate the changed functionality on ${routes.join(', ')}.`;
  return { changedFiles: changed, changedRoutes, affectedRoutes, demonstrations, objective };
}
