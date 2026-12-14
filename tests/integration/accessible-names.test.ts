import { discover, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { stepSchema } from '@journey/protocol';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Accessible-name and target-resolution qualification (J015-C).
 *
 * Journey uses the browser's own accessibility snapshot for element identity:
 * these tests prove that what discovery reports is what the Actor can resolve.
 */

const discoveryOptions = { maxPages: 10, maxDepth: 2, timeoutMs: 45_000, headless: true };
const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

describe('accessible target resolution', () => {
  it('names form controls through every association mechanism', async () => {
    const result = await discover(`${origin}/forms/`, discoveryOptions);
    const elements = result.pages[0]?.elements ?? [];
    const named = (name: string) => elements.find((element) => element.name === name);

    // label[for]
    expect(named('Name')).toMatchObject({ role: 'textbox', targetable: true });
    expect(named('Email')).toMatchObject({ role: 'textbox', targetable: true });
    // aria-labelledby
    expect(named('Bio')).toMatchObject({ role: 'textbox', targetable: true });
    // aria-label
    expect(named('Phone')).toMatchObject({ role: 'textbox', targetable: true });
    // select associated with its label
    expect(named('Topic')).toMatchObject({ role: 'combobox', targetable: true });
    // wrapping label around a checkbox
    expect(named('I agree to the terms')).toMatchObject({ role: 'checkbox', targetable: true });

    // The submit button is named but must be recognized as consequential.
    expect(named('Send message')?.sensitive).toBe(true);
  }, 120_000);

  it('resolves tabs, radios and selects to executable role/name targets', async () => {
    const dashboard = await discover(`${origin}/dashboard/`, discoveryOptions);
    const tab = dashboard.pages[0]?.elements.find((element) => element.name === 'Retention');
    expect(tab).toMatchObject({ role: 'tab', targetable: true });

    const configurator = await discover(`${origin}/configurator/`, discoveryOptions);
    const elements = configurator.pages[0]?.elements ?? [];
    expect(elements.find((element) => element.name === 'Size')).toMatchObject({
      role: 'combobox',
      targetable: true,
    });
    expect(elements.find((element) => element.name === 'Oak')).toMatchObject({
      role: 'radio',
      targetable: true,
    });
  }, 120_000);

  it('marks duplicate, disabled, hidden and overlong names as not targetable', async () => {
    const result = await discover(`${origin}/accessible/`, discoveryOptions);
    const elements = result.pages[0]?.elements ?? [];

    const duplicates = elements.filter((element) => element.name === 'Duplicate');
    expect(duplicates.length).toBeGreaterThan(1);
    expect(duplicates.every((element) => !element.targetable)).toBe(true);

    expect(elements.find((element) => element.name === 'Disabled action')?.targetable).toBe(false);
    // A hidden control is still mapped, but never as a target.
    expect(elements.find((element) => element.name === 'Hidden action')?.targetable).toBe(false);

    const long = elements.find((element) => element.nameTruncated);
    expect(long).toBeDefined();
    expect(long?.targetable).toBe(false);

    // An invalid authored role is never propagated as a locator role: the
    // browser resolves the element to its real semantics (here: button).
    expect(elements.some((element) => element.role === 'buttn')).toBe(false);
    const invalid = elements.find((element) => element.text.includes('Invalid role element'));
    expect(invalid?.role).not.toBe('buttn');

    expect(elements.find((element) => element.name === 'Save draft')).toMatchObject({
      role: 'button',
      targetable: true,
    });
    // Playwright matches names by substring: "Save" would also match
    // "Save draft", so only the longer, unambiguous name may be targeted.
    expect(elements.find((element) => element.name === 'Save')?.targetable).toBe(false);
    expect(elements.find((element) => element.name === 'Full name')).toMatchObject({
      role: 'textbox',
      targetable: true,
    });
  }, 120_000);

  it('rejects an unknown ARIA role at the protocol boundary', () => {
    const result = stepSchema.safeParse({
      id: 'step-001',
      action: 'click',
      target: { strategy: 'role', role: 'buttn', name: 'Start' },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(' ')).toMatch(
        /Unknown ARIA role "buttn"/,
      );
    }
  });

  it('skips a scroll that would not move and performs one that does', async () => {
    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'Scroll effectiveness',
      target: { url: `${origin}/landing/` },
      presentation,
      steps: [
        { id: 'nav', action: 'navigate', url: `${origin}/landing/` },
        // The hero title is already visible: this must not animate or record.
        {
          id: 'noop',
          action: 'scroll',
          target: { strategy: 'heading', name: 'Understand your product analytics' },
        },
        // The FAQ is far below the fold: this must move.
        {
          id: 'moves',
          action: 'scroll',
          target: { strategy: 'heading', name: 'Frequently asked questions' },
        },
      ],
    };
    const { events } = await previewProject(project, { headed: false });
    const scrolls = events.filter((event) => event.type === 'scroll');
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0]?.fromY).not.toBe(scrolls[0]?.toY);
  }, 120_000);

  it('scrolls a nested container and suppresses a repeat scroll', async () => {
    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'Nested scroll',
      target: { url: `${origin}/accessible/` },
      presentation,
      steps: [
        { id: 'nav', action: 'navigate', url: `${origin}/accessible/` },
        {
          id: 'deep',
          action: 'scroll',
          target: { strategy: 'role', role: 'button', name: 'Deep action' },
        },
        // The first scroll brought the target into view: repeating it must
        // not animate or record a zero-distance scroll.
        {
          id: 'deep-again',
          action: 'scroll',
          target: { strategy: 'role', role: 'button', name: 'Deep action' },
        },
        {
          id: 'click-deep',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Deep action' },
        },
      ],
    };
    const { events } = await previewProject(project, { headed: false });
    const scrolls = events.filter((event) => event.type === 'scroll');
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0]?.fromY).not.toBe(scrolls[0]?.toY);
    // The container really moved before the click, and the click landed.
    expect(scrolls[0]?.toY).toBeGreaterThan(scrolls[0]?.fromY ?? 0);
    expect(events.some((event) => event.type === 'click')).toBe(true);
  }, 120_000);
});
