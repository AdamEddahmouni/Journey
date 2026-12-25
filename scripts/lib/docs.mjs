import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const DOC_STATUSES = ['current', 'proposed', 'historical', 'snapshot', 'template'];
export const ADR_STATUSES = ['proposed', 'accepted', 'superseded', 'rejected'];
const ADR_MANIFEST_STATUS = {
  accepted: 'current',
  proposed: 'proposed',
  superseded: 'historical',
  rejected: 'historical',
};

export const posixPath = (path) => path.split(sep).join('/');

/** All Markdown files in the tree: tracked files plus untracked, non-ignored files. */
export function markdownFiles(root) {
  try {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], {
      cwd: root,
      encoding: 'utf8',
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map(posixPath)
      .sort();
  } catch {
    // A source archive has no git metadata: walk the tree instead.
    const skip = new Set(['node_modules', '.git', 'artifacts', 'dist', 'dist-server', 'coverage']);
    const found = [];
    const walk = (directory) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.md')) found.push(posixPath(relative(root, path)));
      }
    };
    walk(root);
    return found.sort();
  }
}

/** Lines outside fenced code blocks, with inline code removed for link parsing. */
function linkableText(text) {
  const lines = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match) {
      const marker = match[1];
      if (!fence) fence = { character: marker[0], length: marker.length };
      else if (marker[0] === fence.character && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    lines.push(line.replace(/`+[^`]*`+/g, ''));
  }
  return lines.join('\n');
}

/** Inline links/images and reference definitions. External URLs are kept for the caller to skip. */
export function extractLinkTargets(text) {
  const content = linkableText(text);
  const targets = [];
  const inline =
    /!?\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)\n]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  let match;
  while ((match = inline.exec(content))) targets.push((match[1] ?? match[2]).trim());
  const definitions = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm;
  while ((match = definitions.exec(content))) targets.push((match[1] ?? match[2]).trim());
  return targets;
}

export function headingSlug(text) {
  const code = [];
  const protectedText = text.replace(/`([^`]*)`/g, (_, content) => {
    code.push(content);
    return `\uE000${code.length - 1}\uE001`;
  });
  return protectedText
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~]/g, '')
    .replace(/\uE000(\d+)\uE001/g, (_, index) => code[Number(index)])
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** GitHub-style heading anchors, including numeric suffixes for duplicate headings. */
export function headingAnchors(text) {
  const anchors = new Set();
  const counts = new Map();
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) fence = { character: marker[0], length: marker.length };
      else if (marker[0] === fence.character && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const base = headingSlug(heading[2]);
    const count = counts.get(base) ?? 0;
    anchors.add(count === 0 ? base : `${base}-${count}`);
    counts.set(base, count + 1);
  }
  return anchors;
}

const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Validate local file targets and Markdown heading anchors for the given files. */
export function checkLinks(root, files) {
  const problems = [];
  const anchorCache = new Map();
  const anchorsFor = (path) => {
    if (!anchorCache.has(path)) anchorCache.set(path, headingAnchors(readFileSync(path, 'utf8')));
    return anchorCache.get(path);
  };

  for (const file of files) {
    const full = resolve(root, file);
    if (!existsSync(full)) {
      problems.push(`${posixPath(file)}: file does not exist`);
      continue;
    }
    const text = readFileSync(full, 'utf8');
    for (const target of extractLinkTargets(text)) {
      if (!target || EXTERNAL.test(target)) continue;
      const hash = target.indexOf('#');
      const rawPath = (hash >= 0 ? target.slice(0, hash) : target).split('?')[0];
      const rawFragment = hash >= 0 ? target.slice(hash + 1) : '';
      let targetPath = full;
      let targetLabel = posixPath(file);

      if (rawPath) {
        targetPath = resolve(root, dirname(file), decode(rawPath));
        if (!existsSync(targetPath)) {
          problems.push(`${posixPath(file)}: broken link -> ${target}`);
          continue;
        }
        if (statSync(targetPath).isDirectory()) {
          const readme = join(targetPath, 'README.md');
          if (!existsSync(readme)) {
            problems.push(`${posixPath(file)}: directory link has no README.md -> ${target}`);
            continue;
          }
          targetPath = readme;
        }
        targetLabel = posixPath(relative(root, targetPath));
      }

      if (rawFragment && targetPath.endsWith('.md')) {
        const fragment = decode(rawFragment);
        if (!anchorsFor(targetPath).has(fragment)) {
          problems.push(`${posixPath(file)}: missing heading anchor -> ${target} (${targetLabel})`);
        }
      }
    }
  }
  return problems;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Validate that every Markdown file is classified once and that status banners match. */
export function validateManifest(root, manifest, files) {
  const problems = [];
  if (manifest?.schemaVersion !== 1) problems.push('docs/manifest.json: schemaVersion must be 1');
  const sections = Array.isArray(manifest?.sections) ? manifest.sections : [];
  const sectionIds = new Set();
  for (const section of sections) {
    if (!section.id || !section.title || !section.area) {
      problems.push('docs/manifest.json: every section needs id, title and area');
      continue;
    }
    if (sectionIds.has(section.id))
      problems.push(`docs/manifest.json: duplicate section ${section.id}`);
    sectionIds.add(section.id);
  }

  const exempt = new Map();
  for (const entry of Array.isArray(manifest?.exemptions) ? manifest.exemptions : []) {
    if (!entry.path || !entry.reason) {
      problems.push('docs/manifest.json: every exemption needs path and reason');
      continue;
    }
    if (exempt.has(entry.path))
      problems.push(`docs/manifest.json: duplicate exemption ${entry.path}`);
    exempt.set(entry.path, entry.reason);
    if (!existsSync(join(root, entry.path)))
      problems.push(`docs/manifest.json: exempt file does not exist: ${entry.path}`);
  }

  const documents = Array.isArray(manifest?.documents) ? manifest.documents : [];
  const classified = new Map();
  for (const entry of documents) {
    if (!entry.path || !entry.section || !entry.status) {
      problems.push('docs/manifest.json: every document needs path, section and status');
      continue;
    }
    if (classified.has(entry.path)) {
      problems.push(`docs/manifest.json: ${entry.path} is listed more than once`);
      continue;
    }
    if (exempt.has(entry.path))
      problems.push(`docs/manifest.json: ${entry.path} is both classified and exempt`);
    if (!sectionIds.has(entry.section))
      problems.push(`docs/manifest.json: ${entry.path} uses unknown section ${entry.section}`);
    if (!DOC_STATUSES.includes(entry.status)) {
      problems.push(`docs/manifest.json: ${entry.path} uses unknown status ${entry.status}`);
    }
    classified.set(entry.path, entry);
  }

  const present = new Set(files.map(posixPath));
  for (const path of classified.keys()) {
    if (!present.has(path))
      problems.push(`docs/manifest.json: classified file is not in the Markdown file set: ${path}`);
  }
  for (const path of present) {
    if (!classified.has(path) && !exempt.has(path)) {
      problems.push(
        `Markdown file is not classified in docs/manifest.json: ${path} (classify it or add an exemption)`,
      );
    }
  }
  for (const path of exempt.keys()) {
    if (!present.has(path))
      problems.push(`docs/manifest.json: exemption is not in the Markdown file set: ${path}`);
  }

  for (const [path, entry] of classified) {
    if (!existsSync(join(root, path))) continue;
    const content = readFileSync(join(root, path), 'utf8');
    const lines = content.split(/\r?\n/);
    const top = lines.slice(0, 12).join('\n');
    const hasVisibleBanner = lines.slice(0, 20).some((line) => /^>\s+\S/.test(line));
    for (const status of ['historical', 'snapshot']) {
      const hasMarker = new RegExp(`<!--\\s*docs-status:${status}\\s*-->`).test(top);
      if (entry.status === status && !hasMarker) {
        problems.push(`${path}: status is ${status} but the banner marker is missing`);
      }
      if (entry.status === status && hasMarker && !hasVisibleBanner) {
        problems.push(`${path}: status is ${status} but the visible blockquote banner is missing`);
      }
      if (entry.status !== status && hasMarker) {
        problems.push(
          `${path}: has a ${status} banner marker but manifest status is ${entry.status}`,
        );
      }
    }
    if (/^docs\/decisions\/\d{4}-.*\.md$/.test(path)) {
      const adrStatus = /^- Status:\s*(.+)$/m.exec(content)?.[1]?.trim();
      const expected = ADR_MANIFEST_STATUS[adrStatus];
      if (expected && entry.status !== expected) {
        problems.push(
          `${path}: manifest status ${entry.status} conflicts with ADR status ${adrStatus} (expected ${expected})`,
        );
      }
    }
  }
  return problems;
}

const isDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const semverParts = (version) => version.split('-')[0].split('.').map(Number);
const compareVersions = (first, second) => {
  const a = semverParts(first);
  const b = semverParts(second);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
};

/** Validate the release registry against the product version and the changelog. */
export function validateReleases(root, registry, productVersion, changelog) {
  const problems = [];
  const fileExists = (path) => existsSync(join(root, path));
  if (registry?.schemaVersion !== 1) problems.push('docs/releases.json: schemaVersion must be 1');
  if (registry?.currentVersion !== productVersion) {
    problems.push(
      `docs/releases.json: currentVersion ${registry?.currentVersion ?? 'missing'} does not match package version ${productVersion}`,
    );
  }
  const releases = Array.isArray(registry?.releases) ? registry.releases : [];
  if (releases.length === 0) problems.push('docs/releases.json: releases must not be empty');
  if (!releases.some((release) => release.version === productVersion)) {
    problems.push(`docs/releases.json: no release entry for current version ${productVersion}`);
  }

  const headings = [];
  const re = /^## \[([^\]]+)\](?: - (.+))?/gm;
  let match;
  while ((match = re.exec(changelog))) headings.push({ version: match[1], date: match[2] });
  const headingByVersion = new Map();
  for (const heading of headings) {
    if (headingByVersion.has(heading.version))
      problems.push(`CHANGELOG.md: duplicate section [${heading.version}]`);
    headingByVersion.set(heading.version, heading);
  }
  if (!headingByVersion.has('Unreleased'))
    problems.push('CHANGELOG.md: [Unreleased] section is missing');
  else if (headings[0].version !== 'Unreleased')
    problems.push('CHANGELOG.md: [Unreleased] must be the first release heading');

  const seenVersions = new Set();
  let previous = null;
  for (const release of releases) {
    const label = release.version ?? 'missing version';
    if (!SEMVER.test(release.version ?? '')) {
      problems.push(`docs/releases.json: ${label} is not a semantic version`);
      continue;
    }
    if (seenVersions.has(release.version))
      problems.push(`docs/releases.json: duplicate version ${release.version}`);
    seenVersions.add(release.version);
    if (previous && compareVersions(previous, release.version) <= 0) {
      problems.push('docs/releases.json: releases must be unique and in descending version order');
    }
    previous = release.version;
    if (!isDate(release.date))
      problems.push(`docs/releases.json: ${label} has an invalid date "${release.date ?? ''}"`);
    if (!release.qualification || typeof release.qualification !== 'string')
      problems.push(`docs/releases.json: ${label} needs a qualification`);
    if (release.tag !== null && release.tag !== `v${release.version}`) {
      problems.push(`docs/releases.json: ${label} tag must be null or v${release.version}`);
    }
    if (typeof release.githubRelease !== 'boolean')
      problems.push(`docs/releases.json: ${label} githubRelease must be a boolean`);
    if (
      !release.notes ||
      !release.notes.startsWith('docs/release/') ||
      !fileExists(release.notes)
    ) {
      problems.push(`docs/releases.json: ${label} release notes do not exist: ${release.notes}`);
    }
    if (release.evidence !== null && (!release.evidence || !fileExists(release.evidence))) {
      problems.push(`docs/releases.json: ${label} evidence does not exist: ${release.evidence}`);
    }
    const heading = headingByVersion.get(release.version);
    if (!heading) {
      problems.push(`CHANGELOG.md: no section for release ${release.version}`);
    } else if (heading.date !== release.date) {
      problems.push(
        `CHANGELOG.md: [${release.version}] date ${heading.date ?? '(missing)'} does not match releases.json ${release.date}`,
      );
    }
  }
  for (const heading of headings) {
    if (heading.version === 'Unreleased') continue;
    if (!seenVersions.has(heading.version))
      problems.push(`docs/releases.json: missing entry for changelog release ${heading.version}`);
  }
  return problems;
}

/** Parse `-o, --out <file>` or `--json` into a comparable option signature. */
function parseOptionFlags(flags) {
  let short = null;
  let long = null;
  let value = 'none';
  for (const token of flags.split(/[,\s]+/).filter(Boolean)) {
    if (/^--[A-Za-z0-9][A-Za-z0-9-]*$/.test(token)) long = token;
    else if (/^-[A-Za-z]$/.test(token)) short = token;
    else if (token.startsWith('<')) value = 'required';
    else if (token.startsWith('[')) value = 'optional';
  }
  const name = long ?? short;
  if (!name) return null;
  return { name, short, long, value };
}

function splitArguments(text) {
  const parts = [];
  let start = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "'" || char === '"' || char === '`') {
      index = skipQuotedText(text, index);
      continue;
    }
    if (char === '(' || char === '[' || char === '{') {
      const close = matchingDelimiter(
        text,
        index,
        char,
        char === '(' ? ')' : char === '[' ? ']' : '}',
      );
      index = close === -1 ? text.length : close + 1;
      continue;
    }
    if (char === ',') {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
    index += 1;
  }
  const tail = text.slice(start).trim();
  if (tail !== '' || parts.length > 0) parts.push(tail);
  return parts;
}

/** Read the flags and literal default value from a .option(...) argument list. */
function parseOptionArguments(args) {
  const parts = splitArguments(args);
  const flags = /^['"]([^'"]+)['"]$/.exec(parts[0] ?? '')?.[1];
  const signature = flags ? parseOptionFlags(flags) : null;
  if (!signature) return null;
  const defaultArgument = parts[2] ?? '';
  const defaultValue = /^(['"])([^'"]*)\1$/.exec(defaultArgument)?.[2] ?? null;
  return { ...signature, defaultValue };
}

function skipQuotedText(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (quote === '`' && char === '$' && source[index + 1] === '{') {
      const close = matchingDelimiter(source, index + 1, '{', '}');
      index = close === -1 ? source.length : close + 1;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return source.length;
}

function matchingDelimiter(source, openIndex, open, close) {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const char = source[index];
    if (char === "'" || char === '"' || char === '`') {
      index = skipQuotedText(source, index);
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      const newline = source.indexOf('\n', index + 2);
      index = newline === -1 ? source.length : newline + 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const commentEnd = source.indexOf('*/', index + 2);
      index = commentEnd === -1 ? source.length : commentEnd + 2;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

/** Shared option helpers declared in the CLI source, e.g. addPlanOptions(command). */
function helperOptionDefinitions(source, attributed) {
  const definitions = new Map();
  const pattern =
    /function\s+([A-Za-z_$][\w$]*)\s*\(\s*[A-Za-z_$][\w$]*\s*(?::[^)]*)?\)\s*(?::[^{]*)?\{/g;
  let match;
  while ((match = pattern.exec(source))) {
    const open = match.index + match[0].length - 1;
    const close = matchingDelimiter(source, open, '{', '}');
    const body = source.slice(open + 1, close === -1 ? source.length : close);
    const options = new Map();
    for (const call of body.matchAll(/\.(option|requiredOption|addOption)\s*\(/g)) {
      if (call[1] === 'addOption') continue;
      const callIndex = open + 1 + call.index;
      const parenIndex = callIndex + call[0].length - 1;
      const closeCall = matchingDelimiter(source, parenIndex, '(', ')');
      if (closeCall === -1) continue;
      const parsed = parseOptionArguments(source.slice(parenIndex + 1, closeCall));
      if (parsed) {
        options.set(parsed.name, parsed);
        attributed.add(callIndex);
      }
    }
    if (options.size > 0) definitions.set(match[1], { options, calls: [], body });
  }
  for (const [name, definition] of definitions) {
    const calls = [...definition.body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)]
      .map((entry) => entry[1])
      .filter((call) => call !== name && definitions.has(call));
    definition.calls = [...new Set(calls)];
    delete definition.body;
  }
  return definitions;
}

function collectHelperOptions(name, definitions, options, seen) {
  if (seen.has(name)) return;
  const definition = definitions.get(name);
  if (!definition) return;
  seen.add(name);
  for (const [option, signature] of definition.options) {
    if (!options.has(option)) options.set(option, signature);
  }
  for (const call of definition.calls) collectHelperOptions(call, definitions, options, seen);
}

/** Helper calls that wrap a command chain, e.g. addSessionOption(addPlanOptions(program...)). */
function wrapperHelperNames(source, commandIndex, helpers) {
  const names = [];
  let index = commandIndex - 1;
  const skipSpace = () => {
    while (index >= 0 && /\s/.test(source[index])) index -= 1;
  };
  const readWord = () => {
    const end = index + 1;
    while (index >= 0 && /[A-Za-z0-9_$]/.test(source[index])) index -= 1;
    return source.slice(index + 1, end);
  };
  skipSpace();
  const receiver = readWord();
  if (!receiver) return names;
  skipSpace();
  while (index >= 0 && source[index] === '(') {
    index -= 1;
    skipSpace();
    const name = readWord();
    if (!helpers.has(name)) break;
    names.push(name);
    skipSpace();
  }
  return names;
}

/** Options registered by chained .option(...) calls after a .command(...) call. */
function optionCallsAfter(source, startIndex, attributed) {
  const options = new Map();
  let index = startIndex;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index])) index += 1;
    if (source[index] !== '.') break;
    const callIndex = index;
    const nameStart = index + 1;
    let cursor = nameStart;
    while (cursor < source.length && /[A-Za-z0-9_$]/.test(source[cursor])) cursor += 1;
    const method = source.slice(nameStart, cursor);
    while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
    if (source[cursor] !== '(' || method === 'action') break;
    const close = matchingDelimiter(source, cursor, '(', ')');
    if (close === -1) break;
    if (method === 'option' || method === 'requiredOption') {
      const parsed = parseOptionArguments(source.slice(cursor + 1, close));
      if (parsed) {
        options.set(parsed.name, parsed);
        attributed.add(callIndex);
      }
    }
    index = close + 1;
  }
  return options;
}

function tableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** Read option rows from one reference section and attribute them to its commands. */
function collectSectionOptions(body, keys, keyOf, reportMissingSubheading) {
  const result = new Map(keys.map((key) => [key, new Map()]));
  let currentKey = keys.length === 1 ? keys[0] : null;
  let defaultColumn = null;
  let missingSubheading = false;
  for (const line of body) {
    if (keys.length > 1) {
      const subheading = /^### (.+)$/.exec(line);
      if (subheading) {
        const subKeys = [...subheading[1].matchAll(/`([^`]+)`/g)]
          .map((entry) => keyOf(entry[1]))
          .filter((key) => keys.includes(key));
        if (subKeys.length === 1) {
          currentKey = subKeys[0];
          defaultColumn = null;
          continue;
        }
      }
    }
    const cells = tableCells(line);
    if (!cells) {
      defaultColumn = null;
      continue;
    }
    if (/^option$/i.test(cells[0] ?? '')) {
      const index = cells.findIndex((cell) => /^default$/i.test(cell));
      defaultColumn = index === -1 ? null : index;
      continue;
    }
    const optionCell = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1];
    const signature = optionCell ? parseOptionFlags(optionCell) : null;
    if (!signature) continue;
    if (!currentKey) {
      missingSubheading = true;
      continue;
    }
    const defaultCell = defaultColumn === null ? null : (cells[defaultColumn] ?? '');
    const defaultValue = defaultCell ? (/^`([^`]+)`$/.exec(defaultCell)?.[1] ?? defaultCell) : null;
    result.get(currentKey).set(signature.name, { signature, defaultValue });
  }
  if (missingSubheading) reportMissingSubheading(keys);
  return result;
}

function isSessionSubcommand(source, commandIndex) {
  const before = source.slice(0, commandIndex).split(/\r?\n/);
  for (let step = 2; step <= 4; step += 1) {
    const line = before[before.length - step];
    if (line === undefined) break;
    const text = line.trim();
    if (text === 'session') return true;
    if (text !== '') return false;
  }
  return false;
}

/** Validate that CLI reference commands, headings, options and CI result rows cover the CLI source. */
export function cliDocumentationProblems(commandsSource, reference) {
  const problems = [];
  const attributed = new Set();
  const helpers = helperOptionDefinitions(commandsSource, attributed);
  const all = [];
  const nested = new Set();
  const commandOptions = new Map();
  const commandPattern = /\.command\('([^']+)'\)/g;
  let match;
  while ((match = commandPattern.exec(commandsSource))) {
    const name = match[1].split(/\s+/)[0];
    const isNested = isSessionSubcommand(commandsSource, match.index);
    all.push(name);
    if (isNested) nested.add(name);
    const key = isNested ? `session ${name}` : name;
    const options = optionCallsAfter(commandsSource, match.index + match[0].length, attributed);
    for (const helper of wrapperHelperNames(commandsSource, match.index, helpers)) {
      collectHelperOptions(helper, helpers, options, new Set());
    }
    if (!commandOptions.has(key)) commandOptions.set(key, new Map());
    for (const [option, signature] of options) {
      if (!commandOptions.get(key).has(option)) commandOptions.get(key).set(option, signature);
    }
  }
  for (const call of commandsSource.matchAll(/\.(option|requiredOption|addOption)\s*\(/g)) {
    if (attributed.has(call.index)) continue;
    const line = commandsSource.slice(0, call.index).split(/\r?\n/).length;
    problems.push(`CLI source: cannot read option call .${call[1]}() on line ${line}`);
  }
  const topLevel = [...new Set(all.filter((name) => !nested.has(name)))];
  const sessionSubcommands = [...new Set(all.filter((name) => nested.has(name)))];
  const keyOf = (cell) => {
    const tokens = cell.split(/\s+/);
    if (
      tokens[0] === 'session' &&
      tokens[1] &&
      !tokens[1].startsWith('<') &&
      !tokens[1].startsWith('[')
    ) {
      return `session ${tokens[1]}`;
    }
    return tokens[0];
  };
  const firstCells = (text) => [...text.matchAll(/^\|\s*`([^`]+)`/gm)].map((match) => match[1]);

  const glanceSection = /## Commands at a glance([\s\S]*?)(?:\n## |$)/.exec(reference)?.[1] ?? '';
  const glance = new Set(firstCells(glanceSection).map(keyOf));
  for (const command of topLevel) {
    if (command === 'session') {
      if (![...glance].some((key) => key.startsWith('session '))) {
        problems.push('CLI reference: Commands at a glance has no session subcommand row');
      }
    } else if (!glance.has(command)) {
      problems.push(`CLI reference: Commands at a glance is missing \`${command}\``);
    }
  }
  for (const command of sessionSubcommands) {
    if (!glance.has(`session ${command}`)) {
      problems.push(`CLI reference: Commands at a glance is missing \`session ${command}\``);
    }
  }

  const headings = [...reference.matchAll(/^## (.+)$/gm)].flatMap((match) =>
    [...match[1].matchAll(/`([^`]+)`/g)].map((code) => keyOf(code[1])),
  );
  for (const command of [...topLevel, ...sessionSubcommands.map((name) => `session ${name}`)]) {
    if (command === 'session') continue;
    if (!headings.includes(command)) {
      problems.push(`CLI reference: missing command section for \`${command}\``);
    }
  }

  const jsonSection = /### JSON document([\s\S]*?)(?:\n## |$)/.exec(reference)?.[1] ?? '';
  const results = new Set(firstCells(jsonSection).map(keyOf));
  const refusedInCi = new Set(['mcp', 'studio', 'session']);
  const requiredResults = [
    ...topLevel.filter((command) => !refusedInCi.has(command)),
    ...sessionSubcommands.filter((command) => command !== 'save').map((name) => `session ${name}`),
  ];
  for (const command of requiredResults) {
    if (!results.has(command)) {
      problems.push(`CLI reference: JSON result table is missing \`${command}\``);
    }
  }

  const registeredKeys = [
    ...topLevel.filter((name) => name !== 'session'),
    ...sessionSubcommands.map((name) => `session ${name}`),
  ];
  const registered = new Set(registeredKeys);
  const documentedOptions = new Map();
  const sections = [];
  let section = { heading: '', body: [] };
  for (const line of reference.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      sections.push(section);
      section = { heading: line.slice(3).trim(), body: [] };
    } else {
      section.body.push(line);
    }
  }
  sections.push(section);
  for (const { heading, body } of sections) {
    const keys = [
      ...new Set(
        [...heading.matchAll(/`([^`]+)`/g)]
          .map((entry) => keyOf(entry[1]))
          .filter((key) => registered.has(key)),
      ),
    ];
    if (keys.length === 0) continue;
    const sectionOptions = collectSectionOptions(body, keys, keyOf, (missingKeys) => {
      problems.push(
        `CLI reference: option rows in the section for ${missingKeys.map((key) => `\`${key}\``).join(' / ')} need a command subheading`,
      );
    });
    for (const [key, options] of sectionOptions) {
      const existing = documentedOptions.get(key) ?? new Map();
      for (const [name, entry] of options) existing.set(name, entry);
      documentedOptions.set(key, existing);
    }
  }
  for (const key of registeredKeys) {
    if (!headings.includes(key)) continue;
    const expected = commandOptions.get(key) ?? new Map();
    const documented = documentedOptions.get(key) ?? new Map();
    for (const [option, signature] of expected) {
      const entry = documented.get(option);
      if (!entry) {
        problems.push(`CLI reference: \`${key}\` section is missing option \`${option}\``);
        continue;
      }
      const actual = entry.signature;
      if (actual.short !== signature.short) {
        const expectation = signature.short
          ? `must include short alias \`${signature.short}\``
          : 'must not include a short alias';
        problems.push(`CLI reference: \`${key}\` option \`${option}\` ${expectation}`);
      }
      if (actual.value !== signature.value) {
        const expectation =
          signature.value === 'none'
            ? 'must not take a value'
            : signature.value === 'optional'
              ? 'must take an optional value'
              : 'must take a value';
        problems.push(`CLI reference: \`${key}\` option \`${option}\` ${expectation}`);
      }
      if (signature.defaultValue !== null && entry.defaultValue !== signature.defaultValue) {
        problems.push(
          `CLI reference: \`${key}\` option \`${option}\` default must be \`${signature.defaultValue}\``,
        );
      }
    }
    for (const [option] of documented) {
      if (!expected.has(option)) {
        problems.push(`CLI reference: \`${key}\` section documents unknown option \`${option}\``);
      }
    }
  }
  return problems;
}

/** Validate ADR metadata, numbering and supersession references. */
export function validateAdrFiles(root, files) {
  const problems = [];
  const adrFiles = files.filter((file) => /^docs\/decisions\/\d{4}-.*\.md$/.test(posixPath(file)));
  const byNumber = new Map();
  const documents = [];
  for (const file of adrFiles) {
    const number = /^docs\/decisions\/(\d{4})-/u.exec(posixPath(file))?.[1];
    if (byNumber.has(number)) {
      problems.push(
        `docs/decisions: duplicate ADR number ${number} (${byNumber.get(number)} and ${file})`,
      );
    }
    byNumber.set(number, file);
    documents.push({ file, number, text: readFileSync(join(root, file), 'utf8') });
  }
  for (const { file, number, text } of documents) {
    const heading = /^# (\d{4}) - (.+)$/m.exec(text);
    if (!heading) problems.push(`${file}: heading must be "# NNNN - Title"`);
    else if (heading[1] !== number)
      problems.push(`${file}: heading number ${heading[1]} does not match file number ${number}`);
    const status = /^- Status:\s*(.+)$/m.exec(text)?.[1]?.trim();
    if (!status) problems.push(`${file}: missing Status metadata`);
    else if (!ADR_STATUSES.includes(status)) {
      problems.push(
        `${file}: Status must be one of ${ADR_STATUSES.join(', ')} (found "${status}")`,
      );
    }
    const date = /^- Date:\s*(.+)$/m.exec(text)?.[1]?.trim();
    if (!isDate(date)) problems.push(`${file}: Date must be YYYY-MM-DD (found "${date ?? ''}")`);
    for (const field of ['Supersedes', 'Superseded by']) {
      const value = new RegExp(`^- ${escapeRegExp(field)}:\\s*(.+)$`, 'm').exec(text)?.[1];
      if (!value) {
        problems.push(`${file}: missing ${field} metadata`);
        continue;
      }
      for (const reference of value.matchAll(/\b(\d{4})\b/g)) {
        if (reference[1] === number) {
          problems.push(`${file}: ${field} references itself`);
        } else if (!byNumber.has(reference[1])) {
          problems.push(`${file}: ${field} references unknown ADR ${reference[1]}`);
        }
      }
    }
  }
  return problems;
}
