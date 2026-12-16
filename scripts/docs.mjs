#!/usr/bin/env node
/**
 * Documentation consistency for Journey.
 *
 *   node scripts/docs.mjs check   validate the documentation set
 *   node scripts/docs.mjs sync    regenerate the generated sections
 *
 * Generated content (never edited by hand):
 * - the version badge in README.md
 * - the complete document index in docs/README.md
 * - the decision index in docs/decisions/README.md
 * - docs/engineering/status.md
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import prettier from 'prettier';

import {
  exists,
  manifests,
  productVersion,
  read,
  readmeVersion,
  root,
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
  const re = /\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(readFileSync(file, 'utf8')))) {
    let target = match[1].trim();
    if (/^(https?:|mailto:|#)/i.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    let absolute = resolve(dirname(file), target);
    if (existsSync(absolute) && statSync(absolute).isDirectory())
      absolute = join(absolute, 'README.md');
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

function catalogSection() {
  const rows = docsFiles()
    .filter((file) => rel(file) !== 'docs/README.md')
    .map((file) => {
      const path = posix(relative(join(root, 'docs'), file));
      const folder = path.includes('/') ? path.slice(0, path.indexOf('/')) : '.';
      return `| ${folder} | [${titleOf(file)}](${path}) |`;
    });
  return [
    '| Folder | Document |',
    '| ------ | -------- |',
    ...rows,
    '',
    `_${rows.length} documents, generated from the tree._`,
  ].join('\n');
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

function changelogSections() {
  const headings = [];
  const re = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?/gm;
  let match;
  while ((match = re.exec(read('CHANGELOG.md'))))
    headings.push({ version: match[1], date: match[2] });
  return headings;
}

function statusDocument() {
  const version = productVersion();
  const license = JSON.parse(read('package.json')).license ?? '-';
  const latest = changelogSections()[0];
  const latestText = latest
    ? latest.date
      ? `\`${latest.version}\` - ${latest.date}`
      : `\`${latest.version}\``
    : '-';
  const documents = docsFiles().length;
  const decisions = readdirSync(join(root, 'docs', 'decisions')).filter((name) =>
    /^\d{4}-.*\.md$/.test(name),
  ).length;
  return `# Repository status

> Generated by \`pnpm docs:sync\`. Do not edit by hand.

| Fact                 | Value                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Version              | \`${version}\`                                                                                        |
| License              | ${license} ([LICENSE](../../LICENSE), [NOTICE](../../NOTICE))                                         |
| Latest changelog     | ${latestText} ([CHANGELOG.md](../../CHANGELOG.md))                                                    |
| Documentation        | ${documents} markdown files under \`docs/\`                                                            |
| Decision records     | ${decisions} ADRs in [docs/decisions](../decisions/README.md)                                          |
| Platform support     | See [compatibility](../product/compatibility.md)                                                    |
| Release gates        | See the [approval register](../release/v0.2.0-approval-register.md)                                 |
`;
}

async function generated() {
  const docsIndex = read('docs/README.md');
  const decisionsIndex = read('docs/decisions/README.md');
  return [
    {
      file: 'docs/README.md',
      label: 'document index',
      expected: await formatted(
        replaceSection(docsIndex, CATALOG_BEGIN, CATALOG_END, catalogSection()),
      ),
    },
    {
      file: 'docs/decisions/README.md',
      label: 'decision index',
      expected: await formatted(
        replaceSection(decisionsIndex, DECISIONS_BEGIN, DECISIONS_END, decisionsSection()),
      ),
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
    if (version !== 'Unreleased' && !date) problem(`CHANGELOG.md: [${version}] has no date`);
    if (version === 'Unreleased' && date)
      problem('CHANGELOG.md: [Unreleased] must not have a date');
  }
  const types = [...read('CHANGELOG.md').matchAll(/^### (.+)$/gm)].map(
    (match) => match[1].split(' (')[0],
  );
  const allowed = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
  for (const type of types)
    if (!allowed.includes(type)) problem(`CHANGELOG.md: unknown section "### ${type}"`);

  const reachable = reachableDocs();
  const orphans = docsFiles().filter((file) => !reachable.has(file));
  for (const file of orphans)
    problem(`document is not reachable from docs/README.md: ${rel(file)}`);

  for (const entry of await generated()) {
    if (entry.expected === null) problem(`${entry.file}: missing generated markers`);
    else if (!exists(entry.file) || entry.expected !== read(entry.file))
      problem(`${entry.file}: ${entry.label} is stale - run "pnpm docs:sync"`);
  }

  try {
    execFileSync(process.execPath, ['scripts/check-links.mjs'], { cwd: root, stdio: 'inherit' });
  } catch {
    problem('local links do not all resolve (see above)');
  }

  if (problems.length > 0) {
    console.error(`docs:check failed with ${problems.length} problem(s):`);
    for (const message of problems) console.error(`  - ${message}`);
    process.exit(1);
  }
  console.log(`docs: ${docsFiles().length} documents checked, all consistent.`);
}

async function sync() {
  const version = productVersion();
  if (readmeVersion() !== version) {
    const badge = /version-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-([0-9A-Fa-f]{6}\?labelColor)/;
    writeFileSync(
      join(root, 'README.md'),
      read('README.md').replace(badge, `version-v${version}-$2`),
    );
    console.log(`README.md: version badge -> ${version}`);
  }

  // Regenerate until stable: creating status.md changes the document count and
  // the index that describe it.
  for (let round = 0; round < 3; round++) {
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
