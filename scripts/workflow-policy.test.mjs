import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  jobBlocks,
  publishWorkflowPolicyProblems,
  unpinnedActionProblems,
} from './validate-release.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowsDir = join(repoRoot, '.github', 'workflows');
const workflowFiles = readdirSync(workflowsDir)
  .filter((name) => name.endsWith('.yml'))
  .sort();
const texts = Object.fromEntries(
  workflowFiles.map((name) => [name, readFileSync(join(workflowsDir, name), 'utf8')]),
);

function triggers(text) {
  const match = /^(?:on|'on'):\s*\n((?:[ \t]+.*\n)+)/m.exec(text);
  return match ? match[0] : '';
}

describe('workflow supply-chain policy (B6)', () => {
  it('pins every external action to a full commit SHA in every workflow', () => {
    for (const [name, text] of Object.entries(texts)) {
      expect(unpinnedActionProblems(text, name), name).toEqual([]);
    }
  });

  it('never uses pull_request_target or stored secrets in workflows', () => {
    for (const [name, text] of Object.entries(texts)) {
      expect(text, name).not.toMatch(/\bpull_request_target\b/);
      expect(text, name).not.toMatch(/\$\{\{\s*secrets\./);
      expect(text, name).not.toMatch(/\bNPM_TOKEN\b|\bNODE_AUTH_TOKEN\b/);
    }
  });

  it('declares explicit top-level permissions in every workflow', () => {
    for (const [name, text] of Object.entries(texts)) {
      expect(text, name).toMatch(/^permissions:/m);
    }
  });

  it('keeps ordinary pull request checks read-only and secret-free', () => {
    for (const name of ['ci.yml', 'conventional-commits.yml', 'media-qualification.yml']) {
      const text = texts[name];
      expect(text, name).toContain('pull_request:');
      for (const [jobName, block] of jobBlocks(text)) {
        expect(block, `${name}:${jobName}`).not.toMatch(
          /\b(id-token|packages|pull-requests|issues):\s*write\b/,
        );
        expect(block, `${name}:${jobName}`).not.toMatch(/\bcontents:\s*write\b/);
        expect(block, `${name}:${jobName}`).not.toMatch(/^\s+environment:/m);
      }
    }
    const publish = texts['publish-npm.yml'];
    expect(publish).toContain('pull_request:');
    const jobs = jobBlocks(publish);
    for (const name of ['pack', 'qualify', 'verify-registry']) {
      expect(jobs.get(name)).not.toMatch(/\b(id-token|contents|packages):\s*write\b/);
      expect(jobs.get(name)).not.toMatch(/^\s+environment:/m);
    }
  });

  it('validates edited PR titles on fork-safe pull_request events and only reads the repo', () => {
    const text = texts['conventional-commits.yml'];
    const block = triggers(text);
    expect(block).toContain('pull_request:');
    expect(block).not.toContain('pull_request_target');
    for (const event of ['opened', 'edited', 'reopened', 'synchronize', 'ready_for_review']) {
      expect(block).toContain(event);
    }
    expect(text).toMatch(/^permissions:\n {2}contents: read\s*$/m);
    expect(text).toContain('PR_TITLE: ${{ github.event.pull_request.title }}');
    // The title reaches the shell only through the environment, never as script text.
    expect(text.match(/\$\{\{\s*github\.event\.pull_request\.title\s*\}\}/g)).toHaveLength(1);
    const runLines = jobBlocks(text)
      .get('conventional-title')
      .split('\n')
      .filter((line) => !line.trim().startsWith('PR_TITLE:'));
    expect(runLines.join('\n')).not.toContain('github.event.pull_request.title');
    expect(text).toContain('printf \'%s\\n\' "$PR_TITLE"');
    expect(text).toContain('commitlint-pr.config.mjs');
  });

  it('installs the published CLI package name in the record composite action', () => {
    const action = readFileSync(
      join(repoRoot, '.github', 'actions', 'journey-record', 'action.yml'),
      'utf8',
    );
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain('npm install -g journey-demo@');
    expect(action).toContain('npx --yes "journey-demo@${JOURNEY_VERSION}" doctor --fix --apply');
    expect(action).toContain('"journey-demo@${JOURNEY_VERSION}" --ci record');
    expect(action).not.toContain('@journey/demo');
  });

  it('keeps Release Please manual, serialized and unable to publish', () => {
    const text = texts['release-please.yml'];
    const block = triggers(text);
    expect(block).toContain('workflow_dispatch:');
    expect(block).not.toContain('push:');
    expect(block).not.toContain('pull_request:');
    expect(text).toMatch(
      /concurrency:\n {2}group: journey-release-please-main\n {2}cancel-in-progress: false/,
    );
    expect(text).toMatch(/^permissions: \{\}/m);
    expect(text).toContain('skip-github-release: true');
    expect(text).toContain(
      'googleapis/release-please-action@27f1e904f8f8f51ba798e71484ab92895a74d0dc',
    );
    expect(text).not.toContain('npm publish');
    expect(text).not.toContain('id-token');
    expect(text).not.toMatch(/^\s+environment:\s*npm\s*$/m);
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual(['propose']);
    expect(jobs.get('propose')).toContain('contents: write');
    expect(jobs.get('propose')).toContain('pull-requests: write');
    expect(jobs.get('propose')).toContain('issues: write');
  });

  it('gates npm publishing behind the protected environment, confirm input and tested bytes', () => {
    const text = texts['publish-npm.yml'];
    expect(publishWorkflowPolicyProblems(text)).toEqual([]);
    expect(text).toContain('node scripts/verify-distribution.mjs artifacts/npm-release/package');
    expect(text).toContain(
      'node scripts/npm-candidate.mjs record artifacts/npm-release/journey-demo.tgz',
    );
    expect(text.match(/npm-candidate\.mjs verify/g)).toHaveLength(3);
    expect(text).toContain('node scripts/validate-release.mjs --publish');
    const publish = jobBlocks(text).get('publish');
    expect(publish).toMatch(/^\s+if:.*github\.event_name == 'workflow_dispatch'/m);
    expect(publish).toMatch(/^\s+needs: qualify\s*$/m);
  });

  it('keeps the release candidate workflow manual and non-publishing', () => {
    const text = texts['release-candidate.yml'];
    const block = triggers(text);
    expect(block).toContain('workflow_dispatch:');
    expect(block).not.toContain('push:');
    expect(block).not.toContain('pull_request:');
    expect(text).toMatch(/^permissions: \{\}/m);
    expect(text).toContain("if: inputs.confirm == 'prepare'");
    expect(text).not.toContain('npm publish');
    expect(text).not.toContain('git push');
    expect(text).not.toContain('id-token');
    expect(text).not.toMatch(/^\s+environment:/m);
  });
});
