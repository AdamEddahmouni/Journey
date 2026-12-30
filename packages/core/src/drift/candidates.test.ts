import { describe, expect, it } from 'vitest';
import { projectSchema } from '@journey/protocol';
import {
  buildRepairProposalFromCandidate,
  discoverRepairCandidates,
  originalElementForTarget,
  parseRepairSnapshot,
  revalidateRepairTarget,
  selectRepairCandidate,
  targetMatchesSnapshotElement,
} from './candidates.js';
import {
  DRIFT_REPAIR_SNAPSHOT_KIND,
  DRIFT_SCHEMA_VERSION,
  type DriftRepairAttributes,
  type DriftRepairElement,
  type DriftRepairReference,
  type DriftRepairSnapshot,
  type DriftStepOutcome,
} from './types.js';

function attrs(partial: Partial<DriftRepairAttributes> = {}): DriftRepairAttributes {
  return {
    id: null,
    testId: null,
    name: null,
    placeholder: null,
    hrefPath: null,
    autocomplete: null,
    controls: null,
    ...partial,
  };
}

function element(id: string, overrides: Partial<DriftRepairElement> = {}): DriftRepairElement {
  return {
    candidateId: id,
    role: 'button',
    name: 'Save',
    labelText: null,
    visibleText: '',
    tag: 'button',
    inputType: null,
    attributes: attrs(),
    landmark: { role: 'main', name: null },
    heading: null,
    sectionPath: ['main'],
    structuralPath: 'body > main > section > button',
    domIndex: 0,
    bounds: { x: 100, y: 100, width: 180, height: 40 },
    visible: true,
    enabled: true,
    occluded: false,
    contextText: null,
    ...overrides,
  };
}

function snapshotOf(
  elements: DriftRepairElement[],
  extra: Partial<DriftRepairSnapshot> = {},
): DriftRepairSnapshot {
  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: DRIFT_REPAIR_SNAPSHOT_KIND,
    url: 'http://app.test/',
    viewport: { width: 1440, height: 900 },
    elements,
    ...extra,
  };
}

function projectWith(steps: Array<Record<string, unknown>>): unknown {
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Repair candidate fixture',
    target: { url: 'http://app.test/' },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }, ...steps],
  });
}

const clickStep = (name: string) => ({
  id: 'step-002',
  action: 'click',
  target: { strategy: 'role', role: 'button', name },
});

const NOW = new Date('2026-12-30T12:00:00.000Z');

describe('repair snapshot parsing', () => {
  it('normalizes untrusted snapshots, redacts context text and strips URL secrets', () => {
    const parsed = parseRepairSnapshot({
      schemaVersion: 1,
      kind: DRIFT_REPAIR_SNAPSHOT_KIND,
      url: 'https://user:CANARY_PASS@app.test/reports?token=CANARY_QUERY#fragment',
      viewport: { width: 1440, height: 900 },
      elements: [
        {
          role: 'BUTTON',
          name: '  View\u0000 summary  ',
          visibleText: 'View summary',
          tag: 'BUTTON',
          contextText: 'Contact admin@example.com or token=CANARY_SECRET about this report',
          attributes: { id: ' show-summary ', testId: 'summary', ignored: 'not-stored' },
        },
      ],
    });
    expect(parsed.url).toBe('https://app.test/reports');
    expect(parsed.elements).toHaveLength(1);
    expect(parsed.elements[0]).toMatchObject({
      candidateId: 'cand-001',
      role: 'button',
      name: 'View summary',
      visible: true,
      enabled: true,
      occluded: false,
      attributes: { id: 'show-summary', testId: 'summary', name: null },
    });
    expect(parsed.elements[0]?.contextText).toContain('[redacted');
    expect(parsed.elements[0]?.contextText).not.toContain('admin@example.com');
    expect(parsed.elements[0]?.contextText).not.toContain('CANARY_SECRET');
    expect(JSON.stringify(parsed)).not.toContain('CANARY_PASS');
    expect(JSON.stringify(parsed)).not.toContain('CANARY_QUERY');
    expect(JSON.stringify(parsed)).not.toContain('ignored');
  });

  it('rejects wrong kinds, duplicate ids, oversized bounds and non-boolean flags', () => {
    const base = {
      schemaVersion: 1,
      kind: DRIFT_REPAIR_SNAPSHOT_KIND,
      elements: [{ candidateId: 'c1', role: 'button', name: 'Save', tag: 'button' }],
    };
    expect(() => parseRepairSnapshot({ ...base, kind: 'other' })).toThrowError(
      expect.objectContaining({ code: 'repair.invalid-snapshot' }),
    );
    expect(() => parseRepairSnapshot({ ...base, schemaVersion: 2 })).toThrowError(
      expect.objectContaining({ code: 'repair.invalid-snapshot' }),
    );
    expect(() =>
      parseRepairSnapshot({
        ...base,
        elements: [
          { candidateId: 'c1', role: 'button', name: 'Save', tag: 'button' },
          { candidateId: 'c1', role: 'link', name: 'Save', tag: 'a' },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-snapshot' }));
    expect(() =>
      parseRepairSnapshot({
        ...base,
        elements: [
          {
            candidateId: 'c1',
            role: 'button',
            name: 'Save',
            tag: 'button',
            bounds: { x: 0, y: 0, width: 0, height: 10 },
          },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-snapshot' }));
    expect(() =>
      parseRepairSnapshot({
        ...base,
        elements: [
          { candidateId: 'c1', role: 'button', name: 'Save', tag: 'button', visible: 'yes' },
        ],
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-snapshot' }));
    expect(() =>
      parseRepairSnapshot({
        ...base,
        elements: Array.from({ length: 201 }, (_, index) => ({
          candidateId: `c${index}`,
          role: 'button',
          name: 'Save',
          tag: 'button',
        })),
      }),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-snapshot' }));
  });
});

describe('repair candidate discovery', () => {
  it('selects a renamed control with related wording as high confidence and explains why', () => {
    const project = projectWith([clickStep('Show result')]);
    const snapshot = snapshotOf([
      element('cand-001', {
        role: 'link',
        name: 'Overview',
        tag: 'a',
        structuralPath: 'body > header > nav > a',
        landmark: { role: 'navigation', name: 'Primary' },
      }),
      element('cand-002', {
        name: 'View result',
        visibleText: 'View result',
        heading: 'Summary',
        sectionPath: ['main: Summary'],
      }),
    ]);
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      observedFailure: { stepId: 'step-002', status: 'failed', code: 'target-loss' },
      now: NOW,
    });
    expect(discovery.classification).toBe('high-confidence');
    expect(discovery.recommendedCandidateId).toBe('cand-002');
    expect(discovery.originalTargetStatus).toBe('missing');
    expect(discovery.blockers).toEqual([]);
    expect(discovery.reasons.map((reason) => reason.code)).toEqual([
      'repair.candidates.high-confidence',
    ]);
    const top = discovery.candidates[0]!;
    expect(top.target).toEqual({ strategy: 'role', role: 'button', name: 'View result' });
    expect(top.confidence).toBe('high');
    expect(top.score).toBeGreaterThanOrEqual(50);
    expect(top.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['role.exact', 'name.related-wording']),
    );
    expect(top.reasons.find((reason) => reason.code === 'name.related-wording')?.message).toContain(
      'related wording',
    );
    expect(discovery.candidates.map((candidate) => candidate.candidateId)).toContain('cand-001');
    expect(discovery.candidates[1]?.confidence).toBe('low');
    const repeated = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      observedFailure: { stepId: 'step-002', status: 'failed', code: 'target-loss' },
      now: NOW,
    });
    expect(repeated).toEqual(discovery);
  });

  it('uses stable attributes from an original element reference', () => {
    const project = projectWith([clickStep('Save draft')]);
    const snapshot = snapshotOf([
      element('cand-001', {
        name: 'Store draft',
        attributes: attrs({ id: 'save-draft', testId: 'save-draft' }),
      }),
      element('cand-002', {
        name: 'Delete draft',
        attributes: attrs({ id: 'delete-draft' }),
      }),
    ]);
    const originalElement: DriftRepairReference = {
      role: 'button',
      name: 'Save draft',
      attributes: attrs({ id: 'save-draft', testId: 'save-draft' }),
      landmark: { role: 'main', name: null },
      heading: 'Draft',
    };
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      originalElement,
    });
    expect(discovery.classification).toBe('high-confidence');
    expect(discovery.candidates[0]?.candidateId).toBe('cand-001');
    expect(discovery.candidates[0]?.reasons.map((reason) => reason.code)).toContain(
      'attribute.test-id',
    );
    expect(discovery.candidates[0]?.evidence.attributes.id).toBe('save-draft');
  });

  it('disambiguates duplicate controls only with original context and never auto-selects ambiguity', () => {
    const project = projectWith([clickStep('Download report')]);
    const snapshot = snapshotOf([
      element('cand-001', {
        name: 'Download report',
        visibleText: 'Download report',
        heading: 'Orders',
        sectionPath: ['main', 'main: Orders'],
        attributes: attrs({ testId: 'download-orders' }),
        bounds: { x: 120, y: 180, width: 180, height: 40 },
        domIndex: 0,
      }),
      element('cand-002', {
        name: 'Download report',
        visibleText: 'Download report',
        heading: 'Invoices',
        sectionPath: ['main', 'main: Invoices'],
        attributes: attrs({ testId: 'download-invoices' }),
        bounds: { x: 120, y: 520, width: 180, height: 40 },
        domIndex: 1,
      }),
    ]);
    const ambiguous = discoverRepairCandidates(project, { stepId: 'step-002', snapshot });
    expect(ambiguous.originalTargetStatus).toBe('ambiguous');
    expect(ambiguous.classification).toBe('ambiguous');
    expect(ambiguous.recommendedCandidateId).toBeNull();
    expect(ambiguous.reasons.map((reason) => reason.code)).toContain(
      'repair.candidates.ambiguous-margin',
    );
    expect(ambiguous.candidates.map((candidate) => candidate.target)).toEqual([
      { strategy: 'testId', value: 'download-orders' },
      { strategy: 'testId', value: 'download-invoices' },
    ]);
    expect(() => selectRepairCandidate(ambiguous, 'cand-001')).toThrowError(
      expect.objectContaining({ code: 'repair.ambiguous-candidate' }),
    );
    const explicit = selectRepairCandidate(ambiguous, 'cand-001', { confirmAmbiguous: true });
    expect(explicit.candidateId).toBe('cand-001');
    expect(() => buildRepairProposalFromCandidate(project, ambiguous, 'cand-001')).toThrowError(
      expect.objectContaining({ code: 'repair.ambiguous-candidate' }),
    );
    const proposal = buildRepairProposalFromCandidate(project, ambiguous, 'cand-001', {
      confirmAmbiguous: true,
      reason: 'Reviewer chose the Orders download',
      now: NOW,
    });
    expect(proposal.changes).toEqual([
      {
        field: 'target',
        before: { strategy: 'role', role: 'button', name: 'Download report' },
        after: { strategy: 'testId', value: 'download-orders' },
      },
    ]);
    expect(proposal.candidate).toMatchObject({
      candidateId: 'cand-001',
      classification: 'ambiguous',
      selection: 'reviewer-explicit',
    });

    const originalElement: DriftRepairReference = {
      role: 'button',
      name: 'Download report',
      heading: 'Orders',
      sectionPath: ['main', 'main: Orders'],
      bounds: { x: 120, y: 180, width: 180, height: 40 },
    };
    const contextual = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      originalElement,
    });
    expect(contextual.classification).toBe('high-confidence');
    expect(contextual.recommendedCandidateId).toBe('cand-001');
    expect(contextual.candidates[0]?.target).toEqual({
      strategy: 'testId',
      value: 'download-orders',
    });
    expect(contextual.candidates[0]?.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining(['context.heading', 'position.near']),
    );
    const automatic = buildRepairProposalFromCandidate(project, contextual, 'cand-001', {
      now: NOW,
    });
    expect(automatic.candidate).toMatchObject({
      classification: 'high-confidence',
      selection: 'high-confidence',
    });
  });

  it('keeps duplicate candidates without unique locators ambiguous and non-selectable', () => {
    const project = projectWith([clickStep('Download report')]);
    const snapshot = snapshotOf([
      element('cand-001', { name: 'Download report', visibleText: 'Download report' }),
      element('cand-002', {
        name: 'Download report',
        visibleText: 'Download report',
        domIndex: 1,
        bounds: { x: 100, y: 400, width: 180, height: 40 },
      }),
    ]);
    const discovery = discoverRepairCandidates(project, { stepId: 'step-002', snapshot });
    expect(discovery.classification).toBe('ambiguous');
    expect(discovery.candidates[0]?.target).toBeNull();
    expect(discovery.candidates[0]?.reasons.map((reason) => reason.code)).toContain(
      'target.not-unique',
    );
    expect(discovery.reasons.map((reason) => reason.code)).toContain(
      'repair.candidates.target-not-unique',
    );
    expect(() =>
      selectRepairCandidate(discovery, 'cand-001', { confirmAmbiguous: true }),
    ).toThrowError(expect.objectContaining({ code: 'repair.candidate-not-targetable' }));
  });

  it('explains a compatible role change using landmark context', () => {
    const project = projectWith([
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'link', name: 'Reports' },
      },
    ]);
    const snapshot = snapshotOf([
      element('cand-001', {
        role: 'menuitem',
        name: 'Reports',
        tag: 'button',
        landmark: { role: 'navigation', name: 'Primary' },
        sectionPath: ['navigation: Primary'],
        heading: null,
      }),
    ]);
    const originalElement: DriftRepairReference = {
      role: 'link',
      name: 'Reports',
      landmark: { role: 'navigation', name: 'Primary' },
      sectionPath: ['navigation: Primary'],
    };
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      originalElement,
    });
    expect(discovery.classification).toBe('high-confidence');
    expect(discovery.candidates[0]?.reasons.map((reason) => reason.code)).toContain('role.related');
    expect(discovery.candidates[0]?.reasons.map((reason) => reason.code)).toContain(
      'context.landmark',
    );
    expect(discovery.candidates[0]?.target).toEqual({
      strategy: 'role',
      role: 'menuitem',
      name: 'Reports',
    });
  });

  it('excludes hidden, disabled and covered controls and refuses to guess from context alone', () => {
    const project = projectWith([clickStep('Publish')]);
    const snapshot = snapshotOf([
      element('cand-001', { name: 'Publish now', enabled: false }),
      element('cand-002', { name: 'Publish all', occluded: true }),
      element('cand-003', { name: 'Choose channel' }),
      element('cand-004', { name: 'Publish later', visible: false }),
    ]);
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      originalElement: {
        role: 'button',
        name: 'Publish',
        landmark: { role: 'main', name: null },
        heading: 'Publish changes',
      },
    });
    expect(discovery.classification).toBe('unsupported');
    expect(discovery.candidates[0]?.confidence).toBe('medium');
    expect(discovery.reasons.map((reason) => reason.code)).toContain(
      'repair.candidates.no-identity-anchor',
    );
    expect(discovery.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ candidateId: 'cand-001', reason: 'control.disabled' }),
        expect.objectContaining({ candidateId: 'cand-002', reason: 'control.occluded' }),
        expect.objectContaining({ candidateId: 'cand-004', reason: 'visibility.hidden' }),
      ]),
    );
  });

  it('classifies present, hidden and unsupported targets without emitting a repair', () => {
    const project = projectWith([clickStep('Save')]);
    const present = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot: snapshotOf([element('cand-001', { name: 'Save' })]),
    });
    expect(present.classification).toBe('unsupported');
    expect(present.blockers).toEqual(['repair.target-present']);
    expect(present.candidates).toEqual([]);

    const hidden = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot: snapshotOf([element('cand-001', { name: 'Save', visible: false })]),
    });
    expect(hidden.originalTargetStatus).toBe('hidden');
    expect(hidden.blockers).toEqual(['repair.target-hidden']);
    expect(hidden.candidates).toEqual([]);

    const navigateProject = projectWith([clickStep('Save')]);
    const navigate = discoverRepairCandidates(navigateProject, {
      stepId: 'step-001',
      snapshot: snapshotOf([]),
    });
    expect(navigate.classification).toBe('unsupported');
    expect(navigate.blockers).toEqual(['repair.action-unsupported']);

    const waitProject = projectWith([{ id: 'step-002', action: 'wait', durationMs: 100 }]);
    const waiting = discoverRepairCandidates(waitProject, {
      stepId: 'step-002',
      snapshot: snapshotOf([]),
    });
    expect(waiting.blockers).toEqual(['repair.action-unsupported']);

    const scrollProject = projectWith([
      { id: 'step-002', action: 'scroll', target: { strategy: 'text', text: 'Details' } },
    ]);
    const scrolling = discoverRepairCandidates(scrollProject, {
      stepId: 'step-002',
      snapshot: snapshotOf([element('cand-001', { name: 'Details' })]),
    });
    expect(scrolling.blockers).toEqual(['repair.action-unsupported']);
  });

  it('refuses to mask wrong-outcome failures with target replacement', () => {
    const project = projectWith([clickStep('Show result')]);
    const snapshot = snapshotOf([element('cand-001', { name: 'View result' })]);
    const failure: DriftStepOutcome = {
      stepId: 'step-002',
      status: 'failed',
      code: 'wrong-outcome',
      reason: 'Assertion expected Ready',
    };
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-002',
      snapshot,
      observedFailure: failure,
    });
    expect(discovery.classification).toBe('unsupported');
    expect(discovery.blockers).toEqual(['repair.wrong-outcome-not-target-loss']);
    expect(discovery.recommendedCandidateId).toBeNull();
    expect(discovery.candidates).toEqual([]);
    expect(() =>
      selectRepairCandidate(discovery, 'cand-001', { confirmAmbiguous: true }),
    ).toThrowError(expect.objectContaining({ code: 'repair.candidate-unsupported' }));
  });

  it('uses expected outcomes and previous interaction context, and redacts sensitive text', () => {
    const project = projectWith([
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Billing' },
      },
      {
        id: 'step-003',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show result' },
      },
      {
        id: 'step-004',
        action: 'assert',
        target: { strategy: 'css', selector: '#result' },
        text: 'Summary ready',
      },
    ]);
    const snapshot = snapshotOf([
      element('cand-001', {
        name: 'View result',
        visibleText: 'View result',
        heading: 'Billing',
        contextText: 'Summary ready · Contact user@example.com token=CANARY_TOKEN',
        attributes: attrs({ id: 'refresh' }),
      }),
    ]);
    const discovery = discoverRepairCandidates(project, {
      stepId: 'step-003',
      snapshot,
      observedFailure: {
        stepId: 'step-003',
        status: 'failed',
        code: 'target-loss',
        reason: 'Target missing for user@example.com token=CANARY_TOKEN',
      },
    });
    expect(discovery.classification).toBe('high-confidence');
    const reasons = discovery.candidates[0]?.reasons.map((reason) => reason.code) ?? [];
    expect(reasons).toEqual(
      expect.arrayContaining(['outcome.expected-context', 'context.previous-interaction']),
    );
    expect(JSON.stringify(discovery)).not.toContain('user@example.com');
    expect(JSON.stringify(discovery)).not.toContain('CANARY_TOKEN');

    const proposal = buildRepairProposalFromCandidate(project, discovery, 'cand-001', {
      reason: 'Repair for user@example.com token=CANARY_TOKEN',
      now: NOW,
    });
    expect(JSON.stringify(proposal)).not.toContain('user@example.com');
    expect(JSON.stringify(proposal)).not.toContain('CANARY_TOKEN');
  });
});

describe('repair target revalidation', () => {
  const snapshot = snapshotOf([
    element('cand-001', { name: 'View result', visibleText: 'View result' }),
    element('cand-002', {
      name: 'Download report',
      attributes: attrs({ testId: 'download-orders' }),
      visibleText: 'Download report',
    }),
    element('cand-003', {
      name: 'Hidden action',
      visible: false,
      attributes: attrs({ testId: 'hidden-action', id: 'hidden-action' }),
    }),
    element('cand-004', {
      name: 'Disabled action',
      enabled: false,
      attributes: attrs({ testId: 'disabled-action' }),
    }),
    element('cand-005', {
      name: 'Covered action',
      occluded: true,
      attributes: attrs({ testId: 'covered-action' }),
    }),
    element('cand-006', { name: 'Duplicate', attributes: attrs({ testId: 'dup-a' }) }),
    element('cand-007', {
      name: 'Duplicate',
      attributes: attrs({ testId: 'dup-b' }),
      domIndex: 1,
      bounds: { x: 100, y: 300, width: 180, height: 40 },
    }),
  ]);

  it('accepts a unique actionable target and reports why', () => {
    const result = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'View result' },
      snapshot,
      { action: 'click', candidateId: 'cand-001' },
    );
    expect(result.ok).toBe(true);
    expect(result.matchCount).toBe(1);
    expect(result.matches).toEqual([
      { candidateId: 'cand-001', visible: true, enabled: true, occluded: false },
    ]);
    expect(result.reasons.map((reason) => reason.code)).toEqual(['repair.revalidation.unique']);
  });

  it('rejects missing, duplicate, hidden, disabled, covered and action-incompatible targets', () => {
    const missing = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'Does not exist' },
      snapshot,
      { action: 'click' },
    );
    expect(missing).toMatchObject({ ok: false, matchCount: 0 });
    expect(missing.reasons.map((reason) => reason.code)).toContain('repair.revalidation.not-found');

    const duplicateRole = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'Duplicate' },
      snapshot,
      { action: 'click' },
    );
    expect(duplicateRole).toMatchObject({ ok: false, matchCount: 2 });
    expect(duplicateRole.reasons.map((reason) => reason.code)).toContain(
      'repair.revalidation.ambiguous',
    );

    const hidden = revalidateRepairTarget(
      { strategy: 'testId', value: 'hidden-action' },
      snapshot,
      { action: 'click' },
    );
    expect(hidden.ok).toBe(false);
    expect(hidden.reasons.map((reason) => reason.code)).toContain('repair.revalidation.hidden');

    const hiddenCss = revalidateRepairTarget(
      { strategy: 'css', selector: '#hidden-action' },
      snapshot,
      { action: 'click' },
    );
    expect(hiddenCss.ok).toBe(false);
    expect(hiddenCss.reasons.map((reason) => reason.code)).toContain('repair.revalidation.hidden');

    const disabled = revalidateRepairTarget(
      { strategy: 'testId', value: 'disabled-action' },
      snapshot,
      { action: 'click' },
    );
    expect(disabled.ok).toBe(false);
    expect(disabled.reasons.map((reason) => reason.code)).toContain('repair.revalidation.disabled');

    const covered = revalidateRepairTarget(
      { strategy: 'testId', value: 'covered-action' },
      snapshot,
      { action: 'click' },
    );
    expect(covered.ok).toBe(false);
    expect(covered.reasons.map((reason) => reason.code)).toContain('repair.revalidation.occluded');

    const incompatible = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'View result' },
      snapshot,
      { action: 'type' },
    );
    expect(incompatible.ok).toBe(false);
    expect(incompatible.reasons.map((reason) => reason.code)).toContain(
      'repair.revalidation.incompatible-action',
    );

    const mismatch = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'View result' },
      snapshot,
      { action: 'click', candidateId: 'cand-002' },
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reasons.map((reason) => reason.code)).toContain(
      'repair.revalidation.candidate-mismatch',
    );
  });

  it('uses the documented substring fallback only when no exact target exists', () => {
    const fallback = revalidateRepairTarget(
      { strategy: 'role', role: 'button', name: 'View' },
      snapshot,
      { action: 'click' },
    );
    expect(fallback.ok).toBe(true);
    expect(fallback.matchCount).toBe(1);
    expect(fallback.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([
        'repair.revalidation.substring-fallback',
        'repair.revalidation.unique',
      ]),
    );
  });

  it('rejects invalid targets and snapshots with stable codes', () => {
    expect(() =>
      revalidateRepairTarget({ strategy: 'role', role: 'not-a-role', name: 'Save' }, snapshot),
    ).toThrowError(expect.objectContaining({ code: 'repair.invalid-target' }));
    expect(() => revalidateRepairTarget({ strategy: 'text', text: 'Save' }, {})).toThrowError(
      expect.objectContaining({ code: 'repair.invalid-snapshot' }),
    );
  });

  it('finds the original element reference from a snapshot and rejects invalid targets', () => {
    const reference = originalElementForTarget(snapshot, {
      strategy: 'role',
      role: 'button',
      name: 'View result',
    });
    expect(reference).toMatchObject({ role: 'button', name: 'View result' });
    expect(reference?.bounds).toEqual({ x: 100, y: 100, width: 180, height: 40 });
    expect(() => originalElementForTarget(snapshot, { strategy: 'bad' })).toThrowError(
      expect.objectContaining({ code: 'repair.invalid-target' }),
    );
  });

  it('matches targets against snapshot elements consistently', () => {
    const candidate = snapshot.elements[1]!;
    expect(
      targetMatchesSnapshotElement({ strategy: 'testId', value: 'download-orders' }, candidate),
    ).toBe(true);
    expect(
      targetMatchesSnapshotElement(
        { strategy: 'role', role: 'button', name: 'Download report' },
        candidate,
      ),
    ).toBe(true);
    expect(
      targetMatchesSnapshotElement({ strategy: 'label', name: 'Download report' }, candidate),
    ).toBe(false);
    expect(
      targetMatchesSnapshotElement({ strategy: 'css', selector: '#download-orders' }, candidate),
    ).toBe(false);
    const discovery = discoverRepairCandidates(projectWith([clickStep('View result')]), {
      stepId: 'step-002',
      snapshot,
    });
    expect(discovery.blockers).toContain('repair.target-present');
  });
});
