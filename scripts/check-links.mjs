import { checkLinks, markdownFiles } from './lib/docs.mjs';

const root = process.argv[2] ?? process.cwd();
const files = markdownFiles(root);
const problems = checkLinks(root, files);

for (const problem of problems) console.log(problem);
console.log(
  problems.length === 0
    ? `Checked ${files.length} markdown files: all local links and anchors resolve.`
    : `${problems.length} broken link(s) or anchor(s).`,
);
process.exit(problems.length === 0 ? 0 : 1);
