/** Offline Release Please SCM for exercising the pinned library against a local git clone. */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Manifest } = require('release-please');
const { LocalGitHub } = require('release-please/build/src/local-github');

export function createLocalReleasePleaseScm(repoRoot) {
  const api = {
    repository: { owner: 'journey-exercise', repo: 'local', defaultBranch: 'main' },
    async *releaseIterator() {},
    async *pullRequestIterator() {},
  };
  return new LocalGitHub(api.repository, api, repoRoot, {});
}

export async function buildReleasePullRequests(repoRoot) {
  const scm = createLocalReleasePleaseScm(repoRoot);
  const manifest = await Manifest.fromManifest(
    scm,
    'main',
    'release-please-config.json',
    '.release-please-manifest.json',
    {},
  );
  const pullRequests = await manifest.buildPullRequests();
  return { scm, pullRequests };
}
