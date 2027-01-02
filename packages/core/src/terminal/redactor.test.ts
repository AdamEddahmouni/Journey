import { describe, expect, it } from 'vitest';
import { resolveTerminalSecrets, TerminalRedactor } from './redactor.js';

const github = 'ghp_Adversarial1234567890abcdef';
const openai = 'sk-proj-Adversarial1234567890';
const aws = 'AKIAIOSFODNN7EXAMPLE';
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlX3Rlc3Q';
const bearer = 'bearer-token-1234567890';
const basic = 'dXNlcjpwYXNzd29yZA==';
const email = 'ada.lovelace@example.test';
const uuid = '123e4567-e89b-12d3-a456-426614174000';
const hex = 'abcdef0123456789abcdef0123456789';
const tokenLike = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
const card = '4111 1111 1111 1111';
const pemBody = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==';
const pem = `-----BEGIN OPENSSH PRIVATE KEY-----\n${pemBody}\n-----END OPENSSH PRIVATE KEY-----`;

describe('resolveTerminalSecrets', () => {
  it('returns declared values and names only the missing variable in errors', () => {
    expect(resolveTerminalSecrets(['TOKEN'], { TOKEN: 'value-1' })).toEqual(['value-1']);
    let error: Error | undefined;
    try {
      resolveTerminalSecrets(['MISSING_TOKEN'], { OTHER: 'value-1' });
    } catch (caught) {
      error = caught as Error;
    }
    expect(error?.message).toBe('Terminal secret variable "MISSING_TOKEN" is not set.');
    expect(error?.message).not.toContain('value-1');
    expect(() => resolveTerminalSecrets(['EMPTY'], { EMPTY: '' })).toThrow(/EMPTY/);
  });
});

describe('TerminalRedactor declared secrets', () => {
  it('masks raw, URL-encoded and base64 forms without leaving the value', () => {
    const declared = 's3cr3t value/with?chars';
    const redactor = new TerminalRedactor({ secrets: [declared] });
    const encoded = encodeURIComponent(declared);
    const base64 = Buffer.from(declared, 'utf8').toString('base64');
    const bare = base64.replace(/=+$/, '');
    const output = redactor.redactText(`raw=${declared} enc=${encoded} b64=${base64} bare=${bare}`);
    expect(output).not.toContain(declared);
    expect(output).not.toContain(encoded);
    expect(output).not.toContain(base64);
    expect(output).not.toContain(bare);
    expect(output).toContain('raw=');
    expect(output).toContain('enc=');
    expect(redactor.report().counts['declared-secret']).toBe(4);
    expect(JSON.stringify(redactor.report())).not.toContain(declared);
  });

  it('masks declared secrets split across chunks and whitespace', () => {
    const declared = 'alpha beta gamma';
    const redactor = new TerminalRedactor({ secrets: [declared] });
    expect(redactor.push('echo alpha ', 'step-1')).toBe('echo ');
    expect(redactor.push('bet', 'step-1')).toBe('');
    expect(redactor.push('a gamma done\n', 'step-1')).toBe('**************** done\n');
    expect(redactor.flush()).toBe('');
    expect(redactor.report()).toMatchObject({
      counts: { 'declared-secret': 1 },
      redactedStepIds: ['step-1'],
      totalRedactions: 1,
    });
  });

  it('masks the same display width for wide characters', () => {
    const redactor = new TerminalRedactor({ secrets: ['密码'] });
    expect(redactor.redactText('key 密码 end')).toBe('key **** end');
  });
});

describe('TerminalRedactor pattern rules', () => {
  it('masks provider keys, JWT, Bearer and Basic values and keeps the header word', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.redactText(
      [
        `github ${github}`,
        `openai ${openai}`,
        `aws ${aws}`,
        `jwt ${jwt}`,
        `Bearer ${bearer}`,
        `Basic ${basic}`,
      ].join('\n'),
    );
    for (const value of [github, openai, aws, jwt, bearer, basic]) {
      expect(output).not.toContain(value);
    }
    expect(output).toContain('Bearer ');
    expect(output).toContain('Basic ');
    expect(redactor.report().counts['provider-key']).toBe(3);
    expect(redactor.report().counts.jwt).toBe(1);
    expect(redactor.report().counts.bearer).toBe(1);
    expect(redactor.report().counts.basic).toBe(1);
  });

  it('masks provider tokens across ANSI color runs and keeps escape layout', () => {
    const redactor = new TerminalRedactor();
    const first = 'ghp_ABC';
    const second = 'DEF123456';
    const input = `\x1b[32m${first}\x1b[31m${second}\x1b[0m\n`;
    const output = redactor.redactText(input);
    expect(output).toBe(
      `\x1b[32m${'*'.repeat(first.length)}\x1b[31m${'*'.repeat(second.length)}\x1b[0m\n`,
    );
    expect(output).not.toContain(github);
    expect(redactor.report().counts['provider-key']).toBe(1);
  });

  it('uses [redacted] for an inline match wider than 64 columns', () => {
    const redactor = new TerminalRedactor();
    const long = 'A1'.repeat(40);
    expect(redactor.redactText(`start ${long} end`)).toBe('start [redacted] end');
  });

  it('masks sensitive key=value and --flag=value forms but keeps other fields', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.redactText(
      'password=hunter2-super --api-key=abc123 GITHUB_TOKEN=ghp_X1234567 secret: value123 count=5 normal=visible',
    );
    for (const value of ['hunter2-super', 'abc123', 'ghp_X1234567', 'value123']) {
      expect(output).not.toContain(value);
    }
    expect(output).toContain('count=5');
    expect(output).toContain('normal=visible');
    expect(redactor.report().counts['sensitive-assignment']).toBe(3);
    expect(redactor.report().counts['provider-key']).toBe(1);
  });

  it('keeps ordinary token-named fields and the Bearer scheme word readable', () => {
    const redactor = new TerminalRedactor();
    expect(redactor.redactText('max_tokens=100 tokenizer=gpt4 --tokenizer=cl100k')).toBe(
      'max_tokens=100 tokenizer=gpt4 --tokenizer=cl100k',
    );
    const auth = redactor.redactText('Authorization: Bearer abc12345');
    expect(auth).toBe(`Authorization: Bearer ${'*'.repeat(8)}`);
    expect(auth).not.toContain('abc12345');
  });

  it('redacts URLs: userinfo, fragments and sensitive query values stay out', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.redactText(
      'open https://user:pass@example.test/reset?token=abc123&tab=settings#frag and postgres://dbuser:dbpass@localhost:5432/app?secret=xyz',
    );
    for (const value of ['user:pass', 'abc123', 'frag', 'dbuser', 'dbpass', 'xyz']) {
      expect(output).not.toContain(value);
    }
    expect(output).toContain('https://example.test/reset');
    expect(output).toContain('tab=settings');
    expect(output).toContain('postgres://localhost:5432/app');
    expect(redactor.report().counts.url).toBe(2);
  });

  it('masks emails, UUIDs, long hex, token-like strings and card-like numbers', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.redactText(
      `mail ${email} id ${uuid} sha ${hex} tok ${tokenLike} card ${card}`,
    );
    for (const value of [email, uuid, hex, tokenLike, card]) {
      expect(output).not.toContain(value);
    }
    const counts = redactor.report().counts;
    expect(counts.email).toBe(1);
    expect(counts.uuid).toBe(1);
    expect(counts['hex-token']).toBe(1);
    expect(counts['token-like']).toBe(1);
    expect(counts['card-number']).toBe(1);
  });

  it('replaces PEM private key blocks with one marker', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.redactText(`before\n${pem}\nafter`);
    expect(output).toBe('before\n[redacted]\nafter');
    expect(output).not.toContain(pemBody);
    expect(redactor.report().counts.pem).toBe(1);
  });

  it('leaves ordinary CLI output readable', () => {
    const redactor = new TerminalRedactor();
    const text = '12 tests passed in 3.4s\nnode v24.22.1\n/usr/bin/env\n';
    expect(redactor.redactText(text)).toBe(text);
    expect(redactor.report().totalRedactions).toBe(0);
  });
});

describe('TerminalRedactor paths', () => {
  it('replaces home, temp and cwd roots without touching similar paths', () => {
    const redactor = new TerminalRedactor({
      home: '/home/ada',
      temp: '/tmp/ada-tmp',
      cwd: '/home/ada/project',
    });
    const output = redactor.redactText(
      'cwd /home/ada/project/src file /home/ada/.bashrc tmp /tmp/ada-tmp/x other /home/adam/x',
    );
    expect(output).toBe('cwd [workspace]/src file [home]/.bashrc tmp [tmp]/x other /home/adam/x');
    const counts = redactor.report().counts;
    expect(counts['workspace-path']).toBe(1);
    expect(counts['home-path']).toBe(1);
    expect(counts['temp-path']).toBe(1);
  });

  it('matches Windows roots with either slash style', () => {
    const redactor = new TerminalRedactor({ home: 'C:\\Users\\Ada' });
    expect(redactor.redactText('at C:\\Users\\Ada\\notes.txt')).toBe('at [home]\\notes.txt');
    expect(redactor.redactText('at C:/Users/Ada/notes.txt')).toBe('at [home]/notes.txt');
  });

  it('trims trailing separators without backtracking on long roots', () => {
    const trailing = new TerminalRedactor({ home: '/home/ada///' });
    expect(trailing.redactText('file /home/ada/notes.txt')).toBe('file [home]/notes.txt');
    const adversarial = new TerminalRedactor({ temp: `/${'/'.repeat(10_000)}x` });
    expect(adversarial.redactText('plain text')).toBe('plain text');
  });
});

describe('TerminalRedactor streaming', () => {
  it('holds a split token across chunks and catches it across ANSI codes', () => {
    const redactor = new TerminalRedactor();
    expect(redactor.push('echo -n ghp_AB', 'step-1')).toBe('echo -n ');
    expect(redactor.push('\x1b[31m', 'step-1')).toBe('');
    expect(redactor.push('CDEF123456\n', 'step-1')).toBe(
      `${'*'.repeat(6)}\x1b[31m${'*'.repeat(10)}\n`,
    );
    expect(redactor.push('$ ', 'step-1')).toBe('$ ');
    expect(redactor.flush()).toBe('');
    expect(redactor.report()).toMatchObject({
      counts: { 'provider-key': 1 },
      redactedStepIds: ['step-1'],
    });
  });

  it('does not emit a split Bearer value or partial key=value assignment', () => {
    const redactor = new TerminalRedactor();
    expect(redactor.push('curl -H "Authorization: Bearer abc', 'step-1')).toBe(
      'curl -H "Authorization: ',
    );
    expect(redactor.push('12345" https://example.test\n', 'step-1')).not.toContain('abc12345');
    expect(redactor.push('password = hunt', 'step-2')).toBe('');
    expect(redactor.push('er2 rest\n', 'step-2')).toBe('password = ******* rest\n');
    expect(redactor.report().redactedStepIds).toEqual(['step-1', 'step-2']);
  });

  it('streams a PEM block across chunks and at unclosed flush', () => {
    const redactor = new TerminalRedactor();
    expect(redactor.push('before\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl', 'step-1')).toBe(
      'before\n',
    );
    expect(redactor.push('\n-----END OPENSSH PRIVATE KEY-----\nafter\n', 'step-1')).toBe(
      '[redacted]\nafter\n',
    );
    expect(redactor.report().counts.pem).toBe(1);

    const unclosed = new TerminalRedactor();
    expect(unclosed.push('x\n-----BEGIN RSA PRIVATE KEY-----\nabc', 'step-2')).toBe('x\n');
    expect(unclosed.flush()).toBe('[redacted]');
    expect(unclosed.report().counts.pem).toBe(1);
  });

  it('drops OSC 52 clipboard writes, including declared-secret encodings, and keeps OSC 8 inert', () => {
    const declared = 'my-clipboard-secret';
    const redactor = new TerminalRedactor({ secrets: [declared] });
    const osc52 = `\x1b]52;c;${Buffer.from(declared, 'utf8').toString('base64')}\x07`;
    const osc8 = '\x1b]8;;https://example.test\x1b\\click\x1b]8;;\x1b\\';
    const output = redactor.redactText(`${osc52}${osc8} ${github}\n`);
    expect(output).not.toContain(osc52);
    expect(output).not.toContain(Buffer.from(declared, 'utf8').toString('base64'));
    expect(output).toContain(osc8);
    expect(output).toContain('click');
    expect(output).not.toContain(github);
    expect(redactor.report().counts.osc52).toBe(1);
  });

  it('handles invalid UTF-8 bytes with a replacement character', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.push(new Uint8Array([0x61, 0xff, 0x62, 0x0a]));
    expect(output).toBe('a\uFFFDb\n');
    expect(redactor.flush()).toBe('');
  });

  it('bounds the carry buffer for an unbroken oversized token', () => {
    const redactor = new TerminalRedactor();
    const output = redactor.push('x'.repeat(20_000));
    expect(output).toBe('[redacted]');
    expect(redactor.report().counts.oversized).toBe(1);
    expect(redactor.flush()).toBe('');
  });

  it('keeps hiding a declared secret that crosses the carry cap', () => {
    const tail = 'TAILSECRET';
    const declared = `${'x'.repeat(9000)}${tail}`;
    const redactor = new TerminalRedactor({ secrets: [declared] });
    const first = redactor.push(`start ${'x'.repeat(9000)}`);
    expect(first).toBe('start [redacted]');
    const second = redactor.push(`${tail} end\n`);
    expect(second).not.toContain(tail);
    expect(second).toBe(`${'*'.repeat(tail.length)} end\n`);
    expect(redactor.flush()).not.toContain(tail);
    expect(redactor.report().counts['declared-secret']).toBe(1);
  });
});

describe('TerminalRedactor adversarial corpus report', () => {
  it('contains no corpus secret and reports matching counts by category', () => {
    const declared = 'corpus-declared-secret-42';
    const redactor = new TerminalRedactor({
      secrets: [declared],
      home: '/home/ada',
      temp: '/tmp/ada',
      cwd: '/home/ada/app',
    });
    const stream = [
      `declared ${declared}`,
      `encoded ${encodeURIComponent(declared)}`,
      `b64 ${Buffer.from(declared, 'utf8').toString('base64')}`,
      `github ${github}`,
      `openai ${openai}`,
      `aws ${aws}`,
      `jwt ${jwt}`,
      `Bearer ${bearer}`,
      `Basic ${basic}`,
      'password=hunter2-super',
      'https://user:pass@example.test/cb?token=abc123#frag',
      `mail ${email}`,
      `uuid ${uuid}`,
      `hex ${hex}`,
      `tok ${tokenLike}`,
      `card ${card}`,
      pem,
      'paths /home/ada/app/src /home/ada/.ssh /tmp/ada/file',
    ].join('\n');
    let output = '';
    const size = 37;
    for (let i = 0; i < stream.length; i += size) {
      output += redactor.push(stream.slice(i, i + size), 'corpus');
    }
    output += redactor.flush();
    const secrets = [
      declared,
      encodeURIComponent(declared),
      Buffer.from(declared, 'utf8').toString('base64'),
      github,
      openai,
      aws,
      jwt,
      bearer,
      basic,
      'hunter2-super',
      'user:pass',
      'abc123',
      'frag',
      email,
      uuid,
      hex,
      tokenLike,
      card,
      pemBody,
    ];
    for (const secret of secrets) {
      expect(output).not.toContain(secret);
    }
    const report = redactor.report();
    expect(report.redactedStepIds).toEqual(['corpus']);
    expect(report.counts['declared-secret']).toBe(3);
    expect(report.counts['provider-key']).toBe(3);
    expect(report.counts.pem).toBe(1);
    expect(report.counts['workspace-path']).toBe(1);
    expect(report.counts['home-path']).toBe(1);
    expect(report.counts['temp-path']).toBe(1);
    expect(report.totalRedactions).toBe(
      Object.values(report.counts).reduce((sum, count) => sum + count, 0),
    );
    for (const secret of secrets) {
      expect(JSON.stringify(report)).not.toContain(secret);
    }
  });
});
