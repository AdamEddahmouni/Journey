/** Stage a single cross-platform npm distribution from built workspace outputs. */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? process.cwd());
const stage = join(process.cwd(), 'artifacts/npm-release/package');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const version = readJson(join(root, 'package.json')).version;
if (existsSync(stage)) throw new Error('Use a fresh artifacts/npm-release/package directory');

const workspaces = [
  // `demo` ships the compact Signal fixture used by `journey demo`.
  ['apps/cli', 'cli', ['dist', 'demo']],
  ['packages/core', 'core', ['dist']],
  ['packages/protocol', 'protocol', ['dist']],
  ['apps/studio', 'studio', ['dist', 'dist-server', 'assets']],
];
const imports = {
  '#journey/core': './core/dist/index.js',
  '#journey/protocol': './protocol/dist/index.js',
  '#journey/studio/server': './studio/dist-server/server/app.js',
};
const dependencies = {};
for (const [source, dest, dirs] of workspaces) {
  const manifest = readJson(join(root, source, 'package.json'));
  if (manifest.version !== version) throw new Error('Workspace version mismatch: ' + source);
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (range === 'workspace:*') {
      if (!workspaces.some(([path]) => readJson(join(root, path, 'package.json')).name === name)) {
        throw new Error('Unrecognized workspace dependency: ' + name);
      }
      continue;
    }
    if (range.startsWith('workspace:') || name.startsWith('@journey/')) {
      throw new Error('Unexpected private dependency: ' + name);
    }
    const installed = readJson(join(root, source, 'node_modules', name, 'package.json'));
    if (dependencies[name] && dependencies[name] !== installed.version) {
      throw new Error('Conflicting installed versions: ' + name);
    }
    dependencies[name] = installed.version;
  }
  mkdirSync(join(stage, dest), { recursive: true });
  for (const dir of dirs)
    cpSync(join(root, source, dir), join(stage, dest, dir), { recursive: true });
}

function rewrite(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) rewrite(path);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) {
      const source = readFileSync(path, 'utf8');
      const rewritten = source.replace(/(['"])@journey\/([^'"\r\n]+)\1/g, (match, quote, name) => {
        const mapped = '#journey/' + name;
        if (!Object.hasOwn(imports, mapped)) throw new Error('Unknown internal import: ' + match);
        return quote + mapped + quote;
      });
      if (source !== rewritten) writeFileSync(path, rewritten);
    }
  }
}
for (const [, dest] of workspaces) rewrite(join(stage, dest));
for (const target of Object.values(imports)) {
  if (!existsSync(join(stage, target))) throw new Error('Missing build output: ' + target);
}
const exactVersion = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
for (const [name, resolved] of Object.entries(dependencies)) {
  if (!exactVersion.test(resolved)) {
    throw new Error('Dependency ' + name + ' must be an exact version, got ' + resolved);
  }
}
if (!dependencies.playwright) throw new Error('playwright must be included in staged dependencies');
for (const name of ['LICENSE', 'NOTICE']) cpSync(join(root, name), join(stage, name));
writeFileSync(
  join(stage, 'README.md'),
  [
    '# Journey',
    '',
    'Open-source browser walkthroughs and local video exports.',
    '',
    '    npx journey-demo --help',
    '    npm install -g journey-demo',
    '    npx --yes playwright@' + dependencies.playwright + ' install chromium',
    '    journey doctor',
    '    journey demo',
    '    journey studio',
    '',
    'Browser capture requires Chromium. Video exports require FFmpeg and ffprobe on PATH.',
    '',
    '[Installation guide and source](https://github.com/AdamEddahmouni/Journey)',
    '',
    'Apache-2.0. See LICENSE and NOTICE.',
    '',
  ].join('\n'),
);

writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: 'journey-demo',
      version,
      description: 'Turn browser workflows into repeatable product demos and cinematic video.',
      license: 'Apache-2.0',
      type: 'module',
      engines: readJson(join(root, 'apps/cli/package.json')).engines,
      bin: { journey: './cli/dist/bin.js' },
      imports,
      files: [
        'cli',
        'core',
        'protocol',
        'studio',
        'LICENSE',
        'NOTICE',
        'README.md',
        'npm-shrinkwrap.json',
      ],
      dependencies: Object.fromEntries(
        Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)),
      ),
      repository: { type: 'git', url: 'git+https://github.com/AdamEddahmouni/Journey.git' },
      homepage: 'https://adameddahmouni.github.io/Journey/',
      bugs: { url: 'https://github.com/AdamEddahmouni/Journey/issues' },
      keywords: [
        'journey',
        'product-demo',
        'browser-automation',
        'screen-recording',
        'playwright',
        'video',
      ],
      publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
    },
    null,
    2,
  ) + '\n',
);

// Resolve the full production graph with npm itself and publish it as
// npm-shrinkwrap.json. The npm registry sets `_hasShrinkwrap` from this file,
// so consumer installs use the pinned transitive versions instead of
// re-resolving dependency ranges (for example @fastify/static -> glob ->
// minimatch). pnpm overrides in the workspace cannot affect a consumer's npm
// installation, so this is the supported pin for the published distribution.
const npm = spawnSync(
  'npm',
  [
    'install',
    '--package-lock-only',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org/',
  ],
  { cwd: stage, encoding: 'utf8', shell: process.platform === 'win32' },
);
if (npm.status !== 0) {
  throw new Error(
    'npm could not resolve the distribution graph: ' +
      (npm.stderr || npm.stdout || 'unknown error'),
  );
}
const lockPath = join(stage, 'package-lock.json');
const shrinkwrapPath = join(stage, 'npm-shrinkwrap.json');
if (!existsSync(lockPath)) throw new Error('npm did not write package-lock.json');
renameSync(lockPath, shrinkwrapPath);
const shrinkwrap = readJson(shrinkwrapPath);
if (shrinkwrap.lockfileVersion !== 3) {
  throw new Error('npm-shrinkwrap.json must be lockfile version 3');
}
const rootEntry = shrinkwrap.packages?.[''];
if (!rootEntry || rootEntry.name !== 'journey-demo' || rootEntry.version !== version) {
  throw new Error('npm-shrinkwrap.json root does not match journey-demo@' + version);
}
const pinned = new Map();
for (const [path, entry] of Object.entries(shrinkwrap.packages)) {
  if (path === '') continue;
  if (!path.startsWith('node_modules/') || !entry || typeof entry !== 'object') {
    throw new Error('Unexpected npm-shrinkwrap.json entry: ' + path);
  }
  if (entry.link) throw new Error('npm-shrinkwrap.json must not contain links: ' + path);
  const name =
    typeof entry.name === 'string'
      ? entry.name
      : path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  if (name === 'journey-demo' || name.startsWith('@journey/')) {
    throw new Error('npm-shrinkwrap.json contains a private package: ' + name);
  }
  if (typeof entry.version !== 'string' || !exactVersion.test(entry.version)) {
    throw new Error('npm-shrinkwrap.json entry has no exact version: ' + path);
  }
  if (
    typeof entry.resolved !== 'string' ||
    !entry.resolved.startsWith('https://registry.npmjs.org/')
  ) {
    throw new Error('npm-shrinkwrap.json entry is not from the public npm registry: ' + path);
  }
  if (typeof entry.integrity !== 'string' || !entry.integrity.startsWith('sha512-')) {
    throw new Error('npm-shrinkwrap.json entry has no sha512 integrity: ' + path);
  }
  pinned.set(path, { name, version: entry.version });
}
for (const [name, pinnedVersion] of Object.entries(dependencies)) {
  const entry = pinned.get('node_modules/' + name);
  if (!entry) throw new Error('npm-shrinkwrap.json is missing direct dependency ' + name);
  if (entry.name !== name || entry.version !== pinnedVersion) {
    throw new Error(
      `npm-shrinkwrap.json resolves ${name} to ${entry.version}, expected ${pinnedVersion}`,
    );
  }
}
console.log('Staged journey-demo@' + version + ' at ' + stage);
console.log('Pinned ' + pinned.size + ' npm packages in npm-shrinkwrap.json');
