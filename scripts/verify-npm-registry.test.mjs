import { describe, expect, it } from 'vitest';
import { registryMismatch } from './verify-npm-registry.mjs';

const version = '0.4.0';
const integrity = 'sha512-expected';
const published = {
  name: 'journey-demo',
  version,
  dist: { integrity },
};
const packument = { versions: { [version]: published }, 'dist-tags': { latest: version } };

describe('npm public registry verification', () => {
  it('accepts the exact live package and tag', () => {
    expect(registryMismatch(packument, version, 'latest', integrity)).toBeNull();
  });
  it('rejects a staged placeholder without the intended public release', () => {
    const staged = { versions: { '0.0.0-stage': {} }, 'dist-tags': { latest: '0.0.0-stage' } };
    expect(registryMismatch(staged, version, 'latest', integrity)).toMatch(/not publicly listed/);
  });
  it('rejects a mismatched tarball', () => {
    expect(registryMismatch(packument, version, 'latest', 'sha512-other')).toMatch(/integrity/);
  });
  it('rejects a different package identity', () => {
    const wrong = { ...packument, versions: { [version]: { ...published, name: 'other' } } };
    expect(registryMismatch(wrong, version, 'latest', integrity)).toMatch(/identity/);
  });
  it('rejects an incorrect dist-tag', () => {
    expect(registryMismatch(packument, version, 'next', integrity)).toMatch(/dist-tag/);
  });
});
