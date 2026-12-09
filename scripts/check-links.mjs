import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = process.argv[2] ?? process.cwd();
const files = execSync('git ls-files "*.md"', { cwd: root, encoding: 'utf8' })
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);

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
