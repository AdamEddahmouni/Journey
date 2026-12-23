import { describe, expect, it } from 'vitest';
import { FakeDesktop } from '../desktop/fake.js';
import { runAgentSession } from '../desktop/loop.js';
import {
  createModelPlanner,
  parseComputerUseReply,
  proposeComputerUseAction,
  type ComputerUseRequest,
} from './computer-use.js';
import type { ChatMessage, ModelProvider, ModelReply } from './gateway.js';

class StubProvider implements ModelProvider {
  id = 'stub';
  capabilities = { vision: true, streaming: false, audio: false, structuredOutput: true };
  requests: ChatMessage[][] = [];

  constructor(private readonly replies: string[]) {}

  async complete(messages: ChatMessage[]): Promise<ModelReply> {
    this.requests.push(messages);
    return { text: this.replies.shift() ?? '' };
  }
}

const request: ComputerUseRequest = {
  instruction: 'open notepad',
  windows: [{ app: 'notepad.exe', title: 'Untitled - Notepad' }],
  history: [],
};

const launchReply = JSON.stringify({
  action: { kind: 'window', id: 'a1', operation: 'launch', app: 'notepad.exe' },
});

describe('parseComputerUseReply', () => {
  it('extracts an action from a fenced reply', () => {
    const parsed = parseComputerUseReply('```json\n' + launchReply + '\n```');
    expect(parsed.action).toMatchObject({ kind: 'window', operation: 'launch' });
  });

  it('reads a done reply', () => {
    expect(parseComputerUseReply('{"done": true, "summary": "opened"}')).toEqual({
      done: 'opened',
    });
  });

  it('rejects an action outside the closed set', () => {
    const parsed = parseComputerUseReply('{"action": {"kind": "shell", "id": "x"}}');
    expect(parsed.error).toMatch(/Invalid action/);
  });

  it('reports a non-JSON reply', () => {
    expect(parseComputerUseReply('I clicked the button').error).toMatch(/No JSON/);
  });
});

describe('proposeComputerUseAction', () => {
  it('repairs once using the validation error', async () => {
    const provider = new StubProvider(['{"action": {"kind": "shell"}}', launchReply]);
    const reply = await proposeComputerUseAction(provider, request);
    expect(reply.action).toMatchObject({ kind: 'window' });
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests[1])).toMatch(/Invalid action/);
  });

  it('does not repair when disabled', async () => {
    const provider = new StubProvider(['{"action": {"kind": "shell"}}', launchReply]);
    const reply = await proposeComputerUseAction(provider, request, { repair: false });
    expect(reply.error).toBeDefined();
    expect(provider.requests).toHaveLength(1);
  });
});

describe('createModelPlanner', () => {
  it('drives the loop end to end and stops on done', async () => {
    const provider = new StubProvider([launchReply, '{"done": true, "summary": "opened"}']);
    const session = await runAgentSession({
      sessionId: 's1',
      instruction: 'open notepad',
      surface: new FakeDesktop(),
      planner: createModelPlanner(provider),
      model: { provider: 'stub', name: 'stub' },
    });
    expect(session.entries).toHaveLength(1);
    expect(session.entries[0].result).toBe('executed');
    expect(session.outcome).toBe('completed');
  });

  it('marks the session failed when the planner throws', async () => {
    const provider = new StubProvider(['not json at all']);
    const session = await runAgentSession({
      sessionId: 's1',
      instruction: 'open notepad',
      surface: new FakeDesktop(),
      planner: createModelPlanner(provider, { repair: false }),
      model: { provider: 'stub', name: 'stub' },
    });
    expect(session.outcome).toBe('failed');
  });
});
