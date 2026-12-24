import { HiddenControlError, previewProject } from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Visually hidden controls.
 *
 * An sr-only checkbox is in the accessibility tree and Playwright calls it
 * visible, but its click point cannot be reached, so a plain click times out.
 * The user activates it through its visible label, and Journey does the same -
 * or refuses with a specific reason when there is nothing visible to click.
 * Nothing hidden, disabled or consequential is ever activated.
 */

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

const navigate = (): JourneyStep => ({
  id: 'step-001',
  action: 'navigate',
  url: `${origin}/hidden-controls/`,
});

function projectFor(steps: JourneyStep[]): JourneyProject {
  return {
    schemaVersion: 1,
    name: 'Hidden controls',
    target: { url: `${origin}/hidden-controls/` },
    presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
    steps: [navigate(), ...steps],
  };
}

/** The failure reason of a project that must not run to completion. */
async function failureOf(project: JourneyProject): Promise<unknown> {
  return previewProject(project, { headed: false }).then(
    () => null,
    (reason: unknown) => reason,
  );
}

describe('visually hidden controls', () => {
  it('activates an sr-only checkbox through its visible label', async () => {
    const progress: string[] = [];
    const { events } = await previewProject(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'checkbox', name: 'Mark report ready' },
        },
        { id: 'step-003', action: 'assert', target: { strategy: 'text', text: 'report ready' } },
      ]),
      { headed: false, onProgress: (message) => progress.push(message) },
    );
    const click = events.find((event) => event.type === 'click');
    if (click?.type !== 'click') throw new Error('expected one click event');
    // The pointer went to the label the user sees, not the 1 px clipped input.
    expect(click.box?.width).toBeGreaterThan(1);
    expect(click.box?.height).toBeGreaterThan(1);
    expect(progress.some((message) => message.includes('Activated hidden control'))).toBe(true);
  }, 120_000);

  it('fails with a hidden-control reason when no visible activator exists', async () => {
    const error = await failureOf(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'checkbox', name: 'Orphan control' },
        },
      ]),
    );
    expect(error).toBeInstanceOf(HiddenControlError);
    expect(String(error)).toMatch(/visually hidden/);
    expect(String(error)).toMatch(/no visible label/);
  }, 120_000);

  it('still refuses a genuinely hidden control', async () => {
    const error = await failureOf(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'css', selector: '#invisible' },
        },
      ]),
    );
    expect(error).toBeInstanceOf(HiddenControlError);
    expect(String(error)).toMatch(/hidden from the user/);
  }, 120_000);

  it('still refuses a disabled control', async () => {
    const error = await failureOf(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'role', role: 'checkbox', name: 'Disabled control' },
        },
      ]),
    );
    expect(error).toBeInstanceOf(HiddenControlError);
    expect(String(error)).toMatch(/disabled/);
  }, 120_000);

  it('still refuses a zero-opacity control', async () => {
    const error = await failureOf(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'css', selector: '#transparent' },
        },
      ]),
    );
    expect(error).toBeInstanceOf(HiddenControlError);
    expect(String(error)).toMatch(/hidden from the user/);
  }, 120_000);

  it('keeps consequential-action blocking for a hidden control', async () => {
    // A CSS target hides the name from planning validation: only the Actor's
    // runtime check can refuse it, exactly as for a visible control.
    const error = await failureOf(
      projectFor([
        {
          id: 'step-002',
          action: 'click',
          target: { strategy: 'css', selector: '#delete' },
        },
      ]),
    );
    expect(error).not.toBeInstanceOf(HiddenControlError);
    expect(String(error)).toMatch(/Refusing consequential action/);
  }, 120_000);
});
