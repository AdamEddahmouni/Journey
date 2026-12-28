/** Stage a single cross-platform npm distribution from built workspace outputs. */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? process.cwd());
const stage = join(process.cwd(), 'artifacts/npm-release/package');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const version = readJson(join(root, 'package.json')).version;
if (existsSync(stage)) throw new Error('Use a fresh artifacts/npm-release/package directory');

const workspaces = [
  ['apps/cli', 'cli', ['dist']],
  ['packages/core', 'core', ['dist']],
  ['packages/protocol', 'protocol', ['dist']],
  ['apps/studio', 'studio', ['dist', 'dist-server']],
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
    '**Turn real browser workflows into repeatable product demos.**',
    '',
    'Journey records Chromium walkthroughs as editable projects, replays the saved steps, and',
    'exports MP4, WebM or GIF locally. Use the CLI, Journey Studio, or the optional MCP adapter.',
    '',
    '[Watch the demo](https://adameddahmouni.github.io/Journey/) · [Source code](https://github.com/AdamEddahmouni/Journey) · [Documentation](https://github.com/AdamEddahmouni/Journey/tree/main/docs)',
    '',
    '## Install',
    '',
    'The npm package is `journey-demo`; the installed command is `journey`.',
    '',
    '```sh',
    'npm install -g journey-demo@' + version,
    'npx --yes playwright@' + dependencies.playwright + ' install chromium',
    'journey doctor',
    'journey studio',
    '```',
    '',
    'Requires Node.js 22.13+, 24 or 26. Browser capture requires Chromium; video export requires',
    'FFmpeg and ffprobe on PATH. See the [compatibility matrix](https://github.com/AdamEddahmouni/Journey/blob/main/docs/product/compatibility.md).',
    '',
    '## Try the CLI',
    '',
    '```sh',
    'npx journey-demo@' + version + ' --help',
    'journey init',
    'journey validate demo.journey.json',
    '```',
    '',
    'To record an application you control, start it locally, then inspect and validate a plan:',
    '',
    '```sh',
    'journey plan http://localhost:3000 --goal "Show the onboarding flow" -o demo.journey.json',
    'journey validate demo.journey.json',
    'journey record demo.journey.json',
    '```',
    '',
    'Review the plan before recording. Use disposable data or an environment you own: recorded',
    'actions can modify an application. The Studio editor lets you adjust steps and export locally.',
    '',
    '## Learn more',
    '',
    '- [Quick start](https://github.com/AdamEddahmouni/Journey/blob/main/docs/usage/quick-start.md)',
    '- [CLI reference](https://github.com/AdamEddahmouni/Journey/blob/main/docs/usage/cli-reference.md)',
    '- [Studio](https://github.com/AdamEddahmouni/Journey/blob/main/docs/usage/studio.md)',
    '- [Report a bug](https://github.com/AdamEddahmouni/Journey/issues)',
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
      files: ['cli', 'core', 'protocol', 'studio', 'LICENSE', 'NOTICE', 'README.md'],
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
console.log('Staged journey-demo@' + version + ' at ' + stage);
