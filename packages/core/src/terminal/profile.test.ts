import { describe, expect, it } from 'vitest';
import { parseTerminalProfile } from './profile.js';

const fullProfile = {
  id: 'dev-shell',
  program: '/bin/sh',
  args: ['-l'],
  cwd: '/work',
  env: { TERM: 'xterm' },
  secretEnv: ['API_TOKEN'],
  home: '/home/dev',
  temp: ['/tmp'],
  allowUnattendedCommands: true,
};

describe('parseTerminalProfile', () => {
  it('accepts the documented local profile fields and copies the library fields', () => {
    const result = parseTerminalProfile(fullProfile, { requireLaunch: true });
    expect(result).toEqual({ ok: true, profile: fullProfile });

    const minimal = parseTerminalProfile({ id: 'fake-shell' });
    expect(minimal).toEqual({ ok: true, profile: { id: 'fake-shell' } });
  });

  it('requires launch fields only when asked', () => {
    expect(parseTerminalProfile({ id: 'dev-shell' })).toEqual({
      ok: true,
      profile: { id: 'dev-shell' },
    });
    expect(parseTerminalProfile({ id: 'dev-shell' }, { requireLaunch: true })).toEqual({
      ok: false,
      issue: 'needs a non-empty string "program"',
      field: 'program',
    });
    expect(
      parseTerminalProfile({ id: 'dev-shell', program: '  ' }, { requireLaunch: true }),
    ).toEqual({
      ok: false,
      issue: 'needs a non-empty string "program"',
      field: 'program',
    });
    expect(
      parseTerminalProfile({ id: 'dev-shell', program: '/bin/sh' }, { requireLaunch: true }),
    ).toEqual({
      ok: false,
      issue: 'needs a non-empty string "cwd"',
      field: 'cwd',
    });
    expect(
      parseTerminalProfile(
        { id: 'dev-shell', program: '/bin/sh', cwd: '  ' },
        { requireLaunch: true },
      ),
    ).toEqual({
      ok: false,
      issue: 'needs a non-empty string "cwd"',
      field: 'cwd',
    });
  });

  it('rejects non-objects, missing ids and unknown fields without echoing values', () => {
    expect(parseTerminalProfile([])).toEqual({ ok: false, issue: 'must be a JSON object' });
    expect(parseTerminalProfile(null)).toEqual({ ok: false, issue: 'must be a JSON object' });
    expect(parseTerminalProfile({})).toEqual({
      ok: false,
      issue: 'needs a non-empty string "id"',
      field: 'id',
    });
    expect(parseTerminalProfile({ id: '  ' })).toEqual({
      ok: false,
      issue: 'needs a non-empty string "id"',
      field: 'id',
    });
    expect(parseTerminalProfile({ id: 'x', extra: true })).toEqual({
      ok: false,
      issue: 'has an unknown field "extra"',
    });
    const controlKey = parseTerminalProfile({ id: 'x', 'bad\u001b[31m': 'PRIVATE-VALUE' });
    expect(controlKey).toMatchObject({ ok: false });
    if (!controlKey.ok) {
      expect(controlKey.issue).toContain('bad\\x1b[31m');
      expect(controlKey.issue).not.toContain('\u001b');
      expect(controlKey.issue).not.toContain('PRIVATE-VALUE');
    }
  });

  it('rejects wrong field types', () => {
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ id: 'x', program: 1 }, 'program', 'has an invalid "program"'],
      [{ id: 'x', args: 'nope' }, 'args', 'has an invalid "args"'],
      [{ id: 'x', args: [1] }, 'args', 'has an invalid "args"'],
      [{ id: 'x', cwd: 1 }, 'cwd', 'has an invalid "cwd"'],
      [{ id: 'x', env: [] }, 'env', 'has an invalid "env"'],
      [{ id: 'x', env: { API_TOKEN: 123 } }, 'env', 'has an invalid "env"'],
      [{ id: 'x', secretEnv: [1] }, 'secretEnv', 'has an invalid "secretEnv"'],
      [{ id: 'x', home: 1 }, 'home', 'has an invalid "home"'],
      [{ id: 'x', home: [1] }, 'home', 'has an invalid "home"'],
      [{ id: 'x', temp: [1] }, 'temp', 'has an invalid "temp"'],
      [
        { id: 'x', allowUnattendedCommands: 'yes' },
        'allowUnattendedCommands',
        'has an invalid "allowUnattendedCommands"',
      ],
    ];
    for (const [input, field, issue] of cases) {
      expect(parseTerminalProfile(input)).toEqual({ ok: false, issue, field });
    }
  });

  it('rejects bad env names, secret names and NUL bytes without echoing private values', () => {
    const secret = 'PROFILE-LEAK-123456';
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ id: 'x', env: { 'BAD-NAME': secret } }, 'env'],
      [{ id: 'x', env: { '1TOKEN': secret } }, 'env'],
      [{ id: 'x', env: { API_TOKEN: `value\0${secret}` } }, 'env'],
      [{ id: 'x', secretEnv: ['BAD-NAME'] }, 'secretEnv'],
      [{ id: 'x', secretEnv: [''] }, 'secretEnv'],
      [{ id: 'x', program: '/bin/sh\0x' }, 'program'],
      [{ id: 'x', args: [`--token=${secret}\0`] }, 'args'],
      [{ id: 'x', cwd: '/work\0x' }, 'cwd'],
      [{ id: 'x', home: `/home/${secret}\0` }, 'home'],
      [{ id: 'x', temp: [`/tmp\0${secret}`] }, 'temp'],
      [{ id: `bad\0id`, program: '/bin/sh', cwd: '/work' }, 'id'],
    ];
    for (const [input, field] of cases) {
      const result = parseTerminalProfile(input);
      expect(result).toMatchObject({ ok: false, field });
      if (!result.ok) {
        expect(result.issue).not.toContain(secret);
        expect(result.issue).not.toContain('\0');
      }
    }
  });
});
