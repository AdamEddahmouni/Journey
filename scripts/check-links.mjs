import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = process.argv[2] ?? process.cwd();

/** Markdown files to check: the tracked set, or the tree when git is absent. */
function markdownFiles() {
  try {
    return execSync('git ls-files "*.md"', { cwd: root, encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    // A source archive has no .git: walk the tree instead, excluding the
    // directories that are never part of the distributed documentation.
    const skip = new Set(['node_modules', '.git', 'artifacts', 'dist', 'dist-server', 'coverage']);
    const found = [];
    const walk = (directory) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.md')) found.push(path);
      }
    };
    walk(root);
    return found;
  }
}

const files = markdownFiles();

let bad = 0;
for (const file of files) {
  const text = readFileSync(resolve(root, file), 'utf8');
  const re = /\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(text))) {
    const target = match[1].trim();
    if (/^(https?:|mailto:|#)/i.test(target)) continue;
    const path = target.split('#')[0];
    if (!path) continue;
    if (!existsSync(resolve(root, dirname(file), path))) {
      console.log(`${file}: broken link -> ${target}`);
      bad++;
    }
  }
}
console.log(
  bad === 0
    ? `Checked ${files.length} markdown files: all local links resolve.`
    : `${bad} broken link(s).`,
);
process.exit(bad === 0 ? 0 : 1);
