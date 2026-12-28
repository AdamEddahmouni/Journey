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
    if (release.npmRelease !== undefined && release.npmRelease !== null) {
      const npm = release.npmRelease;
      if (
        npm.name !== 'journey-demo' ||
        !isDate(npm.date) ||
        !/^[a-f0-9]{40}$/.test(npm.sourceCommit ?? '')
      ) {
        problems.push(`docs/releases.json: ${label} invalid npm release record`);
      }
    }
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

/** Supported repository discussion category slugs (filename without .yml). */
export const DISCUSSION_TEMPLATE_SLUGS = ['q-a', 'ideas', 'show-and-tell'];

const DISCUSSION_FIELD_TYPES = new Set(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes']);
const DISCUSSION_NON_MARKDOWN = new Set(['input', 'textarea', 'dropdown', 'checkboxes']);
const GITHUB_MAIN_BLOB = /https:\/\/github\.com\/AdamEddahmouni\/Journey\/blob\/main\/([^\s#?)]+)/g;

/**
 * Validate discussion category form YAML under .github/DISCUSSION_TEMPLATE/.
 * Uses structural checks only (no YAML parser dependency).
 */
export function validateDiscussionTemplates(root) {
  const problems = [];
  const directory = join(root, '.github', 'DISCUSSION_TEMPLATE');
  if (!existsSync(directory)) {
    problems.push('.github/DISCUSSION_TEMPLATE: directory is missing');
    return problems;
  }

  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort();

  const expected = new Set(DISCUSSION_TEMPLATE_SLUGS);
  const seen = new Set();

  for (const name of files) {
    const slug = name.replace(/\.ya?ml$/, '');
    const rel = posixPath(relative(root, join(directory, name)));
    if (!expected.has(slug)) {
      problems.push(
        `${rel}: unexpected template slug "${slug}" (expected one of ${[...expected].join(', ')})`,
      );
    }
    if (seen.has(slug)) problems.push(`${rel}: duplicate slug "${slug}"`);
    seen.add(slug);

    const text = readFileSync(join(directory, name), 'utf8');
    if (!/^body:\s*$/m.test(text) && !/^body:\s*\n/m.test(text)) {
      problems.push(`${rel}: must include a top-level body key`);
    }

    const ids = [];
    let nonMarkdown = 0;
    const blocks = text.split(/\n(?= {2}- type: )/);
    for (const block of blocks) {
      const typeMatch = /^\s*- type:\s*(\S+)/m.exec(block);
      if (!typeMatch) continue;
      const type = typeMatch[1];
      if (!DISCUSSION_FIELD_TYPES.has(type)) {
        problems.push(`${rel}: unknown field type "${type}"`);
        continue;
      }
      if (DISCUSSION_NON_MARKDOWN.has(type)) nonMarkdown += 1;
      const idMatch = /^\s+id:\s*(\S+)/m.exec(block);
      if (DISCUSSION_NON_MARKDOWN.has(type)) {
        if (!idMatch) problems.push(`${rel}: ${type} field is missing id`);
        else if (!/^[A-Za-z0-9_-]+$/.test(idMatch[1])) {
          problems.push(`${rel}: id "${idMatch[1]}" has invalid characters`);
        } else ids.push(idMatch[1]);
      } else if (idMatch) {
        problems.push(`${rel}: markdown field must not have an id`);
      }
    }
    if (nonMarkdown === 0)
      problems.push(`${rel}: body must include at least one non-markdown field`);

    const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (duplicateIds.length > 0) {
      problems.push(`${rel}: duplicate field id "${duplicateIds[0]}"`);
    }

    for (const match of text.matchAll(GITHUB_MAIN_BLOB)) {
      const target = join(root, decodeURIComponent(match[1]));
      if (!existsSync(target)) {
        problems.push(`${rel}: GitHub blob link points to missing file ${match[1]}`);
      }
    }
  }

  for (const slug of expected) {
    if (!seen.has(slug)) {
      problems.push(
        `.github/DISCUSSION_TEMPLATE/${slug}.yml: missing template for category ${slug}`,
      );
    }
  }

  return problems;
}
