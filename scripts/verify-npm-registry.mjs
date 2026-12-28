/** Verify the live npm distribution matches the tested tarball. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function registryMismatch(packument, version, tag, integrity) {
  const published = packument.versions?.[version];
  if (!published) return 'Version ' + version + ' is not publicly listed.';
  if (published.name !== 'journey-demo' || published.version !== version) {
    return 'Registry package identity does not match.';
  }
  if (published.dist?.integrity !== integrity) return 'Published tarball integrity does not match.';
  if (packument['dist-tags']?.[tag] !== version) {
    return 'Expected dist-tag ' + tag + ' does not point to ' + version + '.';
  }
  return null;
}

async function main() {
  const tarball = process.argv[2];
  const version = process.argv[3] ?? process.env.GITHUB_REF_NAME?.replace(/^v/, '');
  if (!tarball || !version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Usage: node scripts/verify-npm-registry.mjs <tarball> <version>');
  }
  const tag = version.includes('-') ? 'next' : 'latest';
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(tarball)).digest('base64');
  let reason = 'Registry did not respond.';
  // The registry can briefly serve cached package metadata after publishing.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const response = await fetch('https://registry.npmjs.org/journey-demo', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
        headers: { accept: 'application/vnd.npm.install-v1+json' },
      });
      reason = response.ok
        ? registryMismatch(await response.json(), version, tag, integrity)
        : 'Registry returned HTTP ' + response.status + '.';
    } catch (error) {
      reason = error.message;
    }
    if (reason === null) {
      console.log('Verified public journey-demo@' + version + ' (' + tag + '): ' + integrity);
      return;
    }
    console.log('Registry verification pending: ' + reason);
    if (attempt < 9) await delay(10_000);
  }
  throw new Error(
    'Publication is not verified: ' +
      reason +
      ' Check npm Staged Packages and registry status before retrying.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
