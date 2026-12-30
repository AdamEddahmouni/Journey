import { effectiveHoldMs, projectSchema } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '../explorer/index.js';
import {
  plan,
  planDeterministic,
  planNarrativeDeterministic,
  interpretGoal,
  scoreCandidate,
  syntheticValueFor,
} from './index.js';

function element(
  overrides: Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>,
): DiscoveredElement {
  return {
    text: overrides.name,
    sensitive: false,
    href: null,
    tag: 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: 'main',
    top: 100,
    state: {},
    ...overrides,
  };
}

function page(overrides: Partial<DiscoveredPage> & Pick<DiscoveredPage, 'url'>): DiscoveredPage {
  return {
    parentUrl: null,
    depth: 0,
    title: '',
    headings: [],
    headingDetails: [],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...overrides,
  };
}

const discovery: DiscoveryResult = {
  startUrl: 'http://localhost:3000/',
  pages: [
    page({
      url: 'http://localhost:3000/',
      title: 'Home',
      headings: ['Welcome', 'Features', 'How it works'],
      headingDetails: [
        { text: 'Welcome', level: 1, top: 80 },
        { text: 'Features', level: 2, top: 1_000 },
        { text: 'How it works', level: 2, top: 1_700 },
      ],
      elements: [
        element({
          role: 'link',
          name: 'Pricing',
          href: 'http://localhost:3000/pricing',
          section: 'nav: Main',
          top: 40,
        }),
        element({ role: 'button', name: 'Start free', section: 'main', top: 300 }),
        element({ role: 'button', name: 'Delete account', sensitive: true }),
      ],
      links: ['http://localhost:3000/pricing'],
    }),
    page({
      url: 'http://localhost:3000/pricing',
      title: 'Pricing',
      headings: ['Plans', 'Starter'],
      headingDetails: [
        { text: 'Plans', level: 1, top: 80 },
        { text: 'Starter', level: 2, top: 1_200 },
      ],
    }),
  ],
};

const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark' as const,
  motion: 'smooth' as const,
};

describe('deterministic planner', () => {
  it('starts with navigation and produces a valid bounded project', () => {
    const steps = planDeterministic(discovery);
    expect(steps[0]).toMatchObject({ action: 'navigate', url: discovery.startUrl });
    expect(steps.length).toBeLessThanOrEqual(16);
    expect(() =>
      projectSchema.parse({
        schemaVersion: 1,
        name: 'Planner test',
        target: { url: discovery.startUrl },
        presentation,
        steps,
      }),
    ).not.toThrow();
  });

  it('never targets sensitive controls', () => {
    const steps = planDeterministic(discovery);
    expect(JSON.stringify(steps)).not.toContain('Delete account');
  });

  it('narrows the tour to sections that match the demonstration goal', () => {
    const app = page({
      url: 'http://localhost:3000/',
      title: 'App',
      headings: ['Intro', 'Features', 'Security', 'Pricing', 'Team', 'Contact'],
      headingDetails: [
        { text: 'Intro', level: 1, top: 80 },
        { text: 'Features', level: 2, top: 1_000 },
        { text: 'Security', level: 2, top: 1_700 },
        { text: 'Pricing', level: 2, top: 2_400 },
        { text: 'Team', level: 2, top: 3_100 },
        { text: 'Contact', level: 2, top: 3_800 },
      ],
    });
    const result: DiscoveryResult = { startUrl: app.url, pages: [app] };
    const scrollNames = (goal?: string) =>
      planDeterministic(result, 16, goal).flatMap((step) =>
        step.action === 'scroll' && step.target.strategy === 'heading' ? [step.target.name] : [],
      );
    // Without a goal the first sections are toured in document order.
    expect(scrollNames()).toContain('Features');
    // With a goal, only the matching section is toured.
    const focused = scrollNames('show the security model');
    expect(focused).toContain('Security');
    expect(focused).not.toContain('Features');
  });

  it('follows the link to a discovered page', () => {
    const steps = planDeterministic(discovery);
    expect(
      steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Pricing',
      ),
    ).toBe(true);
  });

  it('does not wander to unrelated pages when the objective matches nothing', () => {
    // "Pricing" is a real page, but it has nothing to do with the objective:
    // an unmatched objective is a search, and the search ends where the
    // content is, instead of touring every page.
    const steps = planDeterministic(discovery, 24, 'show billing and invoices');
    expect(steps[0]).toMatchObject({ action: 'navigate', url: discovery.startUrl });
    expect(steps.length).toBeGreaterThan(1);
    expect(
      steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Pricing',
      ),
    ).toBe(false);
  });

  it('respects the step budget', () => {
    expect(planDeterministic(discovery, 3)).toHaveLength(3);
  });

  it('never demonstrates an excluded target', () => {
    const all = planDeterministic(discovery, 16);
    expect(JSON.stringify(all)).toContain('Pricing');
    const excluded = JSON.stringify({ strategy: 'role', role: 'link', name: 'Pricing' });
    const filtered = planNarrativeDeterministic(discovery, 16, undefined, {
      exclude: [excluded],
    });
    expect(JSON.stringify(filtered.steps)).not.toContain('Pricing');
    expect(filtered.diagnostics.pagesVisited).toEqual([discovery.startUrl]);
  });

  it('demonstrates form controls with synthetic values instead of scrolling past them', () => {
    const app = page({
      url: 'http://localhost:3000/forms',
      headings: ['Contact'],
      headingDetails: [{ text: 'Contact', level: 1, top: 60 }],
      elements: [
        element({ role: 'textbox', name: 'Name', tag: 'input', top: 120 }),
        element({ role: 'textbox', name: 'Email', tag: 'input', inputType: 'email', top: 160 }),
        element({
          role: 'combobox',
          name: 'Topic',
          tag: 'select',
          top: 200,
          state: { value: 'Sales' },
          options: ['Sales', 'Support'],
        }),
        element({
          role: 'checkbox',
          name: 'I agree to the terms',
          tag: 'input',
          inputType: 'checkbox',
          top: 240,
          state: { checked: false },
        }),
        element({
          role: 'button',
          name: 'Send message',
          sensitive: true,
          top: 280,
        }),
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    const actions = steps.map((step) => step.action);
    expect(actions).toEqual(['navigate', 'type', 'type', 'select', 'click']);
    expect(JSON.stringify(steps)).not.toContain('Send message');
    expect(JSON.stringify(steps)).toContain('demo@example.com');
  });

  it('switches to the unselected tab and does not repeat the selected one', () => {
    const app = page({
      url: 'http://localhost:3000/spa',
      headings: ['Overview'],
      headingDetails: [{ text: 'Overview', level: 1, top: 40 }],
      elements: [
        element({ role: 'tab', name: 'Overview', top: 80, state: { selected: true } }),
        element({ role: 'tab', name: 'Settings', top: 120, state: { selected: false } }),
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatchObject({
      action: 'click',
      target: { strategy: 'role', role: 'tab', name: 'Settings' },
    });
  });

  it('shows pre-state targets before a control that commits state, then leaves by navigation', () => {
    const home = page({
      url: 'http://localhost:3000/catalogue',
      headingDetails: [
        { text: 'Products', level: 2, top: 1_200 },
        { text: 'Shipping', level: 2, top: 2_000 },
      ],
      elements: [
        element({
          role: 'combobox',
          name: 'Sort by',
          tag: 'select',
          top: 120,
          state: { value: 'featured' },
          options: ['featured', 'price'],
        }),
        element({
          role: 'checkbox',
          name: 'In stock only',
          tag: 'input',
          inputType: 'checkbox',
          top: 160,
          state: { checked: false },
        }),
        element({ role: 'link', name: 'Pricing', href: 'http://localhost:3000/pricing', top: 40 }),
      ],
      links: ['http://localhost:3000/pricing'],
    });
    const pricing = page({ url: 'http://localhost:3000/pricing', title: 'Pricing' });
    const steps = planDeterministic({ startUrl: home.url, pages: [home, pricing] });

    // The snapshot's sections are shown first; the select and checkbox that
    // can remove them close the page's scene.
    expect(steps.map((step) => step.action)).toEqual([
      'navigate',
      'scroll',
      'scroll',
      'select',
      'click',
      'navigate',
    ]);
    // The link to the next page may be gone too, so the tour continues with
    // an explicit navigation instead of a stale click.
    expect(steps[steps.length - 1]).toMatchObject({ action: 'navigate', url: pricing.url });
  });

  it('does not close the scene for plain text entry', () => {
    const app = page({
      url: 'http://localhost:3000/contact',
      headingDetails: [{ text: 'Details', level: 2, top: 1_400 }],
      elements: [element({ role: 'textbox', name: 'Name', tag: 'input', top: 120 })],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    expect(steps.map((step) => step.action)).toEqual(['navigate', 'type', 'scroll']);
  });

  it('matches a link to a page that redirected to a trailing slash', () => {
    const home = page({
      url: 'http://localhost:3000/shop',
      elements: [
        element({ role: 'link', name: 'Pricing', href: 'http://localhost:3000/pricing', top: 40 }),
      ],
    });
    const pricing = page({ url: 'http://localhost:3000/pricing/', title: 'Pricing' });
    const steps = planDeterministic({ startUrl: home.url, pages: [home, pricing] });
    expect(
      steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Pricing',
      ),
    ).toBe(true);
  });

  it('skips headings whose text target would be ambiguous or overridden', () => {
    const app = page({
      url: 'http://localhost:3000/content',
      headingDetails: [
        { text: 'Intro', level: 1, top: 50 },
        { text: 'Features', level: 2, top: 1_000 },
        { text: 'Features and pricing', level: 2, top: 1_700 },
        { text: 'Visible heading text', level: 2, top: 2_400, override: true },
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    const scrolled = steps.flatMap((step) =>
      step.action === 'scroll' && step.target.strategy === 'heading' ? [step.target.name] : [],
    );

    expect(scrolled).toContain('Features and pricing');
    // Substring ambiguity: "Features" is also matched by "Features and pricing".
    expect(scrolled).not.toContain('Features');
    // The accessible name comes from aria-label, not the visible text.
    expect(scrolled).not.toContain('Visible heading text');
  });

  it('does not scroll to headings that are already visible', () => {
    const app = page({
      url: 'http://localhost:3000/short',
      headings: ['Short page'],
      headingDetails: [{ text: 'Short page', level: 1, top: 40 }],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    expect(steps.map((step) => step.action)).toEqual(['navigate']);
  });

  it('paces a page whose content arrives late', () => {
    const app = page({
      url: 'http://localhost:3000/late',
      dynamic: true,
      settleMs: 2_200,
      headingDetails: [{ text: 'Late content', level: 2, top: 60 }],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    expect(steps[1]).toMatchObject({ action: 'wait', durationMs: 2_400 });
  });

  it('waits a minimum interval when a dynamic page settles quickly', () => {
    const app = page({
      url: 'http://localhost:3000/late-short',
      dynamic: true,
      settleMs: 320,
      headingDetails: [{ text: 'Late content', level: 2, top: 1_000 }],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] });
    expect(steps[1]).toMatchObject({ action: 'wait', durationMs: 900 });
  });
});

describe('plan cancellation', () => {
  it('rejects an aborted plan instead of planning', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Planning cancelled by client'));
    await expect(
      plan({
        url: 'http://127.0.0.1:3000/',
        mode: 'manual',
        manualSteps: [],
        signal: controller.signal,
      }),
    ).rejects.toThrow('Planning cancelled by client');
  });
});

describe('plan truncation notes', () => {
  it('names the discovery limit and retry in plan notes', async () => {
    const truncated: DiscoveryResult = {
      ...discovery,
      diagnostics: {
        elapsedMs: 1_500,
        pagesVisited: 1,
        pagesSkipped: 0,
        linksDiscovered: 4,
        linksQueued: 3,
        linksFiltered: 0,
        stopReason: 'page-limit',
        limits: { maxPages: 1, maxDepth: 2, timeoutMs: 60_000 },
        inaccessible: { viewsWithoutControl: 0, hiddenElementsWithoutPrerequisite: 0 },
        unsupportedInteractions: [],
      },
    };
    const result = await plan({
      url: discovery.startUrl,
      mode: 'automatic',
      discovery: truncated,
    });
    expect(result.notes).toContain(
      'Discovery stopped at the page limit (1 page); retry with --max-pages 2 to scan more.',
    );
  });

  it('reports separate planning timings in automatic and manual modes', async () => {
    const automatic = await plan({
      url: discovery.startUrl,
      mode: 'automatic',
      discovery,
    });
    expect(automatic.timings.discoveryMs).toBe(0);
    expect(automatic.timings.planningMs).toBeGreaterThanOrEqual(0);
    expect(automatic.timings.planTotalMs).toBeGreaterThanOrEqual(automatic.timings.planningMs);

    const manual = await plan({
      url: discovery.startUrl,
      mode: 'manual',
      manualSteps: [{ id: 'step-001', action: 'wait', durationMs: 100 }],
    });
    expect(manual.timings.discoveryMs).toBe(0);
    expect(manual.timings.planTotalMs).toBeGreaterThanOrEqual(manual.timings.planningMs);
  });

  it('adds no truncation note when discovery stopped on its own', async () => {
    const complete: DiscoveryResult = {
      ...discovery,
      diagnostics: {
        elapsedMs: 1_500,
        pagesVisited: 2,
        pagesSkipped: 0,
        linksDiscovered: 1,
        linksQueued: 1,
        linksFiltered: 0,
        stopReason: 'queue-empty',
        limits: { maxPages: 10, maxDepth: 2, timeoutMs: 60_000 },
        inaccessible: { viewsWithoutControl: 0, hiddenElementsWithoutPrerequisite: 0 },
        unsupportedInteractions: [],
      },
    };
    const result = await plan({
      url: discovery.startUrl,
      mode: 'automatic',
      discovery: complete,
    });
    expect(result.notes.some((note) => note.startsWith('Discovery stopped'))).toBe(false);
  });
});

describe('demonstration value scoring', () => {
  it('prefers a control that changes state over a plain link', () => {
    const checkbox = element({ role: 'checkbox', name: 'Accept terms', state: { checked: false } });
    const link = element({ role: 'link', name: 'Docs' });
    expect(scoreCandidate(checkbox).score).toBeGreaterThan(scoreCandidate(link).score);
  });

  it('raises a control that the objective names', () => {
    const intent = interpretGoal('Pricing', discovery);
    const pricing = discovery.pages[0]!.elements.find((entry) => entry.name === 'Pricing')!;
    const other = discovery.pages[0]!.elements.find((entry) => entry.name === 'Start free')!;
    expect(scoreCandidate(pricing, { goalControls: intent.controls }).score).toBeGreaterThan(
      scoreCandidate(other, { goalControls: intent.controls }).score,
    );
  });

  it('charges a prerequisite and a missing label', () => {
    const plain = element({ role: 'button', name: 'Details' });
    const gated = element({
      role: 'button',
      name: 'Details',
      requires: { role: 'tab', name: 'Advanced' },
    });
    const silent = element({ role: 'button', name: 'Go', text: '' });
    expect(scoreCandidate(gated).score).toBeLessThan(scoreCandidate(plain).score);
    expect(scoreCandidate(silent).score).toBeLessThan(scoreCandidate(plain).score);
  });

  it('follows a coherent chain of up to three pages', () => {
    const home = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'link', name: 'Features', href: 'http://localhost:3000/features' }),
      ],
    });
    const features = page({
      url: 'http://localhost:3000/features',
      elements: [element({ role: 'link', name: 'Pricing', href: 'http://localhost:3000/pricing' })],
    });
    const pricing = page({
      url: 'http://localhost:3000/pricing',
      headings: ['Plans'],
      headingDetails: [{ text: 'Plans', level: 1, top: 60 }],
      elements: [element({ role: 'link', name: 'Docs', href: 'http://localhost:3000/docs' })],
    });
    const docs = page({ url: 'http://localhost:3000/docs', elements: [] });
    const steps = planDeterministic(
      { startUrl: home.url, pages: [home, features, pricing, docs] },
      30,
    );
    // The opening is the only navigate step; page changes are click-driven so
    // the cursor and camera can follow them.
    const navigations = steps.filter((step) => step.action === 'navigate').map((step) => step.url);
    expect(navigations).toEqual([home.url]);
    const clicked = steps.flatMap((step) =>
      step.action === 'click' && step.target.strategy === 'role' ? [step.target.name] : [],
    );
    // Opening, progression, and a third page - then the narrative stops.
    expect(clicked).toContain('Features');
    expect(clicked).toContain('Pricing');
    expect(clicked).not.toContain('Docs');

    const narrative = planNarrativeDeterministic(
      { startUrl: home.url, pages: [home, features, pricing, docs] },
      30,
    );
    expect(narrative.scenes.map((scene) => new URL(scene.pageUrl).pathname)).toEqual([
      '/',
      '/features',
      '/pricing',
    ]);
    expect(narrative.scenes[0]?.role).toBe('opening');
    expect(narrative.scenes[2]?.role).toBe('conclusion');
    // The last page had nothing tour-able, so the narrative confirms it arrived.
    const conclusion = narrative.scenes[2];
    const asserted = narrative.steps.filter((step) => conclusion?.stepIds.includes(step.id));
    expect(asserted.some((step) => step.action === 'assert')).toBe(true);
    // The reason for following a page is recorded, not guessed later.
    expect(narrative.scenes[1]?.reason).toContain('/features');
    expect(narrative.scenes[2]?.reason).toContain('/pricing');
  });

  it('scales how much of a page it tours with the target duration', () => {
    const many = page({
      url: 'http://localhost:3000/',
      elements: Array.from({ length: 8 }, (_, index) =>
        element({ role: 'textbox', name: `Note ${index + 1}`, top: 100 + index * 100 }),
      ),
    });
    const app: DiscoveryResult = { startUrl: many.url, pages: [many] };
    const short = planNarrativeDeterministic(app, 40, undefined, { targetDurationMs: 3_000 });
    const long = planNarrativeDeterministic(app, 40, undefined, { targetDurationMs: 24_000 });
    expect(long.steps.length).toBeGreaterThan(short.steps.length);
    expect(short.diagnostics.duration.targetMs).toBe(3_000);
    expect(long.diagnostics.duration.estimatedMs).toBeGreaterThan(
      short.diagnostics.duration.estimatedMs,
    );
  });

  it('never shortens a long-label reading hold to meet a target duration', () => {
    const longLabel = Array.from({ length: 30 }, (_, index) => `field${index + 1}`).join(' ');
    const many = page({
      url: 'http://localhost:3000/',
      elements: [element({ role: 'textbox', name: longLabel, top: 100 })],
    });
    const app: DiscoveryResult = { startUrl: many.url, pages: [many] };
    const narrative = planNarrativeDeterministic(app, 30, undefined, { targetDurationMs: 60_000 });
    const field = narrative.steps.find(
      (step) =>
        'target' in step && step.target.strategy === 'role' && step.target.name === longLabel,
    );
    expect(field).toBeDefined();
    if (!field) return;
    expect(effectiveHoldMs(field)).toBe(5_000);
    expect(field.motion?.durationMs ?? 5_000).toBeLessThanOrEqual(5_000);
    expect(field.motion?.durationMs ?? 5_000).toBeGreaterThanOrEqual(5_000);
  });

  it('keeps the highest-value fields when the field budget binds', () => {
    const many = page({
      url: 'http://localhost:3000/',
      elements: [
        ...Array.from({ length: 6 }, (_, index) =>
          element({ role: 'textbox', name: `Note ${index + 1}`, top: 100 + index * 100 }),
        ),
        element({
          role: 'checkbox',
          name: 'Accept terms',
          top: 800,
          state: { checked: false },
        }),
      ],
    });
    const steps = planDeterministic({ startUrl: many.url, pages: [many] }, 30);
    const clicks = steps.filter((step) => step.action === 'click');
    expect(
      clicks.some((step) => step.target.strategy === 'role' && step.target.name === 'Accept terms'),
    ).toBe(true);
    // Six field slots: the checkbox plus five of the six textboxes.
    expect(steps.filter((step) => step.action === 'type')).toHaveLength(5);
  });
});

describe('goal interpretation', () => {
  const app = page({
    url: 'http://localhost:3000/app',
    title: 'Acme Analytics',
    headings: ['Reports', 'Billing'],
    headingDetails: [
      { text: 'Reports', level: 2, top: 100 },
      { text: 'Billing', level: 2, top: 900 },
    ],
    elements: [
      element({ role: 'button', name: 'Create report', top: 120 }),
      element({ role: 'textbox', name: 'Filter by owner', tag: 'input', top: 180 }),
      element({ role: 'button', name: 'Export report', top: 220 }),
    ],
  });
  const result: DiscoveryResult = { startUrl: app.url, pages: [app] };

  it('classifies supported goals deterministically and never claims understanding', () => {
    expect(interpretGoal(undefined, result).category).toBe('overview');
    expect(interpretGoal('show me the product', result).category).toBe('overview');
    expect(interpretGoal('billing', result).category).toBe('section');
    expect(interpretGoal('export report', result).category).toBe('feature');
    expect(interpretGoal('create report and export report', result).category).toBe('workflow');
    expect(interpretGoal('quantum teleportation', result).category).toBe('unsupported');
  });

  it('keeps only the best-matching controls for a feature goal', () => {
    const intent = interpretGoal('export report', result);
    expect(intent.controls).toEqual(['button\u0000Export report']);
  });

  it('normalizes common plural and suffix forms when matching a goal', () => {
    const app = page({
      url: 'http://localhost:3000/app',
      title: 'Analytics workspace',
      headings: ['Filter events', 'Recording guides'],
      headingDetails: [
        { text: 'Filter events', level: 2, top: 100 },
        { text: 'Recording guides', level: 2, top: 900 },
      ],
      elements: [
        element({ role: 'textbox', name: 'Filter metrics', tag: 'input', top: 180 }),
        element({ role: 'button', name: 'Export report', top: 220 }),
      ],
    });
    const intent = interpretGoal('filtering metrics and exporting reports', {
      startUrl: app.url,
      pages: [app],
    });
    expect(intent.controls).toEqual(
      expect.arrayContaining(['textbox\u0000Filter metrics', 'button\u0000Export report']),
    );
    expect(intent.category).toBe('workflow');
  });

  it('prefers page content over repeated navigation chrome', () => {
    const app = page({
      url: 'http://localhost:3000/app',
      title: 'App',
      elements: [
        element({ role: 'link', name: 'Filtering guide', section: 'nav: Primary', top: 12 }),
        element({ role: 'textbox', name: 'Filter rows', tag: 'input', top: 200 }),
      ],
    });
    const intent = interpretGoal('filter rows', { startUrl: app.url, pages: [app] });
    expect(intent.controls).toEqual(['textbox\u0000Filter rows']);
  });

  it('keeps overview pages when the goal names only the shared application name and generic words', () => {
    const home = page({
      url: 'http://localhost:3000/',
      title: 'Atlas - workspace for small teams',
      headings: ['Atlas keeps teams together'],
      headingDetails: [{ text: 'Atlas keeps teams together', level: 1, top: 80 }],
    });
    const docs = page({
      url: 'http://localhost:3000/docs',
      title: 'Atlas - documentation',
      headings: ['Atlas documentation'],
      headingDetails: [{ text: 'Atlas documentation', level: 1, top: 80 }],
    });
    const intent = interpretGoal('Understand what Atlas offers and where to start.', {
      startUrl: home.url,
      pages: [home, docs],
    });
    expect(intent.pages).toEqual(expect.arrayContaining([home.url, docs.url]));
  });

  it('keeps a page-local match when another page has a stronger link match', () => {
    const home = page({
      url: 'http://localhost:3000/',
      title: 'Home',
      elements: [
        element({
          role: 'link',
          name: 'Adjust settings',
          href: 'http://localhost:3000/settings',
          section: 'section: Next steps',
          top: 500,
        }),
      ],
    });
    const settings = page({
      url: 'http://localhost:3000/settings',
      title: 'Settings',
      elements: [element({ role: 'textbox', name: 'Workspace name', tag: 'input', top: 180 })],
    });
    const intent = interpretGoal('Adjust the workspace settings', {
      startUrl: home.url,
      pages: [home, settings],
    });
    expect(intent.controls).toEqual(
      expect.arrayContaining(['link\u0000Adjust settings', 'textbox\u0000Workspace name']),
    );
  });

  it('opens the page that matches the goal instead of the entry point', () => {
    const home = page({ url: 'http://localhost:3000/', title: 'Home' });
    const pricing = page({
      url: 'http://localhost:3000/pricing',
      title: 'Pricing',
      headings: ['Plans'],
      headingDetails: [{ text: 'Plans', level: 2, top: 120 }],
      elements: [element({ role: 'button', name: 'Compare plans', top: 200 })],
    });
    const steps = planDeterministic(
      { startUrl: home.url, pages: [home, pricing] },
      16,
      'compare plans',
    );
    expect(steps[0]).toMatchObject({ action: 'navigate', url: pricing.url });
  });

  it('enters a multi-page workflow at its earliest matching page and follows matched transition links', () => {
    const start = page({
      url: 'http://localhost:3000/start',
      title: 'Provisioning workflow step 1: Choose region',
      headings: ['Provisioning workflow step 1: Choose region'],
      headingDetails: [{ text: 'Provisioning workflow step 1: Choose region', level: 1, top: 80 }],
      elements: [
        element({
          role: 'combobox',
          name: 'Deployment region',
          tag: 'select',
          options: ['eu', 'us'],
          top: 150,
        }),
        element({
          role: 'link',
          name: 'Continue to access review',
          tag: 'a',
          href: 'http://localhost:3000/review',
          top: 220,
        }),
      ],
      links: ['http://localhost:3000/review'],
    });
    const review = page({
      url: 'http://localhost:3000/review',
      parentUrl: start.url,
      depth: 1,
      title: 'Provisioning workflow step 2: Access review',
      headings: ['Provisioning workflow step 2: Access review'],
      headingDetails: [{ text: 'Provisioning workflow step 2: Access review', level: 1, top: 80 }],
      elements: [
        element({
          role: 'combobox',
          name: 'Reviewer group',
          tag: 'select',
          options: ['platform', 'security'],
          top: 150,
        }),
        element({
          role: 'link',
          name: 'Continue to final checklist',
          tag: 'a',
          href: 'http://localhost:3000/finish',
          top: 230,
        }),
      ],
      links: ['http://localhost:3000/finish'],
    });
    const finish = page({
      url: 'http://localhost:3000/finish',
      parentUrl: review.url,
      depth: 2,
      title: 'Provisioning workflow step 3: Final checklist',
      headings: ['Provisioning workflow step 3: Final checklist'],
      headingDetails: [
        { text: 'Provisioning workflow step 3: Final checklist', level: 1, top: 80 },
      ],
      elements: [element({ role: 'button', name: 'Activate workspace', top: 180 })],
    });
    const workflow: DiscoveryResult = { startUrl: start.url, pages: [start, review, finish] };
    const goal =
      'Run the provisioning workflow from region through access review to the final checklist.';
    const intent = interpretGoal(goal, workflow);
    expect(intent.category).toBe('workflow');
    expect(intent.pages[0]).toBe(start.url);

    const narrative = planNarrativeDeterministic(workflow, 16, goal);
    const clicks = narrative.steps
      .filter((step) => step.action === 'click')
      .map((step) => ('target' in step && step.target.strategy === 'role' ? step.target.name : ''));
    expect(clicks).toEqual(
      expect.arrayContaining(['Continue to access review', 'Continue to final checklist']),
    );
    expect(JSON.stringify(narrative.steps)).not.toContain('Activate workspace');
  });
});

describe('synthetic demonstration values', () => {
  it('matches common field semantics and never fills sensitive fields', () => {
    expect(syntheticValueFor(element({ role: 'textbox', name: 'Email' }))).toBe('demo@example.com');
    expect(syntheticValueFor(element({ role: 'textbox', name: 'Phone' }))).toBe('555-0100');
    expect(syntheticValueFor(element({ role: 'checkbox', name: 'Card number' }))).toBeNull();
  });
});

describe('narrative intelligence', () => {
  it('decomposes a multi-part objective into ordered sub-objectives', () => {
    const app = page({
      url: 'http://localhost:3000/app',
      elements: [
        element({ role: 'button', name: 'Create report', top: 120 }),
        element({ role: 'button', name: 'Export report', top: 220 }),
      ],
    });
    const intent = interpretGoal('create report and export report', {
      startUrl: app.url,
      pages: [app],
    });
    expect(intent.objectives).toEqual(['create report', 'export report']);
    expect(intent.category).toBe('workflow');
    expect(intent.controls).toEqual(
      expect.arrayContaining(['button\u0000Create report', 'button\u0000Export report']),
    );
  });

  it('does not repeat a control already demonstrated on an earlier page', () => {
    const home = page({
      url: 'http://localhost:3000/',
      headings: ['Home'],
      headingDetails: [{ text: 'Home', level: 1, top: 50 }],
      elements: [
        element({ role: 'textbox', name: 'Email', tag: 'input', top: 120 }),
        element({
          role: 'link',
          name: 'Details',
          href: 'http://localhost:3000/more',
          top: 200,
        }),
      ],
      links: ['http://localhost:3000/more'],
    });
    const more = page({
      url: 'http://localhost:3000/more',
      parentUrl: home.url,
      depth: 1,
      headings: ['More'],
      headingDetails: [{ text: 'More', level: 1, top: 50 }],
      elements: [
        element({ role: 'textbox', name: 'Email', tag: 'input', top: 120 }),
        element({ role: 'textbox', name: 'Name', tag: 'input', top: 180 }),
      ],
    });
    const steps = planDeterministic({ startUrl: home.url, pages: [home, more] }, 16);
    const typed = steps
      .filter((step) => step.action === 'type')
      .map((step) => (step.target.strategy === 'role' ? step.target.name : ''));
    expect(typed.filter((name) => name === 'Email')).toHaveLength(1);
    expect(typed).toContain('Name');
  });

  it('opens a disclosure view before touring what it reveals', () => {
    const viewId = 'http://localhost:3000/#view-0';
    const app = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'button', name: 'Advanced', state: { expanded: false }, top: 100 }),
        element({
          role: 'textbox',
          name: 'Nickname',
          tag: 'input',
          hidden: true,
          requires: { role: 'button', name: 'Advanced' },
          view: viewId,
          top: 200,
        }),
      ],
      views: [
        {
          id: viewId,
          name: 'Advanced',
          kind: 'disclosure',
          control: { role: 'button', name: 'Advanced' },
          active: false,
          elements: ['textbox\u0000Nickname'],
        },
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] }, 16);
    const open = steps.findIndex(
      (step) => step.action === 'click' && step.target.name === 'Advanced',
    );
    const field = steps.findIndex(
      (step) => step.action === 'type' && step.target.name === 'Nickname',
    );
    expect(open).toBeGreaterThanOrEqual(0);
    expect(field).toBeGreaterThan(open);
  });

  it('unlocks a nested prerequisite chain in order before demonstrating the target', () => {
    const outerId = 'http://localhost:3000/#view-0';
    const innerId = 'http://localhost:3000/#view-1';
    const app = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'button', name: 'Outer', state: { expanded: false }, top: 100 }),
        element({
          role: 'button',
          name: 'Inner',
          state: { expanded: false },
          hidden: true,
          requires: { role: 'button', name: 'Outer' },
          view: outerId,
          top: 150,
        }),
        element({
          role: 'textbox',
          name: 'Deep value',
          tag: 'input',
          hidden: true,
          requires: { role: 'button', name: 'Inner' },
          requiresChain: [
            { role: 'button', name: 'Outer' },
            { role: 'button', name: 'Inner' },
          ],
          view: innerId,
          top: 300,
        }),
      ],
      views: [
        {
          id: outerId,
          name: 'Outer',
          kind: 'disclosure',
          control: { role: 'button', name: 'Outer' },
          active: false,
          elements: ['button\u0000Inner'],
        },
        {
          id: innerId,
          name: 'Inner',
          kind: 'disclosure',
          control: { role: 'button', name: 'Inner' },
          controlRequires: [{ role: 'button', name: 'Outer' }],
          active: false,
          elements: ['textbox\u0000Deep value'],
        },
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] }, 16);
    const position = (name: string): number =>
      steps.findIndex(
        (step) => 'target' in step && step.target.strategy === 'role' && step.target.name === name,
      );
    const outer = position('Outer');
    const inner = position('Inner');
    const deep = position('Deep value');
    expect(outer).toBeGreaterThanOrEqual(0);
    expect(inner).toBeGreaterThan(outer);
    expect(deep).toBeGreaterThan(inner);
  });

  it('dismisses a modal dialog with its own control before continuing', () => {
    const dialogId = 'http://localhost:3000/#view-1';
    const app = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'button', name: 'Invite member', state: { expanded: false }, top: 100 }),
        element({
          role: 'textbox',
          name: 'Invite email',
          tag: 'input',
          hidden: true,
          requires: { role: 'button', name: 'Invite member' },
          view: dialogId,
          top: 150,
        }),
        element({
          role: 'button',
          name: 'Cancel',
          hidden: true,
          requires: { role: 'button', name: 'Invite member' },
          view: dialogId,
          top: 180,
        }),
      ],
      views: [
        {
          id: dialogId,
          name: 'Invite',
          kind: 'dialog',
          control: { role: 'button', name: 'Invite member' },
          active: false,
          elements: ['textbox\u0000Invite email', 'button\u0000Cancel'],
        },
      ],
    });
    const steps = planDeterministic({ startUrl: app.url, pages: [app] }, 16);
    const position = (name: string): number =>
      steps.findIndex(
        (step) => 'target' in step && step.target.strategy === 'role' && step.target.name === name,
      );
    const open = position('Invite member');
    const field = position('Invite email');
    const cancel = position('Cancel');
    expect(open).toBeGreaterThanOrEqual(0);
    expect(field).toBeGreaterThan(open);
    expect(cancel).toBeGreaterThan(field);
    // The dismiss control is the last step: nothing is planned behind an open
    // modal after it.
    expect(cancel).toBe(steps.length - 1);
  });

  it('stops adding steps once the requested duration is estimated', () => {
    const many = page({
      url: 'http://localhost:3000/',
      elements: Array.from({ length: 8 }, (_, index) =>
        element({
          role: 'textbox',
          name: `Note ${index + 1}`,
          tag: 'input',
          top: 100 + index * 100,
        }),
      ),
    });
    const short = planNarrativeDeterministic({ startUrl: many.url, pages: [many] }, 40, undefined, {
      targetDurationMs: 1_000,
    });
    // navigate (500) plus one field already crosses one second.
    expect(short.steps.length).toBeLessThanOrEqual(3);
  });

  it('shows active-view objective fields before switching to another tab', () => {
    const generalId = 'http://localhost:3000/#view-0';
    const notificationsId = 'http://localhost:3000/#view-1';
    const app = page({
      url: 'http://localhost:3000/settings',
      title: 'Settings',
      elements: [
        element({
          role: 'tab',
          name: 'General',
          state: { selected: true },
          view: generalId,
          top: 100,
        }),
        element({
          role: 'tab',
          name: 'Notifications',
          state: { selected: false },
          top: 100,
        }),
        element({
          role: 'textbox',
          name: 'Workspace name',
          tag: 'input',
          view: generalId,
          top: 180,
        }),
        element({
          role: 'combobox',
          name: 'Digest frequency',
          tag: 'select',
          hidden: true,
          requires: { role: 'tab', name: 'Notifications' },
          view: notificationsId,
          state: { value: 'daily' },
          options: ['daily', 'weekly'],
          top: 0,
        }),
      ],
      views: [
        {
          id: generalId,
          name: 'General',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'General' },
          active: true,
          elements: ['textbox\u0000Workspace name'],
        },
        {
          id: notificationsId,
          name: 'Notifications',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Notifications' },
          active: false,
          elements: ['combobox\u0000Digest frequency'],
        },
      ],
    });
    const steps = planDeterministic(
      { startUrl: app.url, pages: [app] },
      20,
      'Adjust the workspace name and review notifications',
    );
    const field = steps.findIndex(
      (step) =>
        step.action === 'type' &&
        step.target.strategy === 'role' &&
        step.target.name === 'Workspace name',
    );
    const tab = steps.findIndex(
      (step) =>
        step.action === 'click' &&
        step.target.strategy === 'role' &&
        step.target.name === 'Notifications',
    );
    expect(field).toBeGreaterThanOrEqual(1);
    expect(tab).toBeGreaterThan(field);
  });

  it('stops after dismissing a dialog that satisfied the objective', () => {
    const dialogId = 'http://localhost:3000/#view-0';
    const menuId = 'http://localhost:3000/#view-1';
    const app = page({
      url: 'http://localhost:3000/menus',
      title: 'Menus',
      elements: [
        element({ role: 'button', name: 'Share workspace', state: { expanded: false }, top: 100 }),
        element({
          role: 'button',
          name: 'Workspace actions',
          state: { expanded: false },
          top: 100,
        }),
        element({
          role: 'combobox',
          name: 'Access level',
          tag: 'select',
          hidden: true,
          requires: { role: 'button', name: 'Share workspace' },
          view: dialogId,
          state: { value: 'viewer' },
          options: ['viewer', 'editor'],
          top: 0,
        }),
        element({
          role: 'button',
          name: 'Cancel',
          hidden: true,
          requires: { role: 'button', name: 'Share workspace' },
          view: dialogId,
          top: 0,
        }),
        element({
          role: 'menuitem',
          name: 'Export snapshot',
          hidden: true,
          requires: { role: 'button', name: 'Workspace actions' },
          view: menuId,
          top: 0,
        }),
      ],
      views: [
        {
          id: dialogId,
          name: 'Share workspace',
          kind: 'dialog',
          control: { role: 'button', name: 'Share workspace' },
          active: false,
          elements: ['combobox\u0000Access level', 'button\u0000Cancel'],
        },
        {
          id: menuId,
          name: 'Workspace actions menu',
          kind: 'menu',
          control: { role: 'button', name: 'Workspace actions' },
          active: false,
          elements: ['menuitem\u0000Export snapshot'],
        },
      ],
    });
    const steps = planDeterministic(
      { startUrl: app.url, pages: [app] },
      20,
      'Open the share dialog and review access levels',
    );
    const names = steps.flatMap((step) =>
      'target' in step && step.target.strategy === 'role' ? [step.target.name] : [],
    );
    expect(names).toContain('Share workspace');
    expect(names).toContain('Access level');
    expect(names).toContain('Cancel');
    expect(names).not.toContain('Workspace actions');
    expect(names).not.toContain('Export snapshot');
    expect(names[names.length - 1]).toBe('Cancel');
  });

  it('reports planning confidence with its reasons instead of a bare score', () => {
    const app = page({
      url: 'http://localhost:3000/app',
      elements: [
        element({ role: 'button', name: 'Export report', top: 120 }),
        element({ role: 'textbox', name: 'Filter rows', tag: 'input', top: 180 }),
      ],
    });
    const appDiscovery: DiscoveryResult = { startUrl: app.url, pages: [app] };
    const matched = planNarrativeDeterministic(appDiscovery, 20, 'filter rows');
    expect(matched.diagnostics.confidence.level).toBe('high');
    expect(matched.diagnostics.confidence.reasons).toContain(
      'the objective matched exposed controls',
    );
    const unmatched = planNarrativeDeterministic(appDiscovery, 20, 'quantum teleportation');
    expect(unmatched.diagnostics.confidence.level).toBe('low');
    expect(unmatched.diagnostics.confidence.reasons).toContain(
      'the objective matched nothing in the application',
    );
  });
});
