#!/usr/bin/env node
/**
 * Documentation consistency for Journey.
 *
 *   node scripts/docs.mjs check   validate the documentation set
 *   node scripts/docs.mjs sync    regenerate the generated sections
 *
 * Generated content (never edited by hand):
 * - the version badge in README.md
 * - the release table and document index in docs/README.md
 * - the decision index in docs/decisions/README.md
 * - the engineering index in docs/engineering/README.md
 * - docs/engineering/status.md
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import prettier from 'prettier';

import { cliDocumentationProblems, readNumericConstants } from './lib/cli-docs.mjs';
import {
  checkLinks,
  extractLinkTargets,
  markdownFiles,
  validateAdrFiles,
  validateDiscussionTemplates,
  validateManifest,
  validateReleases,
} from './lib/docs.mjs';
import {
  exists,
  manifests,
  productVersion,
  read,
  readmeVersion,
  root,
  setReadmeVersion,
  versionSources,
} from './lib/repo.mjs';

const command = process.argv[2] ?? 'check';
if (!['check', 'sync'].includes(command)) {
  console.error('usage: node scripts/docs.mjs <check|sync>');
  process.exit(2);
}

const posix = (path) => path.split(sep).join('/');
const rel = (path) => posix(relative(root, path));

/** Generated markdown is formatted exactly as Prettier would leave it. */
const formatted = (markdown) => prettier.format(markdown, { parser: 'markdown' });

const CATALOG_BEGIN = '<!-- docs-catalog:begin -->';
const CATALOG_END = '<!-- docs-catalog:end -->';
const DECISIONS_BEGIN = '<!-- decisions-index:begin -->';
const DECISIONS_END = '<!-- decisions-index:end -->';
const RELEASE_BEGIN = '<!-- release-index:begin -->';
const RELEASE_END = '<!-- release-index:end -->';
const ENGINEERING_BEGIN = '<!-- engineering-index:begin -->';
const ENGINEERING_END = '<!-- engineering-index:end -->';

const problems = [];
const problem = (message) => problems.push(message);

/** Required repository documents. Each has one authoritative purpose. */
const REQUIRED = [
  'README.md',
  'LICENSE',
  'NOTICE',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'GOVERNANCE.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  'SUPPORT.md',
  'AGENTS.md',
  'CLAUDE.md',
  '.github/CODEOWNERS',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/dependabot.yml',
  'docs/README.md',
  'docs/manifest.json',
  'docs/releases.json',
  'docs/engineering/README.md',
  'docs/engineering/engineering-standard.md',
  'docs/engineering/development-workflow.md',
  'docs/engineering/procedures.md',
  'docs/engineering/release-and-maintenance.md',
  'docs/decisions/README.md',
  'docs/decisions/template.md',
];

/** Every markdown document under docs/, as absolute paths. */
function docsFiles() {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.md')) found.push(path);
    }
  };
  walk(join(root, 'docs'));
  return found.sort();
}

/** Markdown link targets in a file, resolved to absolute markdown paths. */
function linksFrom(file) {
  const targets = [];
  for (const target of extractLinkTargets(readFileSync(file, 'utf8'))) {
    if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
    const pathPart = target.split('#')[0].split('?')[0];
    if (!pathPart) continue;
    let absolute = resolve(dirname(file), decodeURIComponent(pathPart));
    if (existsSync(absolute) && statSync(absolute).isDirectory()) {
      absolute = join(absolute, 'README.md');
    }
    if (absolute.endsWith('.md') && existsSync(absolute)) targets.push(absolute);
  }
  return targets;
}

/** Documents reachable from docs/README.md by following local links. */
function reachableDocs() {
  const start = join(root, 'docs', 'README.md');
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    for (const target of linksFrom(queue.shift())) {
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return seen;
}

/** First level-1 heading, used as the document title. */
function titleOf(file) {
  const heading = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((line) => line.startsWith('# '));
  return heading ? heading.slice(2).trim() : rel(file);
}

function replaceSection(text, begin, end, body) {
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start < 0 || stop < 0 || stop < start) return null;
  return `${text.slice(0, start + begin.length)}\n${body}\n${text.slice(stop)}`;
}

function readManifest() {
  return JSON.parse(read('docs/manifest.json'));
}

function readRegistry() {
  return JSON.parse(read('docs/releases.json'));
}

function linkFromDocs(path) {
  return posix(relative(join(root, 'docs'), join(root, path)));
}

function catalogSection() {
  const manifest = readManifest();
  const docs = manifest.documents.filter((entry) => entry.path !== 'docs/README.md');
  const areas = [...new Set(manifest.sections.map((section) => section.area))];
  const lines = [];
  for (const area of areas) {
    lines.push(`### ${area}`, '');
    for (const section of manifest.sections.filter((entry) => entry.area === area)) {
      const rows = docs
        .filter((entry) => entry.section === section.id)
        .sort((first, second) => first.path.localeCompare(second.path))
        .map((entry) => {
          const title = titleOf(join(root, entry.path));
          return `| [${title}](${linkFromDocs(entry.path)}) | ${entry.status} |`;
        });
      if (rows.length === 0) continue;
      lines.push(
        `#### ${section.title}`,
        '',
        '| Document | Status |',
        '| -------- | ------ |',
        ...rows,
        '',
      );
    }
  }
  lines.push(
    `_${docs.length} documents listed, generated from [manifest.json](manifest.json). See that file for the ${manifest.exemptions.length} explicit exemptions._`,
  );
  return lines.join('\n');
}

function engineeringSection() {
  const manifest = readManifest();
  const ids = [
    'engineering-policy',
    'engineering-active',
    'engineering-records',
    'engineering-templates',
  ];
  const lines = [];
  for (const id of ids) {
    const section = manifest.sections.find((entry) => entry.id === id);
    if (!section) continue;
    const rows = manifest.documents
      .filter((entry) => entry.section === id && entry.path !== 'docs/engineering/README.md')
      .sort((first, second) => first.path.localeCompare(second.path))
      .map((entry) => {
        const link = posix(relative(join(root, 'docs', 'engineering'), join(root, entry.path)));
        return `| [${titleOf(join(root, entry.path))}](${link}) | ${entry.status} |`;
      });
    if (rows.length === 0) continue;
    lines.push(
      `## ${section.title}`,
      '',
      '| Document | Status |',
      '| -------- | ------ |',
      ...rows,
      '',
    );
  }
  return lines.join('\n').trimEnd();
}

function decisionsSection() {
  const directory = join(root, 'docs', 'decisions');
  const rows = readdirSync(directory)
    .filter((name) => /^\d{4}-.*\.md$/.test(name))
    .sort()
    .map((name) => {
      const text = readFileSync(join(directory, name), 'utf8');
      const heading = /^# (\d{4}) - (.+)$/m.exec(text);
      const number = heading ? heading[1] : name.slice(0, 4);
      const title = heading ? heading[2].trim() : name;
      const status = /^- Status:\s*(.+)$/m.exec(text)?.[1].trim() ?? '-';
      const date = /^- Date:\s*(.+)$/m.exec(text)?.[1].trim() ?? '-';
      return `| [${number}](${name}) | ${title} | ${status} | ${date} |`;
    });
  return ['| ADR | Title | Status | Date |', '| --- | ----- | ------ | ---- |', ...rows].join('\n');
}

function releaseState(release) {
  const state = [release.qualification];
  state.push(release.tag ? `tagged \`${release.tag}\`` : 'untagged');
  if (release.npmRelease) state.push('npm package published');
  if (release.githubRelease) state.push('GitHub Release published');
  if (!release.npmRelease && !release.githubRelease) state.push('unpublished');
  const text = state.join('; ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function docsPath(path) {
  return posix(relative(join(root, 'docs'), join(root, path)));
}

function releaseSection() {
  const rows = readRegistry().releases.map((release) => {
    const notes = `[Release notes](${docsPath(release.notes)})`;
    const evidence = release.evidence ? `[Evidence](${docsPath(release.evidence)})` : '-';
    return `| \`${release.version}\` | ${release.date} | ${releaseState(release)} | ${notes} | ${evidence} |`;
  });
  return [
    '| Version | Date | State | Notes | Evidence |',
    '| ------- | ---- | ----- | ----- | -------- |',
    ...rows,
  ].join('\n');
}

function changelogSections() {
  const headings = [];
  const re = /^## \[([^\]]+)\](?: - (.+))?/gm;
  let match;
  while ((match = re.exec(read('CHANGELOG.md')))) {
    headings.push({ version: match[1], date: match[2] });
  }
  return headings;
}

function statusDocument() {
  const version = productVersion();
  const license = JSON.parse(read('package.json')).license ?? '-';
  const registry = readRegistry();
  const current = registry.releases.find((release) => release.version === version);
  const tagged = registry.releases.find((release) => release.tag);
  const published = registry.releases.filter(
    (release) => release.githubRelease || release.npmRelease,
  );
  const latest = changelogSections()[0];
  const openChanges = latest
    ? latest.version === 'Unreleased'
      ? '`Unreleased` ([CHANGELOG.md](../../CHANGELOG.md))'
      : 'None ([CHANGELOG.md](../../CHANGELOG.md))'
    : '-';
  const documents = docsFiles().length;
  const decisions = readdirSync(join(root, 'docs', 'decisions')).filter((name) =>
    /^\d{4}-.*\.md$/.test(name),
  ).length;
  return `# Repository status

> Generated by \`pnpm docs:sync\` from the workspace manifests, \`CHANGELOG.md\` and
> [\`docs/releases.json\`](../releases.json). Do not edit by hand.

| Fact                  | Value                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------- |
| Version               | \`${version}\`                                                                                     |
| Release state         | ${current ? releaseState(current) : 'Not listed in `docs/releases.json`'} ([release policy](release-and-maintenance.md)) |
| Latest tagged release | ${tagged ? `\`${tagged.tag}\` (${tagged.version}, ${tagged.date})` : 'None'} |
| Published releases    | ${published.length > 0 ? published.map((release) => `\`${release.version}\``).join(', ') : 'None (no GitHub Release or package)'} |
| Open changes          | ${openChanges} |
| License               | ${license} ([LICENSE](../../LICENSE), [NOTICE](../../NOTICE))                                    |
| Documentation         | ${documents} markdown files under \`docs/\`                                                       |
| Decision records      | ${decisions} ADRs in [docs/decisions](../decisions/README.md)                                     |
| Platform support      | See [compatibility](../product/compatibility.md)                                           |
| Release gates         | [release-and-maintenance.md](release-and-maintenance.md)                                   |
`;
}

function replaceGenerated(text, sections) {
  let result = text;
  for (const { begin, end, body } of sections) {
    if (result === null) return null;
    result = replaceSection(result, begin, end, body);
  }
  return result;
}

async function generated() {
  const docsIndex = replaceGenerated(read('docs/README.md'), [
    { begin: RELEASE_BEGIN, end: RELEASE_END, body: releaseSection() },
    { begin: CATALOG_BEGIN, end: CATALOG_END, body: catalogSection() },
  ]);
  const decisionsIndex = replaceSection(
    read('docs/decisions/README.md'),
    DECISIONS_BEGIN,
    DECISIONS_END,
    decisionsSection(),
  );
  const engineeringIndex = replaceSection(
    read('docs/engineering/README.md'),
    ENGINEERING_BEGIN,
    ENGINEERING_END,
    engineeringSection(),
  );
  return [
    {
      file: 'docs/README.md',
      label: 'release table and document index',
      expected: docsIndex === null ? null : await formatted(docsIndex),
    },
    {
      file: 'docs/decisions/README.md',
      label: 'decision index',
      expected: decisionsIndex === null ? null : await formatted(decisionsIndex),
    },
    {
      file: 'docs/engineering/README.md',
      label: 'engineering index',
      expected: engineeringIndex === null ? null : await formatted(engineeringIndex),
    },
    {
      file: 'docs/engineering/status.md',
      label: 'status page',
      expected: await formatted(statusDocument()),
    },
  ];
}

async function check() {
  for (const file of REQUIRED) {
    if (!exists(file)) problem(`required document missing: ${file}`);
  }

  const sources = versionSources();
  const versions = new Set(sources.map((entry) => entry.version));
  if (versions.has(null) || versions.has(undefined)) {
    for (const entry of sources)
      if (!entry.version) problem(`version not found in ${entry.source}`);
  } else if (versions.size > 1) {
    problem(
      `versions disagree: ${sources.map((entry) => `${entry.source}=${entry.version}`).join(', ')}`,
    );
  }

  const licenses = new Set(manifests().map((path) => JSON.parse(read(path)).license));
  if (licenses.size !== 1 || licenses.has(undefined)) {
    problem(`package license fields disagree: ${[...licenses].join(', ')}`);
  }
  const license = [...licenses][0];
  if (license && license.startsWith('Apache') && !/Apache License/.test(read('LICENSE'))) {
    problem('LICENSE does not contain the Apache License text');
  }
  if (license && license.startsWith('Apache') && !exists('NOTICE'))
    problem('Apache-2.0 requires a NOTICE file');

  const sections = changelogSections();
  if (sections.length === 0) problem('CHANGELOG.md has no "## [version]" section');
  else if (sections[0].version !== 'Unreleased' && sections[0].version !== productVersion()) {
    problem(
      `CHANGELOG.md starts with ${sections[0].version}, not Unreleased or ${productVersion()}`,
    );
  }
  for (const { version, date } of sections) {
    if (version === 'Unreleased') {
      if (date) problem('CHANGELOG.md: [Unreleased] must not have a date');
    } else if (!date) {
      problem(`CHANGELOG.md: [${version}] has no date`);
    } else if (date !== 'Unreleased' && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      problem(`CHANGELOG.md: [${version}] has an invalid date "${date}"`);
    }
  }
  const types = [...read('CHANGELOG.md').matchAll(/^### (.+)$/gm)].map(
    (match) => match[1].split(' (')[0],
  );
  const allowed = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
  for (const type of types)
    if (!allowed.includes(type)) problem(`CHANGELOG.md: unknown section "### ${type}"`);

  const markdown = markdownFiles(root);
  const manifest = readManifest();
  for (const message of validateManifest(root, manifest, markdown)) problem(message);
  for (const message of validateReleases(
    root,
    readRegistry(),
    productVersion(),
    read('CHANGELOG.md'),
  )) {
    problem(message);
  }
  for (const message of validateAdrFiles(root, markdown)) problem(message);
  for (const message of validateDiscussionTemplates(root)) problem(message);
  for (const message of cliDocumentationProblems(
    read('apps/cli/src/commands.ts'),
    read('docs/usage/cli-reference.md'),
    readNumericConstants(read('packages/core/src/explorer/index.ts'), ['DEFAULT_EXPLORER_OPTIONS']),
    read('apps/cli/src/index.ts'),
  )) {
    problem(message);
  }

  const reachable = reachableDocs();
  const orphans = docsFiles().filter((file) => !reachable.has(file));
  for (const file of orphans)
    problem(`document is not reachable from docs/README.md: ${rel(file)}`);

  for (const entry of await generated()) {
    if (entry.expected === null) problem(`${entry.file}: missing generated markers`);
    else if (!exists(entry.file) || entry.expected !== read(entry.file))
      problem(`${entry.file}: ${entry.label} is stale - run "pnpm docs:sync"`);
  }

  for (const message of checkLinks(root, markdown)) problem(message);

  if (problems.length > 0) {
    console.error(`docs:check failed with ${problems.length} problem(s):`);
    for (const message of problems) console.error(`  - ${message}`);
    process.exit(1);
  }
  console.log(
    `docs: ${docsFiles().length} documents checked, ${markdown.length} Markdown files classified, all consistent.`,
  );
}

async function sync() {
  const version = productVersion();
  if (readmeVersion() !== version) {
    setReadmeVersion(version);
    console.log(`README.md: version badge -> ${version}`);
  }

  // Regenerate until stable: creating status.md changes the document count and
  // the index that describe it.
  for (let round = 0; round < 3; round += 1) {
    let changed = false;
    for (const entry of await generated()) {
      if (entry.expected === null) {
        console.error(`${entry.file}: missing generated markers`);
        process.exit(1);
      }
      if (!exists(entry.file) || entry.expected !== read(entry.file)) {
        writeFileSync(join(root, entry.file), entry.expected);
        console.log(`${entry.file}: ${entry.label} regenerated`);
        changed = true;
      }
    }
    if (!changed) break;
  }

  console.log('docs: generated content is up to date.');
}

if (command === 'check') await check();
else await sync();
