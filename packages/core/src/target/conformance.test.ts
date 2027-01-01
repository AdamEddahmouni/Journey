import { terminalActionSchema, type TerminalAction } from '@journey/protocol';
import { describeTargetAdapterConformance } from '../../../../tests/helpers/target-adapter-conformance.js';
import type { TerminalProfile, TerminalWaitCondition } from '../terminal/adapter.js';
import { FakeTerminalAdapter } from '../terminal/fake.js';

const action = terminalActionSchema.parse({
  kind: 'terminal',
  id: 'conformance-action',
  operation: 'command',
  command: 'echo ok',
});

describeTargetAdapterConformance<TerminalAction, TerminalProfile, TerminalWaitCondition, unknown>({
  name: 'FakeTerminalAdapter',
  createAdapter: () => new FakeTerminalAdapter({ outputs: { 'echo ok': 'ok\n' } }),
  inputs: () => ({
    launch: { id: 'conformance' },
    action,
    condition: { operation: 'waitFor', text: 'ok', timeoutMs: 1000 },
    invalidAction: { kind: 'terminal', id: 'invalid-action', operation: 'type' },
    invalidCondition: { operation: 'waitFor', text: '', timeoutMs: 1000 },
  }),
  state: (adapter) => {
    const terminal = adapter as unknown as FakeTerminalAdapter;
    return {
      attached: terminal.attached,
      performed: terminal.performed.length,
      synchronized: terminal.synchronized.length,
      output: terminal.output,
      pendingInput: terminal.pendingInput,
      size: terminal.size,
    };
  },
});
