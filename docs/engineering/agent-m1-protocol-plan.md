# Agent protocol slice implementation plan (M1 part 1)

<!-- docs-status:historical -->

> **Historical record (completed and merged).** This implementation plan is kept for provenance.
> Unchecked boxes show the original planning state, not pending work. It is not current status or
> policy.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the desktop action kinds and the agent session journal to `packages/protocol`,
validated and tested, without touching the Journey project schema.

**Architecture:** A new `agent/` module beside the existing protocol files: shared primitives, the
four action kinds as one discriminated union, and the session journal document. Tests are
colocated, exports go through `agent/index.ts`, and the Journey project schema stays exactly as it
is (decision D3: separate agent documents first).

**Tech Stack:** TypeScript, Zod 4.6.7, Vitest.

## Global Constraints

- No change to `projectSchema`, `stepSchema` or `SCHEMA_VERSION`. The project schema stays at 1.
- Every bound is explicit: no unbounded strings, arrays or numbers.
- Application identity is a name such as `notepad.exe`, never a filesystem path.
- Coordinates are pixels on the physical virtual desktop, which can be negative when a monitor
  sits left of or above the primary one.
- The risk class and the policy decision are outputs of the policy engine, recorded in the
  journal; they are never supplied by the model.
- The repository's `pnpm verify` must stay green: lint, format, typecheck and tests.

## File Structure

- Create `packages/protocol/src/agent/primitives.ts` - ids, points, application identity,
  timestamps.
- Create `packages/protocol/src/agent/actions.ts` - pointer, keys, window and waitFor.
- Create `packages/protocol/src/agent/session.ts` - journal entries and the session document.
- Create `packages/protocol/src/agent/index.ts` - re-exports.
- Create `packages/protocol/src/agent/primitives.test.ts`, `actions.test.ts`, `session.test.ts`.
- Modify `packages/protocol/src/index.ts` - export the agent module.
- Modify `docs/product/compatibility.md` - one paragraph: agent documents are not projects.

---

### Task 1: Shared primitives

**Files:**

- Create: `packages/protocol/src/agent/primitives.ts`
- Test: `packages/protocol/src/agent/primitives.test.ts`

**Interfaces:**

- Produces: `agentIdSchema`, `pointSchema`, `appIdentitySchema`, `timestampSchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { appIdentitySchema, pointSchema } from './primitives';

describe('pointSchema', () => {
  it('accepts negative coordinates for a monitor left of the primary', () => {
    expect(pointSchema.parse({ x: -1920, y: 120 })).toEqual({ x: -1920, y: 120 });
  });

  it('rejects fractional and out-of-range coordinates', () => {
    expect(pointSchema.safeParse({ x: 1.5, y: 0 }).success).toBe(false);
    expect(pointSchema.safeParse({ x: 40_000, y: 0 }).success).toBe(false);
  });
});

describe('appIdentitySchema', () => {
  it('accepts an executable or bundle identity', () => {
    expect(appIdentitySchema.parse('notepad.exe')).toBe('notepad.exe');
  });

  it('rejects a filesystem path', () => {
    expect(appIdentitySchema.safeParse('C:\\Windows\\notepad.exe').success).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/primitives.test.ts`
Expected: FAIL - cannot resolve `./primitives`.

- [ ] **Step 3: Write the minimal implementation**

```ts
import { z } from 'zod';

/** An id shared by every agent action and journal entry. */
export const agentIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'IDs may only contain letters, digits, "-" and "_"');

/**
 * A pixel point on the physical virtual desktop. Negative coordinates are
 * valid when a monitor sits left of or above the primary one.
 */
export const pointSchema = z.object({
  x: z.number().int().min(-32_768).max(32_767),
  y: z.number().int().min(-32_768).max(32_767),
});

/**
 * How a desktop application is named: an executable or bundle identity such
 * as "notepad.exe" or "com.apple.TextEdit", never a filesystem path.
 */
export const appIdentitySchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\\/]/.test(value), 'Use an application identity, not a path');

/** ISO-8601 UTC timestamp. */
export const timestampSchema = z.iso.datetime();
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/primitives.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add agent protocol primitives"
```

---

### Task 2: Pointer action

**Files:**

- Create: `packages/protocol/src/agent/actions.ts`
- Test: `packages/protocol/src/agent/actions.test.ts`

**Interfaces:**

- Consumes: `agentIdSchema`, `pointSchema` from Task 1.
- Produces: `pointerActionSchema`, `pointerGestureSchema`, `pointerButtonSchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { pointerActionSchema } from './actions';

describe('pointerActionSchema', () => {
  it('defaults a click to the left button', () => {
    const parsed = pointerActionSchema.parse({
      kind: 'pointer',
      id: 'a1',
      gesture: { type: 'click', point: { x: 10, y: 20 } },
    });
    expect(parsed.gesture).toMatchObject({ type: 'click', button: 'left' });
  });

  it('requires both ends of a drag', () => {
    expect(
      pointerActionSchema.safeParse({
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'drag', from: { x: 0, y: 0 } },
      }).success,
    ).toBe(false);
  });

  it('bounds scroll deltas', () => {
    expect(
      pointerActionSchema.safeParse({
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'scroll', point: { x: 0, y: 0 }, deltaX: 0, deltaY: 20_000 },
      }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: FAIL - `pointerActionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

```ts
import { z } from 'zod';
import { agentIdSchema, pointSchema } from './primitives';

export const pointerButtonSchema = z.enum(['left', 'right', 'middle']);

export const pointerGestureSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), point: pointSchema }),
  z.object({
    type: z.literal('click'),
    point: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('doubleClick'),
    point: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('drag'),
    from: pointSchema,
    to: pointSchema,
    button: pointerButtonSchema.default('left'),
  }),
  z.object({
    type: z.literal('scroll'),
    point: pointSchema,
    deltaX: z.number().int().min(-10_000).max(10_000),
    deltaY: z.number().int().min(-10_000).max(10_000),
  }),
]);

export const pointerActionSchema = z.object({
  kind: z.literal('pointer'),
  id: agentIdSchema,
  gesture: pointerGestureSchema,
});
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the pointer action"
```

---

### Task 3: Keys action

**Files:**

- Modify: `packages/protocol/src/agent/actions.ts`
- Modify: `packages/protocol/src/agent/actions.test.ts`

**Interfaces:**

- Consumes: `agentIdSchema`.
- Produces: `keysActionSchema`, `keysInputSchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { keysActionSchema } from './actions';

describe('keysActionSchema', () => {
  it('accepts a modifier chord', () => {
    expect(
      keysActionSchema.safeParse({
        kind: 'keys',
        id: 'k1',
        input: { type: 'chord', chord: 'Ctrl+Shift+S' },
      }).success,
    ).toBe(true);
  });

  it('rejects an unknown key name', () => {
    expect(
      keysActionSchema.safeParse({
        kind: 'keys',
        id: 'k1',
        input: { type: 'chord', chord: 'Ctrl+Meta+S' },
      }).success,
    ).toBe(false);
  });

  it('rejects empty text', () => {
    expect(
      keysActionSchema.safeParse({ kind: 'keys', id: 'k1', input: { type: 'text', text: '' } })
        .success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: FAIL - `keysActionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

Add to `actions.ts`:

```ts
/**
 * A modifier chord using Journey's documented key names. Unknown keys are a
 * protocol error, not a runtime surprise.
 */
const KEY_CHORD =
  /^((Ctrl|Alt|Shift|Win)\+)*(F([1-9]|1[0-2])|Enter|Escape|Tab|Backspace|Delete|Space|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|[A-Za-z0-9])$/;

export const keysInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(500) }),
  z.object({
    type: z.literal('chord'),
    chord: z.string().min(2).max(40).regex(KEY_CHORD, 'Unsupported key chord'),
  }),
]);

export const keysActionSchema = z.object({
  kind: z.literal('keys'),
  id: agentIdSchema,
  input: keysInputSchema,
});
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the keys action"
```

---

### Task 4: Window action

**Files:**

- Modify: `packages/protocol/src/agent/actions.ts`
- Modify: `packages/protocol/src/agent/actions.test.ts`

**Interfaces:**

- Consumes: `agentIdSchema`, `appIdentitySchema`.
- Produces: `windowActionSchema`, `windowOperationSchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { windowActionSchema } from './actions';

describe('windowActionSchema', () => {
  it('accepts focusing an app with a title match', () => {
    expect(
      windowActionSchema.parse({
        kind: 'window',
        id: 'w1',
        operation: 'focus',
        app: 'notepad.exe',
        titleMatch: 'Untitled',
      }),
    ).toMatchObject({ operation: 'focus', app: 'notepad.exe' });
  });

  it('rejects an unknown operation', () => {
    expect(
      windowActionSchema.safeParse({ kind: 'window', id: 'w1', operation: 'maximize', app: 'x' })
        .success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: FAIL - `windowActionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

Add to `actions.ts` (import `appIdentitySchema` too):

```ts
export const windowOperationSchema = z.enum(['focus', 'launch', 'close']);

export const windowActionSchema = z.object({
  kind: z.literal('window'),
  id: agentIdSchema,
  operation: windowOperationSchema,
  app: appIdentitySchema,
  titleMatch: z.string().min(1).max(200).optional(),
});
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the window action"
```

---

### Task 5: waitFor action

**Files:**

- Modify: `packages/protocol/src/agent/actions.ts`
- Modify: `packages/protocol/src/agent/actions.test.ts`

**Interfaces:**

- Consumes: `agentIdSchema`, `appIdentitySchema`.
- Produces: `waitForActionSchema`, `waitConditionSchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { waitForActionSchema } from './actions';

describe('waitForActionSchema', () => {
  it('accepts a window condition', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 5000,
      }).success,
    ).toBe(true);
  });

  it('bounds the timeout', () => {
    expect(
      waitForActionSchema.safeParse({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 60_000,
      }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: FAIL - `waitForActionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

Add to `actions.ts`:

```ts
export const waitConditionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('window'),
    app: appIdentitySchema,
    titleMatch: z.string().min(1).max(200).optional(),
  }),
  z.object({
    type: z.literal('element'),
    app: appIdentitySchema,
    name: z.string().min(1).max(200),
    role: z.string().min(1).max(60).optional(),
  }),
]);

export const waitForActionSchema = z.object({
  kind: z.literal('waitFor'),
  id: agentIdSchema,
  condition: waitConditionSchema,
  timeoutMs: z.number().int().min(0).max(30_000),
});
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the waitFor action"
```

---

### Task 6: The agent action union

**Files:**

- Modify: `packages/protocol/src/agent/actions.ts`
- Modify: `packages/protocol/src/agent/actions.test.ts`

**Interfaces:**

- Consumes: the four action schemas.
- Produces: `agentActionSchema`, type `AgentAction`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { agentActionSchema } from './actions';

describe('agentActionSchema', () => {
  it('dispatches on kind', () => {
    const parsed = agentActionSchema.parse({
      kind: 'pointer',
      id: 'a1',
      gesture: { type: 'move', point: { x: 1, y: 2 } },
    });
    expect(parsed.kind).toBe('pointer');
  });

  it('rejects an unknown kind', () => {
    expect(agentActionSchema.safeParse({ kind: 'shell', id: 'x' }).success).toBe(false);
  });

  it('strips unknown fields', () => {
    const parsed = agentActionSchema.parse({
      kind: 'window',
      id: 'w1',
      operation: 'focus',
      app: 'notepad.exe',
      command: 'rm -rf /',
    });
    expect(parsed).not.toHaveProperty('command');
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: FAIL - `agentActionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

Add to `actions.ts`:

```ts
export const agentActionSchema = z.discriminatedUnion('kind', [
  pointerActionSchema,
  keysActionSchema,
  windowActionSchema,
  waitForActionSchema,
]);

export type AgentAction = z.infer<typeof agentActionSchema>;
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/actions.test.ts`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the agent action union"
```

---

### Task 7: Journal entry

**Files:**

- Create: `packages/protocol/src/agent/session.ts`
- Test: `packages/protocol/src/agent/session.test.ts`

**Interfaces:**

- Consumes: `agentActionSchema` from Task 6.
- Produces: `riskClassSchema`, `policyDecisionSchema`, `actionResultSchema`,
  `journalEntrySchema`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { journalEntrySchema } from './session';

const action = { kind: 'pointer', id: 'a1', gesture: { type: 'move', point: { x: 0, y: 0 } } };

describe('journalEntrySchema', () => {
  it('accepts a denied action recorded as refused', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'consequential',
        decision: 'deny',
        result: 'refused',
      }).success,
    ).toBe(true);
  });

  it('rejects a denied action recorded as executed', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'consequential',
        decision: 'deny',
        result: 'executed',
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown risk class', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'dangerous',
        decision: 'allow',
        result: 'executed',
      }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/session.test.ts`
Expected: FAIL - cannot resolve `./session`.

- [ ] **Step 3: Write the minimal implementation**

```ts
import { z } from 'zod';
import { agentActionSchema } from './actions';

/** Risk classes, computed by the policy engine from the action and its context. */
export const riskClassSchema = z.enum(['observe', 'navigate', 'reversible', 'consequential']);

export const policyDecisionSchema = z.enum(['allow', 'confirm', 'deny']);

export const actionResultSchema = z.enum(['executed', 'refused', 'failed', 'cancelled']);

/**
 * One journal entry: what was proposed, how it was classified, what the policy
 * decided and what happened. The model never supplies the risk or the decision.
 */
export const journalEntrySchema = z
  .object({
    action: agentActionSchema,
    risk: riskClassSchema,
    decision: policyDecisionSchema,
    result: actionResultSchema,
    durationMs: z.number().int().min(0).max(600_000).optional(),
  })
  .superRefine((entry, context) => {
    if (entry.decision === 'deny' && entry.result !== 'refused') {
      context.addIssue({
        code: 'custom',
        path: ['result'],
        message: 'A denied action can only be recorded as refused',
      });
    }
  });
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/session.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the agent journal entry"
```

---

### Task 8: Agent session document

**Files:**

- Modify: `packages/protocol/src/agent/session.ts`
- Modify: `packages/protocol/src/agent/session.test.ts`

**Interfaces:**

- Consumes: `journalEntrySchema`, `agentIdSchema`, `timestampSchema`.
- Produces: `AGENT_SESSION_VERSION`, `agentSessionSchema`, `parseAgentSession`,
  `safeParseAgentSession`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { agentSessionSchema, parseAgentSession } from './session';

const session = {
  schemaVersion: 1,
  kind: 'agent.session',
  id: 's1',
  createdAt: '2026-12-22T10:00:00.000Z',
  platform: 'windows',
  instruction: 'Open Notepad and type hello',
  model: { provider: 'local', name: 'qwen2.5-vl-3b' },
  entries: [
    {
      action: { kind: 'window', id: 'a1', operation: 'launch', app: 'notepad.exe' },
      risk: 'navigate',
      decision: 'allow',
      result: 'executed',
    },
  ],
};

describe('agentSessionSchema', () => {
  it('parses a minimal session and survives a JSON round trip', () => {
    const parsed = parseAgentSession(session);
    expect(agentSessionSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('rejects duplicate action ids', () => {
    const duplicate = {
      ...session,
      entries: [session.entries[0], session.entries[0]],
    };
    expect(agentSessionSchema.safeParse(duplicate).success).toBe(false);
  });

  it('rejects a session that is not an agent session', () => {
    expect(agentSessionSchema.safeParse({ ...session, kind: 'agent.task' }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm exec vitest run packages/protocol/src/agent/session.test.ts`
Expected: FAIL - `agentSessionSchema` is not exported.

- [ ] **Step 3: Write the minimal implementation**

Add to `session.ts` (import `agentIdSchema` and `timestampSchema` from `./primitives`):

```ts
export const AGENT_SESSION_VERSION = 1;

/**
 * The agent session journal. It is deliberately not a Journey project: it
 * records desktop actions and policy decisions, and is versioned on its own
 * (decision D3). Media is never stored here.
 */
export const agentSessionSchema = z
  .object({
    schemaVersion: z.literal(AGENT_SESSION_VERSION),
    kind: z.literal('agent.session'),
    id: agentIdSchema,
    createdAt: timestampSchema,
    platform: z.enum(['windows', 'macos', 'linux']),
    instruction: z.string().min(1).max(2000),
    model: z.object({
      provider: z.string().min(1).max(120),
      name: z.string().min(1).max(120),
    }),
    entries: z.array(journalEntrySchema).max(10_000),
    outcome: z.enum(['completed', 'stopped', 'failed']).optional(),
  })
  .superRefine((session, context) => {
    const seen = new Set<string>();
    session.entries.forEach((entry, index) => {
      if (seen.has(entry.action.id)) {
        context.addIssue({
          code: 'custom',
          path: ['entries', index, 'action', 'id'],
          message: `Duplicate action id "${entry.action.id}"`,
        });
      }
      seen.add(entry.action.id);
    });
  });

export type AgentSession = z.infer<typeof agentSessionSchema>;

export function parseAgentSession(input: unknown): AgentSession {
  return agentSessionSchema.parse(input);
}

export function safeParseAgentSession(input: unknown) {
  return agentSessionSchema.safeParse(input);
}
```

- [ ] **Step 4: Run the test again**

Run: `pnpm exec vitest run packages/protocol/src/agent/session.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/protocol/src/agent
git commit -m "feat(protocol): add the agent session document"
```

---

### Task 9: Exports and compatibility note

**Files:**

- Create: `packages/protocol/src/agent/index.ts`
- Modify: `packages/protocol/src/index.ts`
- Modify: `docs/product/compatibility.md`
- Test: `packages/protocol/src/agent/session.test.ts`

**Interfaces:**

- Produces: the agent schemas from the package entry point.

- [ ] **Step 1: Add the re-exports**

`packages/protocol/src/agent/index.ts`:

```ts
export * from './primitives';
export * from './actions';
export * from './session';
```

Add to `packages/protocol/src/index.ts`, beside the existing exports:

```ts
export * from './agent/index';
```

- [ ] **Step 2: Write the failing test**

Add to `session.test.ts`:

```ts
import { agentActionSchema as fromEntry } from '../index';

it('exports the agent schemas from the package entry point', () => {
  expect(fromEntry).toBe(agentActionSchema);
});
```

(with `agentActionSchema` imported from `./actions` at the top of the test file)

- [ ] **Step 3: Run it**

Run: `pnpm exec vitest run packages/protocol/src/agent/session.test.ts`
Expected: PASS after Step 1's export is in place.

- [ ] **Step 4: Write the compatibility note**

Add to `docs/product/compatibility.md`, under the existing versioning section:

```markdown
## Agent session documents

Desktop agent sessions are recorded as `agent.session` documents, not Journey
projects. They have their own schema version and never enter `demo.journey.json`:
the project schema stays at `schemaVersion` 1 while only browser steps exist.
Desktop actions enter a project only when a session is converted into a
demonstration, with an explicit schema version decision and a migration note.
```

- [ ] **Step 5: Run the whole protocol suite**

Run: `pnpm exec vitest run packages/protocol`
Expected: PASS, including the existing project schema tests.

- [ ] **Step 6: Commit**

```bash
git add packages/protocol/src docs/product/compatibility.md
git commit -m "feat(protocol): export the agent module and document the split"
```

---

## Self-review

- Every action from roadmap A8 is covered: pointer, keys, window, waitFor, the session document
  and the compatibility note (M1-01 to M1-06).
- The project schema is untouched in every task, matching decision D3.
- The journal enforces the policy invariant that a denied action cannot be recorded as executed.
- Types produced by one task are consumed with the same names in later tasks
  (`agentActionSchema` in Task 6 feeds Tasks 7-9).
- No placeholder steps; every code step shows the code and every run step names the command and
  the expected result.
- Next plan after this one: the fake desktop harness plus the policy engine (roadmap M1-07 to
  M1-12 and M1-37), which this plan unblocks.
