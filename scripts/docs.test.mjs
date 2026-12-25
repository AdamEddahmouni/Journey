import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { cliDocumentationProblems, readNumericConstants } from './lib/cli-docs.mjs';
import { checkLinks, validateAdrFiles, validateManifest, validateReleases } from './lib/docs.mjs';

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'journey-docs-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('documentation links', () => {
  it('accepts inline, reference and directory links, anchors, and ignores fenced code', () => {
    const root = fixture({
      'docs/a.md': [
        '# Top',
        '',
        '[inline](b.md#target-heading)',
        '[reference][target]',
        '![image](../assets/pixel.txt)',
        '',
        '```md',
        '[ignored](missing.md)',
        '```',
        '',
        '`[inline-code](missing-too.md)`',
        '',
        '[target]: b.md',
        '',
      ].join('\n'),
      'docs/b.md': '# Target heading\n\n[directory](../other)\n',
      'other/README.md': '# Other\n',
      'assets/pixel.txt': 'x',
    });
    expect(checkLinks(root, ['docs/a.md', 'docs/b.md'])).toEqual([]);
  });

  it('reports broken files, anchors, reference targets and directories without a README', () => {
    const root = fixture({
      'docs/bad.md': [
        '# Bad',
        '',
        '[file](missing.md)',
        '[anchor](#no-such-heading)',
        '[reference][missing]',
        '[directory](empty-folder)',
        '',
        '[missing]: missing-reference.md',
        '',
      ].join('\n'),
      'docs/empty-folder/note.txt': 'x',
    });
    const problems = checkLinks(root, ['docs/bad.md']);
    expect(problems.some((message) => message.includes('broken link -> missing.md'))).toBe(true);
    expect(
      problems.some((message) => message.includes('broken link -> missing-reference.md')),
    ).toBe(true);
    expect(
      problems.some((message) => message.includes('missing heading anchor -> #no-such-heading')),
    ).toBe(true);
    expect(problems.some((message) => message.includes('directory link has no README.md'))).toBe(
      true,
    );
  });
});

describe('document manifest', () => {
  const sections = [
    { id: 'start', title: 'Start', area: 'Start here' },
    { id: 'use', title: 'Use', area: 'Use Journey' },
  ];

  function validManifest() {
    return {
      schemaVersion: 1,
      sections,
      exemptions: [{ path: 'extra.md', reason: 'Test exemption.' }],
      documents: [
        { path: 'docs/README.md', section: 'start', status: 'current' },
        { path: 'docs/guide.md', section: 'use', status: 'current' },
        { path: 'docs/old.md', section: 'use', status: 'historical' },
      ],
    };
  }

  function validFiles() {
    return {
      'docs/README.md': '# Docs\n',
      'docs/guide.md': '# Guide\n',
      'docs/old.md': '# Old\n\n<!-- docs-status:historical -->\n\n> Historical record.\n',
      'extra.md': '# Extra\n',
    };
  }

  const files = ['docs/README.md', 'docs/guide.md', 'docs/old.md', 'extra.md'];

  it('accepts complete classification with matching status banners', () => {
    const root = fixture(validFiles());
    expect(validateManifest(root, validManifest(), files)).toEqual([]);
  });

  it('rejects unclassified files, stale classifications and missing or unexpected banners', () => {
    const root = fixture(validFiles());
    writeFileSync(join(root, 'docs/new.md'), '# New\n');
    expect(validateManifest(root, validManifest(), [...files, 'docs/new.md'])).toContain(
      'Markdown file is not classified in docs/manifest.json: docs/new.md (classify it or add an exemption)',
    );

    const stale = validManifest();
    stale.documents.push({ path: 'docs/deleted.md', section: 'use', status: 'current' });
    expect(validateManifest(root, stale, files)).toContain(
      'docs/manifest.json: classified file is not in the Markdown file set: docs/deleted.md',
    );

    writeFileSync(join(root, 'docs/old.md'), '# Old\n');
    expect(validateManifest(root, validManifest(), files)).toContain(
      'docs/old.md: status is historical but the banner marker is missing',
    );

    writeFileSync(join(root, 'docs/old.md'), '# Old\n\n<!-- docs-status:historical -->\n');
    expect(validateManifest(root, validManifest(), files)).toContain(
      'docs/old.md: status is historical but the visible blockquote banner is missing',
    );

    writeFileSync(
      join(root, 'docs/old.md'),
      '# Old\n\n<!-- docs-status:historical -->\n\n> Historical record.\n',
    );
    const wrongStatus = validManifest();
    wrongStatus.documents.find((entry) => entry.path === 'docs/old.md').status = 'current';
    expect(validateManifest(root, wrongStatus, files)).toContain(
      'docs/old.md: has a historical banner marker but manifest status is current',
    );
  });

  it('rejects a manifest status that conflicts with ADR metadata', () => {
    const root = fixture({
      'docs/README.md': '# Docs\n',
      'docs/decisions/0001-test.md': '# 0001 - Test\n\n- Status: accepted\n',
    });
    const manifest = {
      schemaVersion: 1,
      sections: [
        { id: 'start', title: 'Start', area: 'Start here' },
        { id: 'decisions', title: 'Decisions', area: 'Understand' },
      ],
      exemptions: [],
      documents: [
        { path: 'docs/README.md', section: 'start', status: 'current' },
        { path: 'docs/decisions/0001-test.md', section: 'decisions', status: 'proposed' },
      ],
    };
    const files = ['docs/README.md', 'docs/decisions/0001-test.md'];
    expect(validateManifest(root, manifest, files)).toContain(
      'docs/decisions/0001-test.md: manifest status proposed conflicts with ADR status accepted (expected current)',
    );
    manifest.documents[1].status = 'current';
    expect(validateManifest(root, manifest, files)).toEqual([]);
  });
});

describe('release registry', () => {
  const changelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [1.0.0] - 2026-01-02',
    '',
    '### Added',
    '',
    '- Feature.',
    '',
  ].join('\n');

  function root() {
    return fixture({
      'docs/release/v1.0.0.md': '# v1.0.0\n',
      'docs/engineering/evidence.md': '# Evidence\n',
    });
  }

  function registry() {
    return {
      schemaVersion: 1,
      currentVersion: '1.0.0',
      releases: [
        {
          version: '1.0.0',
          date: '2026-01-02',
          qualification: 'qualified milestone',
          tag: null,
          githubRelease: false,
          notes: 'docs/release/v1.0.0.md',
          evidence: 'docs/engineering/evidence.md',
        },
      ],
    };
  }

  it('accepts a registry that matches the product version, changelog and files', () => {
    expect(validateReleases(root(), registry(), '1.0.0', changelog)).toEqual([]);
  });

  it('rejects version drift, changelog drift, bad tags and missing files', () => {
    const bad = registry();
    bad.currentVersion = '2.0.0';
    bad.releases[0].date = '2026-01-03';
    bad.releases[0].tag = 'v2.0.0';
    bad.releases[0].evidence = 'docs/engineering/missing.md';
    const problems = validateReleases(root(), bad, '1.0.0', changelog);
    expect(problems).toContain(
      'docs/releases.json: currentVersion 2.0.0 does not match package version 1.0.0',
    );
    expect(problems).toContain(
      'CHANGELOG.md: [1.0.0] date 2026-01-02 does not match releases.json 2026-01-03',
    );
    expect(problems).toContain('docs/releases.json: 1.0.0 tag must be null or v1.0.0');
    expect(problems).toContain(
      'docs/releases.json: 1.0.0 evidence does not exist: docs/engineering/missing.md',
    );
  });

  it('rejects missing release entries and unsorted releases', () => {
    const unsorted = {
      schemaVersion: 1,
      currentVersion: '2.0.0',
      releases: [
        {
          version: '1.0.0',
          date: '2026-01-02',
          qualification: 'qualified release',
          tag: 'v1.0.0',
          githubRelease: false,
          notes: 'docs/release/v1.0.0.md',
          evidence: null,
        },
        {
          version: '2.0.0',
          date: '2026-02-02',
          qualification: 'qualified milestone',
          tag: null,
          githubRelease: false,
          notes: 'docs/release/v2.0.0.md',
          evidence: null,
        },
      ],
    };
    const problems = validateReleases(
      root(),
      unsorted,
      '2.0.0',
      `${changelog}\n## [2.0.0] - 2026-02-02\n`,
    );
    expect(problems).toContain(
      'docs/releases.json: releases must be unique and in descending version order',
    );
    expect(problems).toContain(
      'docs/releases.json: 2.0.0 release notes do not exist: docs/release/v2.0.0.md',
    );
  });

  it('requires the Unreleased section first and an entry for every changelog release', () => {
    const withoutUnreleased = '# Changelog\n\n## [1.0.0] - 2026-01-02\n';
    expect(validateReleases(root(), registry(), '1.0.0', withoutUnreleased)).toContain(
      'CHANGELOG.md: [Unreleased] section is missing',
    );
    const withExtraRelease = `${changelog}\n## [0.9.0] - 2025-12-01\n`;
    expect(validateReleases(root(), registry(), '1.0.0', withExtraRelease)).toContain(
      'docs/releases.json: missing entry for changelog release 0.9.0',
    );
  });
});

describe('CLI reference coverage', () => {
  const source = [
    'program',
    "  .command('init')",
    "  .option('-o, --out <file>', 'output file', 'demo.journey.json')",
    '  .option(',
    "    '--url <url>',",
    "    'target application URL',",
    "    'http://localhost:3000'",
    '  )',
    'const session = program',
    "  .command('session')",
    'function addShared(command: Command): Command {',
    '  return command',
    "    .option('--shared <value>', 'shared option');",
    '}',
    'function withLogging(command) {',
    "  return command.option('--verbose', 'verbose output');",
    '}',
    'addSessionOption(',
    '  addShared(',
    '    session',
    "      .command('save <url>')",
    "      .option('-o, --out <file>', 'session file')",
    '  ),',
    ').action(() => {});',
    'session',
    "  .command('clear <file>')",
    "  .option('--force', 'force removal')",
    '  .action(() => {});',
    'session',
    "  .command('project <session>')",
    "  .option('--recording <dir>', 'recording directory')",
    '  .action(() => {});',
    'withLogging(',
    '  program',
    "    .command('compose <file>')",
    "    .requiredOption('--token <token>', 'token')",
    ').action(() => {});',
    'function addSessionOption(command: Command): Command {',
    "  return command.option('--storage-state <file>', 'session state');",
    '}',
  ].join('\n');

  const reference = [
    '# CLI reference',
    '',
    '## Commands at a glance',
    '',
    '| Command | Purpose |',
    '| --- | --- |',
    '| `init` | Start |',
    '| `session save <url>` | Save |',
    '| `session clear <file>` | Clear |',
    '| `session project <session>` | Project |',
    '| `compose <file>` | Compose |',
    '',
    '## `init`',
    '',
    '| Option | Default | Meaning |',
    '| --- | --- | --- |',
    '| `-o, --out <file>` | `demo.journey.json` | Output file |',
    '| `--url <url>` | `http://localhost:3000` | Target URL |',
    '',
    '## `compose <file>`',
    '',
    '| Option | Default | Meaning |',
    '| --- | --- | --- |',
    '| `--verbose` | off | Verbose output |',
    '| `--token <token>` | none | Token |',
    '',
    '## `session save <url>` / `session clear <file>`',
    '',
    '### `session save <url>`',
    '',
    '| Option | Meaning |',
    '| --- | --- |',
    '| `-o, --out <file>` | Session file |',
    '| `--shared <value>` | Shared option |',
    '| `--storage-state <file>` | Session state |',
    '',
    '### `session clear <file>`',
    '',
    '| Option | Default | Meaning |',
    '| --- | --- | --- |',
    '| `--force` | off | Force removal |',
    '',
    '## `session project <session>`',
    '',
    '| Option | Meaning |',
    '| --- | --- |',
    '| `--recording <dir>` | Recording directory |',
    '',
    '### JSON document',
    '',
    '| Command | Result |',
    '| --- | --- |',
    '| `init` | Start |',
    '| `compose` | Compose |',
    '| `session clear` | Clear |',
    '| `session project` | Project |',
    '',
  ].join('\n');

  it('accepts every registered command, option table, section, and CI result', () => {
    expect(cliDocumentationProblems(source, reference)).toEqual([]);
  });

  it('reports commands missing from the glance table, sections, and JSON result table', () => {
    const incomplete = reference
      .replace('| `compose <file>` | Compose |\n', '')
      .replace('## `session project <session>`\n', '')
      .replace('| `session project` | Project |\n', '');
    const problems = cliDocumentationProblems(source, incomplete);
    expect(problems).toContain('CLI reference: Commands at a glance is missing `compose`');
    expect(problems).toContain('CLI reference: missing command section for `session project`');
    expect(problems).toContain('CLI reference: JSON result table is missing `session project`');
  });

  it('reports source options missing from a command section', () => {
    const drifted = source.replace(
      "    .command('compose <file>')",
      "    .command('compose <file>')\n    .option('--theme <theme>', 'theme')",
    );
    expect(cliDocumentationProblems(drifted, reference)).toContain(
      'CLI reference: `compose` section is missing option `--theme`',
    );
  });

  it('reports shared and non-add helper options missing from the section that uses them', () => {
    const withoutShared = reference.replace('| `--shared <value>` | Shared option |\n', '');
    const sharedProblems = cliDocumentationProblems(source, withoutShared);
    expect(sharedProblems).toContain(
      'CLI reference: `session save` section is missing option `--shared`',
    );
    expect(sharedProblems).not.toContain(
      'CLI reference: `session clear` section is missing option `--shared`',
    );
    const withoutVerbose = reference.replace('| `--verbose` | off | Verbose output |\n', '');
    expect(cliDocumentationProblems(source, withoutVerbose)).toContain(
      'CLI reference: `compose` section is missing option `--verbose`',
    );
  });

  it('reports documented options that the command does not register', () => {
    const drifted = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--url <url>` | `http://localhost:3000` | Target URL |\n| `--ghost` | off | Unknown |',
    );
    expect(cliDocumentationProblems(source, drifted)).toContain(
      'CLI reference: `init` section documents unknown option `--ghost`',
    );
  });

  it('resolves constant and arithmetic defaults', () => {
    const constantSource = source.replace(
      "    'http://localhost:3000'",
      '    String(DEFAULT_EXPLORER_OPTIONS.timeoutMs / 1_000)',
    );
    const constants = { DEFAULT_EXPLORER_OPTIONS: { timeoutMs: 60_000 } };
    const matching = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--url <url>` | `60` | Target URL |',
    );
    expect(cliDocumentationProblems(constantSource, matching, constants)).toEqual([]);
    const drifted = matching.replace('| `--url <url>` | `60` |', '| `--url <url>` | `30` |');
    expect(cliDocumentationProblems(constantSource, drifted, constants)).toContain(
      'CLI reference: `init` option `--url` default must be `60`',
    );
    expect(
      readNumericConstants('export const DEFAULTS = { pages: 10, timeout: 60_000 };', ['DEFAULTS']),
    ).toEqual({ DEFAULTS: { pages: 10, timeout: 60000 } });
  });

  it('reports duplicate option rows in a section', () => {
    const duplicated = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--url <url>` | `http://localhost:3000` | Target URL |\n| `--url <url>` | `http://localhost:3000` | Target URL |',
    );
    expect(cliDocumentationProblems(source, duplicated)).toContain(
      'CLI reference: `init` section documents option `--url` more than once',
    );
  });

  it('reports positional argument drift in glance rows and headings', () => {
    const badGlance = reference.replace(
      '| `compose <file>` | Compose |',
      '| `compose` | Compose |',
    );
    expect(cliDocumentationProblems(source, badGlance)).toContain(
      'CLI reference: Commands at a glance has wrong signature for `compose`: expected `compose <file>`, found `compose`',
    );
    const badHeading = reference.replace('## `session project <session>`', '## `session project`');
    expect(cliDocumentationProblems(source, badHeading)).toContain(
      'CLI reference: heading for `session project` has wrong signature: expected `session project <session>`, found `session project`',
    );
  });

  it('fails on an unknown default and checks boolean and negated defaults', () => {
    const unknownDefault = source.replace("    'http://localhost:3000'", '    makeDefault()');
    expect(
      cliDocumentationProblems(unknownDefault, reference).some((message) =>
        message.startsWith('CLI source: cannot evaluate default for option `--url` on line '),
      ),
    ).toBe(true);

    const wrongVerbose = reference.replace(
      '| `--verbose` | off | Verbose output |',
      '| `--verbose` | on | Verbose output |',
    );
    expect(cliDocumentationProblems(source, wrongVerbose)).toContain(
      'CLI reference: `compose` option `--verbose` default must be `off`',
    );

    const withNegated = source.replace(
      "  .option(\n    '--url <url>',",
      "  .option('--no-cache', 'no cache')\n  .option(\n    '--url <url>',",
    );
    const withNegatedReference = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--no-cache` | off | No cache |\n| `--url <url>` | `http://localhost:3000` | Target URL |',
    );
    expect(cliDocumentationProblems(withNegated, withNegatedReference)).toEqual([]);
    expect(
      cliDocumentationProblems(
        withNegated,
        withNegatedReference.replace('| `--no-cache` | off |', '| `--no-cache` | on |'),
      ),
    ).toContain('CLI reference: `init` option `--no-cache` default must be `off`');

    const explicitTrue = source.replace(
      ".option('--force', 'force removal')",
      ".option('--force', 'force removal', true)",
    );
    const trueReference = reference.replace(
      '| `--force` | off | Force removal |',
      '| `--force` | on | Force removal |',
    );
    expect(cliDocumentationProblems(explicitTrue, trueReference)).toEqual([]);
  });

  it('reports duplicate source options in a command or helper', () => {
    const duplicateCommand = source.replace(
      "  .option('-o, --out <file>', 'output file', 'demo.journey.json')",
      "  .option('-o, --out <file>', 'output file', 'demo.journey.json')\n  .option('-o, --out <file>', 'output file', 'demo.journey.json')",
    );
    expect(cliDocumentationProblems(duplicateCommand, reference)).toContain(
      'CLI source: `init` registers option `--out` more than once',
    );
    const duplicateHelper = source.replace(
      "  return command.option('--storage-state <file>', 'session state');",
      "  return command.option('--storage-state <file>', 'session state').option('--storage-state <file>', 'again');",
    );
    expect(cliDocumentationProblems(duplicateHelper, reference)).toContain(
      'CLI source: helper `addSessionOption` registers option `--storage-state` more than once',
    );
  });

  it('validates global options and built-in help and version options', () => {
    const globalSource = [
      'program',
      '  .version(CORE_VERSION)',
      "  .option('--ci', 'CI mode');",
    ].join('\n');
    const globalReference = reference.replace(
      '## Commands at a glance',
      [
        '## Global options',
        '',
        '| Option | Default | Meaning |',
        '| --- | --- | --- |',
        '| `--ci` | off | CI mode |',
        '| `-h, --help` | off | Help |',
        '| `-V, --version` | off | Version |',
        '',
        '## Commands at a glance',
      ].join('\n'),
    );
    expect(cliDocumentationProblems(source, globalReference, {}, globalSource)).toEqual([]);

    const missingCi = globalReference.replace('| `--ci` | off | CI mode |\n', '');
    expect(cliDocumentationProblems(source, missingCi, {}, globalSource)).toContain(
      'CLI reference: Global options section is missing option `--ci`',
    );
    const noSection = globalReference.replace(
      /## Global options[\s\S]*?(?=## Commands at a glance)/,
      '',
    );
    expect(cliDocumentationProblems(source, noSection, {}, globalSource)).toContain(
      'CLI reference: missing Global options section',
    );
    const renamed = globalSource.replace('--ci', '--automation');
    const renamedProblems = cliDocumentationProblems(source, globalReference, {}, renamed);
    expect(renamedProblems).toContain(
      'CLI reference: Global options section is missing option `--automation`',
    );
    expect(renamedProblems).toContain(
      'CLI reference: Global options section documents unknown option `--ci`',
    );
    const customVersion = globalSource.replace(
      '.version(CORE_VERSION)',
      ".version(CORE_VERSION, '-v, --version')",
    );
    expect(cliDocumentationProblems(source, globalReference, {}, customVersion)).toContain(
      'CLI reference: Global option `--version` must include short alias `-v`',
    );
    const wrongDefault = globalReference.replace('| `--ci` | off |', '| `--ci` | on |');
    expect(cliDocumentationProblems(source, wrongDefault, {}, globalSource)).toContain(
      'CLI reference: Global option `--ci` default must be `off`',
    );
    const duplicateGlobal = `${globalSource}\nprogram.option('--ci', 'again');`;
    expect(cliDocumentationProblems(source, globalReference, {}, duplicateGlobal)).toContain(
      'CLI source: global option `--ci` is registered more than once',
    );
  });

  it('reports option alias, value and default drift', () => {
    const shortAlias = reference.replace(
      '| `-o, --out <file>` | `demo.journey.json` | Output file |',
      '| `--out <file>` | `demo.journey.json` | Output file |',
    );
    expect(cliDocumentationProblems(source, shortAlias)).toContain(
      'CLI reference: `init` option `--out` must include short alias `-o`',
    );
    const noValue = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--url` | `http://localhost:3000` | Target URL |',
    );
    expect(cliDocumentationProblems(source, noValue)).toContain(
      'CLI reference: `init` option `--url` must take a value',
    );
    const wrongDefault = reference.replace(
      '| `--url <url>` | `http://localhost:3000` | Target URL |',
      '| `--url <url>` | `http://localhost:4000` | Target URL |',
    );
    expect(cliDocumentationProblems(source, wrongDefault)).toContain(
      'CLI reference: `init` option `--url` default must be `http://localhost:3000`',
    );
  });

  it('reads options from arrow and delegating helpers', () => {
    const arrowHelper = source
      .replace(
        'function withLogging(command) {',
        "const withExtra = (target) => target.option('--extra', 'extra');\nfunction withLogging(command) {",
      )
      .replace('withLogging(\n  program', 'withExtra(\n  withLogging(\n    program')
      .replace(
        "    .requiredOption('--token <token>', 'token')\n).action(() => {});",
        "      .requiredOption('--token <token>', 'token')\n  ),\n).action(() => {});",
      );
    expect(cliDocumentationProblems(arrowHelper, reference)).toContain(
      'CLI reference: `compose` section is missing option `--extra`',
    );

    const delegating = source
      .replace(
        'function withLogging(command) {',
        'function delegate(command) {\n  return withLogging(command);\n}\nfunction withLogging(command) {',
      )
      .replace('withLogging(\n  program', 'delegate(\n  program');
    expect(cliDocumentationProblems(delegating, reference)).toEqual([]);
  });

  it('reports option calls outside command chains as not attached', () => {
    const isNotAttached = (message) =>
      message.startsWith('CLI source: option call .option() on line ') &&
      message.endsWith('is not attached to a command');
    const late = source.replace(
      "    .requiredOption('--token <token>', 'token')\n).action(() => {});",
      "    .requiredOption('--token <token>', 'token')\n).action(() => {}).option('--late', 'late');",
    );
    expect(cliDocumentationProblems(late, reference).some(isNotAttached)).toBe(true);

    const inAction = source.replace(
      "    .requiredOption('--token <token>', 'token')\n).action(() => {});",
      "    .requiredOption('--token <token>', 'token')\n).action(() => { program.option('--hidden', 'hidden'); });",
    );
    expect(cliDocumentationProblems(inAction, reference).some(isNotAttached)).toBe(true);

    const unused = source.replace(
      'function addSessionOption(command: Command): Command {',
      "function unused(command: Command): Command {\n  return command.option('--unused', 'unused');\n}\nfunction addSessionOption(command: Command): Command {",
    );
    expect(cliDocumentationProblems(unused, reference).some(isNotAttached)).toBe(true);
  });

  it('fails loudly on an unreadable option registration call', () => {
    const unreadable = source.replace(
      "    .requiredOption('--token <token>', 'token')",
      "    .requiredOption('--token <token>', 'token')\n    .addOption(new Option('--extra', 'extra'))",
    );
    const problems = cliDocumentationProblems(unreadable, reference);
    expect(
      problems.some((message) =>
        message.startsWith('CLI source: cannot read option call .addOption() on line '),
      ),
    ).toBe(true);
  });

  it('attributes option rows in a shared section through command subheadings', () => {
    const drifted = reference.replace('### `session save <url>`\n', '');
    const problems = cliDocumentationProblems(source, drifted);
    expect(problems.some((message) => message.includes('need a command subheading'))).toBe(true);
  });
});

describe('built CLI help coverage', () => {
  const repository = fileURLToPath(new URL('..', import.meta.url));
  const bin = join(repository, 'apps/cli/dist/bin.js');
  const reference = readFileSync(join(repository, 'docs/usage/cli-reference.md'), 'utf8');
  const hasBuiltCli = existsSync(bin);

  function shape(flags) {
    const tokens = flags.trim().split(/\s+/);
    const names = tokens
      .filter((token) => /^--?[A-Za-z]/.test(token))
      .map((token) => token.replace(/,$/, ''))
      .sort();
    const arity = tokens.some((token) => token.startsWith('<'))
      ? 'required'
      : tokens.some((token) => token.startsWith('['))
        ? 'optional'
        : 'none';
    return `${names.join(' ')} (${arity})`;
  }

  function longName(flags) {
    return /--[A-Za-z0-9-]+/.exec(flags)?.[0] ?? flags.split(/\s+/)[0];
  }

  function sectionOptions(lines, start, level) {
    const options = new Map();
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index];
      const heading = /^(#{2,3}) /.exec(line);
      if (heading && heading[1].length <= level) break;
      const row = /^\|\s*`([^`]+)`\s*\|/.exec(line);
      if (row) options.set(longName(row[1]), shape(row[1]));
    }
    return options;
  }

  function documentedOptions(signature) {
    const lines = reference.split(/\r?\n/);
    let start = -1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (
        /^(#{2,3}) /.test(line) &&
        [...line.matchAll(/`([^`]+)`/g)].some((match) => match[1].trim() === signature)
      ) {
        start = index;
      }
    }
    if (start < 0) return new Map();
    return sectionOptions(lines, start, /^(#{2,3})/.exec(lines[start])[1].length);
  }

  function documentedGlobalOptions() {
    const lines = reference.split(/\r?\n/);
    const start = lines.findIndex((line) => line === '## Global options');
    if (start < 0) return new Map();
    return sectionOptions(lines, start, 2);
  }

  function helpOptions(output, includeHelp = false) {
    const options = new Map();
    let inOptions = false;
    for (const line of output.split(/\r?\n/)) {
      if (/^Options:$/.test(line)) {
        inOptions = true;
        continue;
      }
      if (!inOptions) continue;
      if (/^\S/.test(line)) {
        inOptions = false;
        continue;
      }
      const match = /^\s{2}(.*?)\s{2,}\S/.exec(line);
      if (!match || !/^-\S/.test(match[1])) continue;
      const flags = match[1].trim();
      const name = longName(flags);
      if (!includeHelp && name === '--help') continue;
      options.set(name, shape(flags));
    }
    return options;
  }

  function commandSignatures() {
    const lines = reference.split(/\r?\n/);
    const start = lines.findIndex((line) => line === '## Commands at a glance');
    if (start < 0) return [];
    const signatures = [];
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^## /.test(lines[index])) break;
      const row = /^\|\s*`([^`]+)`\s*\|/.exec(lines[index]);
      if (row) signatures.push(row[1].trim());
    }
    return signatures;
  }

  it.skipIf(!hasBuiltCli)(
    'matches the built CLI help option list for global options and every command',
    () => {
      const globalHelp = execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
      expect(helpOptions(globalHelp, true)).toEqual(documentedGlobalOptions());
      for (const signature of commandSignatures()) {
        const args = signature.split(/\s+/).filter((token) => !/^[<[]/.test(token));
        const output = execFileSync(process.execPath, [bin, ...args, '--help'], {
          encoding: 'utf8',
        });
        expect(helpOptions(output), signature).toEqual(documentedOptions(signature));
      }
    },
    120_000,
  );
});

describe('decision records', () => {
  function adr(number, fields, title = 'Decision') {
    return `# ${number} - ${title}\n\n${fields}\n\n## Context\n\nText.\n`;
  }

  const accepted = [
    '- Status: accepted',
    '- Date: 2026-01-01',
    '- Supersedes: none',
    '- Superseded by: none',
  ].join('\n');
  const proposed = [
    '- Status: proposed',
    '- Date: 2026-01-02',
    '- Supersedes: none',
    '- Superseded by: none',
  ].join('\n');

  it('accepts valid statuses, dates, numbering and references', () => {
    const root = fixture({
      'docs/decisions/0001-first.md': adr('0001', accepted),
      'docs/decisions/0002-second.md': adr('0002', proposed),
    });
    expect(
      validateAdrFiles(root, ['docs/decisions/0001-first.md', 'docs/decisions/0002-second.md']),
    ).toEqual([]);
  });

  it('rejects freeform status, invalid dates, heading drift, duplicates and unknown references', () => {
    const freeform = accepted.replace('accepted', 'accepted in principle');
    const unknown = '0003';
    const root = fixture({
      'docs/decisions/0001-first.md': adr('0001', accepted),
      'docs/decisions/0001-duplicate.md': adr('0001', freeform.replace('2026-01-01', '2026-02-30')),
      'docs/decisions/0002-second.md': adr(unknown, accepted.replace('none', '9999')),
    });
    const files = [
      'docs/decisions/0001-first.md',
      'docs/decisions/0001-duplicate.md',
      'docs/decisions/0002-second.md',
    ];
    const problems = validateAdrFiles(root, files);
    expect(problems).toContain(
      'docs/decisions: duplicate ADR number 0001 (docs/decisions/0001-first.md and docs/decisions/0001-duplicate.md)',
    );
    expect(
      problems.some((message) =>
        message.startsWith('docs/decisions/0001-duplicate.md: Status must be one of'),
      ),
    ).toBe(true);
    expect(problems).toContain(
      'docs/decisions/0001-duplicate.md: Date must be YYYY-MM-DD (found "2026-02-30")',
    );
    expect(problems).toContain(
      'docs/decisions/0002-second.md: heading number 0003 does not match file number 0002',
    );
    expect(problems).toContain(
      'docs/decisions/0002-second.md: Supersedes references unknown ADR 9999',
    );
  });
});
