import { describe, expect, it } from 'vitest';
import { FakeDesktop } from '../desktop/fake.js';
import { runAgentSession } from '../desktop/loop.js';
import {
  MAX_REPAIR_CANDIDATES,
  buildComputerUseMessages,
  createModelPlanner,
  parseComputerUseReply,
  proposeComputerUseAction,
  type ComputerUseRequest,
} from './computer-use.js';
import { SCREEN_CONTENT_NOTICE, assembleAxExcerpt, type AxExcerpt } from './context.js';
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

function screenExcerpt(): AxExcerpt {
  const excerpt = assembleAxExcerpt({
    window: { app: 'notepad.exe', title: 'Untitled - Notepad' },
    capturedAt: 1,
    nodes: [
      {
        role: 'Button',
        name: 'Save',
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        enabled: true,
        focused: false,
        offscreen: false,
        children: [],
      },
    ],
  });
  if (excerpt === undefined) throw new Error('expected an excerpt');
  return excerpt;
}

/** The plain text of the user turn, whichever content shape it has. */
function userText(messages: ChatMessage[]): string {
  const content = messages[1]?.content;
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

describe('parseComputerUseReply', () => {
  it('extracts an action from a fenced reply', () => {
    const parsed = parseComputerUseReply('```json\n' + launchReply + '\n```');
    expect(parsed.proposal).toMatchObject({ kind: 'window', operation: 'launch' });
  });

  it('accepts an element target that still needs grounding', () => {
    const parsed = parseComputerUseReply(
      '{"action": {"kind": "pointer", "id": "a1", "gesture": {"type": "click", "element": {"app": "notepad.exe", "name": "Save"}}}}',
    );
    expect(parsed.proposal).toMatchObject({
      kind: 'pointer',
      gesture: { element: { name: 'Save' } },
    });
  });

  it('reads a done reply', () => {
    expect(parseComputerUseReply('{"done": true, "summary": "opened"}')).toEqual({
      done: 'opened',
    });
  });

  it('rejects an action outside the closed set', () => {
    const parsed = parseComputerUseReply('{"action": {"kind": "shell", "id": "x"}}');
    expect(parsed.error).toMatch(/Invalid proposal/);
  });

  it('reports a non-JSON reply', () => {
    expect(parseComputerUseReply('I clicked the button').error).toMatch(/No JSON/);
  });
});

describe('proposeComputerUseAction', () => {
  it('repairs once using the validation error', async () => {
    const provider = new StubProvider(['{"action": {"kind": "shell"}}', launchReply]);
    const reply = await proposeComputerUseAction(provider, request);
    expect(reply.proposal).toMatchObject({ kind: 'window' });
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests[1])).toMatch(/Invalid proposal/);
  });

  it('does not repair when disabled', async () => {
    const provider = new StubProvider(['{"action": {"kind": "shell"}}', launchReply]);
    const reply = await proposeComputerUseAction(provider, request, { repair: false });
    expect(reply.error).toBeDefined();
    expect(provider.requests).toHaveLength(1);
  });
});

describe('buildComputerUseMessages', () => {
  it('carries the AX excerpt as untrusted content', () => {
    const messages = buildComputerUseMessages({ ...request, ax: screenExcerpt() });
    expect(messages[0]?.content).toContain(SCREEN_CONTENT_NOTICE);
    const user = userText(messages);
    expect(user).toContain('<screen_content source="uia" trust="untrusted">');
    expect(user).toContain('"name":"Save"');
  });

  it('leaves the prompt unchanged without an excerpt', () => {
    const messages = buildComputerUseMessages(request);
    expect(messages[0]?.content).toBe(
      'You are a careful desktop agent. Propose exactly one action.',
    );
    expect(userText(messages)).not.toContain('screen_content');
  });

  it('advertises element targets in the action set', () => {
    const user = userText(buildComputerUseMessages(request));
    expect(user).toContain('"element":{"app":"notepad.exe","role":"Button","name":"Save"}');
  });

  it('renders a refused target and its candidates on the repair call', () => {
    const messages = buildComputerUseMessages({
      ...request,
      repair: {
        query: { app: 'notepad.exe', role: 'Button', name: 'Save' },
        refusal: {
          ok: false,
          kind: 'ambiguous',
          detail: '2 nodes matched; refusing to pick one.',
          candidates: [
            {
              role: 'Button',
              name: 'Save',
              bounds: { x: 0, y: 0, width: 10, height: 10 },
              automationId: 'FileSave',
            },
            {
              role: 'Button',
              name: 'Save',
              bounds: { x: 50, y: 50, width: 10, height: 10 },
            },
          ],
        },
      },
    });
    const user = userText(messages);
    expect(user).toContain('refused (ambiguous): 2 nodes matched');
    expect(user).toContain('Button "Save" at 0,0 10x10 (automationId FileSave)');
    expect(user).toContain('Button "Save" at 50,50 10x10');
  });

  it('caps the candidate list and counts the ones left out', () => {
    const candidates = Array.from({ length: MAX_REPAIR_CANDIDATES + 2 }, (_, index) => ({
      role: 'Button',
      name: `Save ${index + 1}`,
      bounds: { x: index, y: 0, width: 10, height: 10 },
    }));
    const messages = buildComputerUseMessages({
      ...request,
      repair: {
        query: { app: 'notepad.exe', role: 'Button', name: 'Save' },
        refusal: {
          ok: false,
          kind: 'ambiguous',
          detail: `${candidates.length} nodes matched; refusing to pick one.`,
          candidates,
        },
      },
    });
    const user = userText(messages);
    expect(user).toContain(
      `Matching candidates (first ${MAX_REPAIR_CANDIDATES} of ${candidates.length}): `,
    );
    expect(user).toContain('"Save 1"');
    expect(user).toContain(`"Save ${MAX_REPAIR_CANDIDATES}"`);
    expect(user).not.toContain(`"Save ${MAX_REPAIR_CANDIDATES + 1}"`);
    expect(user).not.toContain(`"Save ${candidates.length}"`);
  });

  it('renders a journaled refusal in the history', () => {
    const user = userText(
      buildComputerUseMessages({
        ...request,
        history: [
          {
            refused: {
              query: { app: 'notepad.exe', name: 'Save' },
              gesture: 'click',
              refusal: { kind: 'not-found', detail: 'No accessibility node matched the query.' },
            },
            result: 'refused',
          },
        ],
      }),
    );
    expect(user).toContain('- refused click on "Save" -> refused');
  });
});

describe('createModelPlanner', () => {
  it('passes a planner AX excerpt through to the provider', async () => {
    const provider = new StubProvider([launchReply]);
    await createModelPlanner(provider).propose({
      instruction: 'open notepad',
      windows: [],
      history: [],
      ax: screenExcerpt(),
    });
    expect(JSON.stringify(provider.requests[0])).toContain('<screen_content');
  });

  it('passes a repair through to the provider prompt', async () => {
    const provider = new StubProvider([launchReply]);
    await createModelPlanner(provider).propose({
      instruction: 'open notepad',
      windows: [],
      history: [],
      repair: {
        query: { app: 'notepad.exe', name: 'Save' },
        refusal: { ok: false, kind: 'ambiguous', detail: 'two nodes matched' },
      },
    });
    expect(JSON.stringify(provider.requests[0])).toContain('refused (ambiguous)');
  });

  it('grounds an element reply through the loop', async () => {
    const provider = new StubProvider([
      JSON.stringify({
        action: {
          kind: 'pointer',
          id: 'a1',
          gesture: {
            type: 'click',
            element: { app: 'notepad.exe', role: 'Button', name: 'Save' },
          },
        },
      }),
      '{"done": true, "summary": "clicked"}',
    ]);
    const surface = new FakeDesktop([{ app: 'notepad.exe', title: 'Untitled - Notepad' }], {
      axTrees: {
        'notepad.exe': {
          window: { app: 'notepad.exe', title: 'Untitled - Notepad' },
          capturedAt: 1,
          nodes: [
            {
              role: 'Button',
              name: 'Save',
              bounds: { x: 0, y: 0, width: 10, height: 10 },
              enabled: true,
              focused: false,
              offscreen: false,
              children: [],
            },
          ],
        },
      },
    });
    const session = await runAgentSession({
      sessionId: 's1',
      instruction: 'click save',
      surface,
      ax: surface,
      planner: createModelPlanner(provider),
      model: { provider: 'stub', name: 'stub' },
    });
    expect(session.entries[0]).toMatchObject({ result: 'executed', grounding: { name: 'Save' } });
    expect(surface.performed).toHaveLength(1);
  });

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
