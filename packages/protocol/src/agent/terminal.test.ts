import { describe, expect, it } from 'vitest';
import {
  agentActionSchema,
  agentProposalSchema,
  agentSessionSchema,
  agentTaskSchema,
  desktopProjectSchema,
  terminalActionSchema as fromEntry,
} from '../index.js';
import { desktopActionSchema } from './actions.js';
import { terminalActionSchema, terminalOperationSchema } from './terminal.js';

const action = (operation: Record<string, unknown>) =>
  terminalActionSchema.safeParse({ kind: 'terminal', id: 't1', ...operation });

describe('terminalActionSchema', () => {
  it('accepts each closed operation', () => {
    for (const operation of [
      { operation: 'command', command: 'pnpm test' },
      { operation: 'type', text: 'git status' },
      { operation: 'key', key: 'Ctrl+C' },
      { operation: 'resize', columns: 120, rows: 40 },
      { operation: 'waitFor', text: 'passed', timeoutMs: 5000 },
    ]) {
      expect(action(operation).success).toBe(true);
      expect(terminalOperationSchema.safeParse(operation).success).toBe(true);
    }
  });

  it('is exported from the protocol entry point', () => {
    expect(fromEntry).toBe(terminalActionSchema);
  });

  it('rejects unknown operations and kinds', () => {
    expect(action({ operation: 'paste', text: 'x' }).success).toBe(false);
    expect(
      terminalActionSchema.safeParse({
        kind: 'shell',
        id: 't1',
        operation: 'command',
        command: 'ls',
      }).success,
    ).toBe(false);
  });

  it('requires an action id', () => {
    expect(
      terminalActionSchema.safeParse({ kind: 'terminal', operation: 'command', command: 'ls' })
        .success,
    ).toBe(false);
  });

  it('rejects control characters and outer whitespace in commands', () => {
    for (const command of ['ls\nrm -rf /', 'ls\t-la', ' ls', 'ls ', 'ls\u0000']) {
      expect(action({ operation: 'command', command }).success).toBe(false);
    }
  });

  it('keeps shell-looking characters literal', () => {
    expect(action({ operation: 'command', command: 'ls *.ts | sort' }).success).toBe(true);
  });

  it('rejects control characters in typed and wait text', () => {
    expect(action({ operation: 'type', text: 'hello\nworld' }).success).toBe(false);
    expect(action({ operation: 'waitFor', text: 'done\u001b', timeoutMs: 100 }).success).toBe(
      false,
    );
    expect(action({ operation: 'waitFor', text: '', timeoutMs: 100 }).success).toBe(false);
  });

  it('bounds resize and wait timers', () => {
    expect(action({ operation: 'resize', columns: 10, rows: 24 }).success).toBe(false);
    expect(action({ operation: 'resize', columns: 80, rows: 500 }).success).toBe(false);
    expect(action({ operation: 'waitFor', text: 'ok', timeoutMs: 30_001 }).success).toBe(false);
  });

  it('validates key chords with the existing key grammar', () => {
    expect(action({ operation: 'key', key: 'Ctrl+C' }).success).toBe(true);
    expect(action({ operation: 'key', key: 'Enter' }).success).toBe(true);
    expect(action({ operation: 'key', key: 'Ctrl+Hyper+C' }).success).toBe(false);
  });
});

describe('terminal in the live action union', () => {
  const command = { kind: 'terminal', id: 't1', operation: 'command', command: 'pnpm test' };

  it('joins agentActionSchema and leaves desktopActionSchema closed', () => {
    expect(agentActionSchema.safeParse(command).success).toBe(true);
    expect(desktopActionSchema.safeParse(command).success).toBe(false);
  });

  it('is accepted by the live session and task documents at version 1', () => {
    const session = {
      schemaVersion: 1,
      kind: 'agent.session',
      id: 's1',
      createdAt: '2026-12-31T00:00:00.000Z',
      platform: 'windows',
      instruction: 'Run the tests',
      model: { provider: 'script', name: 'scripted' },
      entries: [{ action: command, risk: 'consequential', decision: 'allow', result: 'executed' }],
    };
    expect(agentSessionSchema.parse(session)).toMatchObject({ schemaVersion: 1 });

    const task = {
      schemaVersion: 1,
      kind: 'agent.task',
      id: 'task-1',
      name: 'Run the tests',
      createdAt: '2026-12-31T00:00:00.000Z',
      platform: 'windows',
      inputs: [],
      steps: [{ action: command }],
    };
    expect(agentTaskSchema.parse(task)).toMatchObject({ schemaVersion: 1 });
  });

  it('is rejected by the desktop proposal, playback and project readers', () => {
    expect(agentProposalSchema.safeParse(command).success).toBe(false);
    expect(desktopActionSchema.safeParse(command).success).toBe(false);
    const project = {
      schemaVersion: 2,
      kind: 'desktop',
      name: 'Desktop session',
      target: { platform: 'windows', viewport: { width: 1280, height: 720 } },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 't1', action: 'desktop', desktop: command, atMs: 0 }],
    };
    expect(desktopProjectSchema.safeParse(project).success).toBe(false);
  });
});
