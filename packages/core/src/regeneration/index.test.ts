import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JourneyProject } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import type { CapturedFrame } from '../capture/index.js';
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveryResult,
  DiscoveryDiagnostics,
} from '../explorer/index.js';
import type { Timeline } from '../timeline.js';
import {
  assessProject,
  buildSceneProvenance,
  layoutSignature,
  parseSceneProvenanceDocument,
  PROVENANCE_FILE,
  SCENE_PROVENANCE_VERSION,
  snapshotsFromDiscovery,
  type SceneProvenanceDocument,
} from './index.js';

const base = 'http://localhost:4010';

function el(
  partial: Partial<DiscoveredElement> & { role: string; name: string },
): DiscoveredElement {
  return {
    text: partial.name,
    sensitive: false,
    href: null,
    tag: partial.role === 'link' ? 'a' : partial.role === 'button' ? 'button' : 'input',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: null,
    top: 100,
    state: {},
    ...partial,
  };
}

function page(url: string, partial: Partial<DiscoveredPage> = {}): DiscoveredPage {
  const headings = partial.headings ?? ['Page'];
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: partial.title ?? 'Page',
    headings,
    headingDetails: partial.headingDetails ?? headings.map((text) => ({ text, level: 1, top: 40 })),
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...partial,
  };
}

const initialDiscovery: DiscoveryResult = {
  startUrl: `${base}/`,
  pages: [
    page(`${base}/`, {
      title: 'Acme overview',
      headings: ['Overview'],
      elements: [el({ role: 'link', name: 'Onboarding', href: `${base}/onboarding` })],
    }),
    page(`${base}/onboarding`, {
      parentUrl: `${base}/`,
      title: 'Set up workspace',
      headings: ['Create your workspace'],
      elements: [
        el({ role: 'textbox', name: 'Workspace name', top: 180 }),
        el({ role: 'button', name: 'Continue', top: 260 }),
        el({ role: 'button', name: 'Delete workspace', sensitive: true, top: 340 }),
      ],
      sections: [
        {
          role: 'form',
          name: 'Create workspace',
          headings: [],
          elements: ['textbox\u0000Workspace name', 'button\u0000Continue'],
        },
      ],
    }),
    page(`${base}/pricing`, {
      parentUrl: `${base}/`,
      title: 'Pricing',
      headings: ['Plans'],
      elements: [el({ role: 'button', name: 'Compare plans', top: 200 })],
    }),
  ],
};

function cloneDiscovery(): DiscoveryResult {
  return structuredClone(initialDiscovery);
}

const presentation = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark' as const,
  motion: 'smooth' as const,
};

const project: JourneyProject = {
  schemaVersion: 1,
  name: 'Acme demo',
  target: { url: base },
  presentation,
  steps: [
    { id: 'step-001', scene: 'Overview', action: 'navigate', url: `${base}/` },
    { id: 'step-002', scene: 'Overview', action: 'wait', durationMs: 500 },
    {
      id: 'step-003',
      scene: 'Onboarding',
      action: 'navigate',
      url: `${base}/onboarding`,
    },
    {
      id: 'step-004',
      scene: 'Onboarding',
      action: 'type',
      target: { strategy: 'role', role: 'textbox', name: 'Workspace name' },
      text: 'Acme',
    },
    {
      id: 'step-005',
      scene: 'Onboarding',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Continue' },
    },
    { id: 'step-006', scene: 'Pricing', action: 'navigate', url: `${base}/pricing` },
    {
      id: 'step-007',
      scene: 'Pricing',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Compare plans' },
    },
  ],
};

const timeline: Timeline = {
  viewport: { width: 1920, height: 1080 },
  endedAtMs: 4000,
  events: [
    { type: 'navigate', tMs: 0, url: `${base}/` },
    { type: 'wait', tMs: 100, durationMs: 500 },
    { type: 'navigate', tMs: 1000, url: `${base}/onboarding` },
    { type: 'type', tMs: 1200, x: 200, y: 200, box: null, label: 'Workspace name' },
    { type: 'click', tMs: 1600, x: 200, y: 280, box: null, label: 'Continue' },
    { type: 'navigate', tMs: 2500, url: `${base}/pricing` },
    { type: 'click', tMs: 2700, x: 300, y: 220, box: null, label: 'Compare plans' },
  ],
};

const frames: CapturedFrame[] = Array.from({ length: 10 }, (_, index) => ({
  file: `frame-${String(index).padStart(4, '0')}.jpg`,
  tMs: index * 400,
  width: 1920,
  height: 1080,
}));

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function provenanceFor(
  input: JourneyProject = project,
  options: { withSnapshots?: boolean } = {},
): SceneProvenanceDocument {
  const timelineRaw = `${JSON.stringify(timeline, null, 2)}\n`;
  const framesRaw = `${JSON.stringify(frames, null, 2)}\n`;
  return buildSceneProvenance(
    input,
    {
      runId: 'run-demo',
      projectFile: 'demo.journey.json',
      videoFile: 'demo.mp4',
      timeline,
      frames,
      browserEngine: 'chromium',
      browserEngineRequested: 'chromium',
      viewport: timeline.viewport,
      timelineDigest: sha256(timelineRaw),
      framesManifestDigest: sha256(framesRaw),
    },
    {
      createdAt: '2026-12-26T10:00:00.000Z',
      applicationVersion: '1.4.0',
      journeyVersion: '0.3.0',
      nodeVersion: 'v22.0.0',
      platform: 'win32-x64',
      ...(options.withSnapshots === false
        ? {}
        : { snapshots: snapshotsFromDiscovery(initialDiscovery) }),
    },
  );
}

function runDirFor(provenance: SceneProvenanceDocument, withVideo = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-assess-'));
  writeFileSync(join(dir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
  writeFileSync(join(dir, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
  writeFileSync(join(dir, 'frames.json'), `${JSON.stringify(frames, null, 2)}\n`);
  writeFileSync(
    join(dir, 'run.json'),
    `${JSON.stringify({ id: 'run-demo', status: 'completed' })}\n`,
  );
  if (withVideo) writeFileSync(join(dir, 'demo.mp4'), 'not-a-real-video-but-present');
  return dir;
}

describe('scene provenance', () => {
  it('builds versioned provenance connecting scenes to routes, targets, frames, camera, presentation and capture', () => {
    const provenance = provenanceFor();
    expect(provenance.version).toBe(SCENE_PROVENANCE_VERSION);
    expect(provenance.application).toMatchObject({
      identity: base,
      origin: base,
      version: '1.4.0',
    });
    expect(provenance.capture).toMatchObject({
      runId: 'run-demo',
      projectFile: 'demo.journey.json',
      videoFile: 'demo.mp4',
      frames: 10,
      browserEngine: 'chromium',
      framesManifestDigest: sha256(`${JSON.stringify(frames, null, 2)}\n`),
    });
    expect(provenance.toolchain).toMatchObject({ coreVersion: '0.3.0', platform: 'win32-x64' });
    expect(provenance.scenes.map((scene) => scene.name)).toEqual([
      'Overview',
      'Onboarding',
      'Pricing',
    ]);
    expect(provenance.scenes.map((scene) => scene.route)).toEqual(['/', '/onboarding', '/pricing']);
    const onboarding = provenance.scenes[1]!;
    expect(onboarding.actions).toEqual(['navigate', 'type', 'click']);
    expect(onboarding.stepIds).toEqual(['step-003', 'step-004', 'step-005']);
    expect(onboarding.targets).toEqual([
      { strategy: 'role', role: 'textbox', name: 'Workspace name' },
      { strategy: 'role', role: 'button', name: 'Continue' },
    ]);
    expect(onboarding.startMs).toBe(1000);
    expect(onboarding.endMs).toBe(2500);
    expect(onboarding.startFrame).toBeLessThanOrEqual(onboarding.endFrame);
    expect(onboarding.frameCount).toBeGreaterThan(0);
    expect(onboarding.stateFingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(onboarding.layoutSignature).toBe(layoutSignature(initialDiscovery.pages[1]!));
    expect(onboarding.camera.motions).toHaveLength(3);
    expect(onboarding.presentationDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(provenance.scenes[2]!.targets).toEqual([
      { strategy: 'role', role: 'button', name: 'Compare plans' },
    ]);
    expect(parseSceneProvenanceDocument(JSON.parse(JSON.stringify(provenance))).ok).toBe(true);
  });

  it('rejects unsupported versions and malformed documents defensively', () => {
    const provenance = provenanceFor();
    expect(parseSceneProvenanceDocument({ ...provenance, version: 2 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('unsupported provenance version'),
    });
    expect(parseSceneProvenanceDocument({ ...provenance, scenes: 'nope' })).toMatchObject({
      ok: false,
    });
    expect(
      parseSceneProvenanceDocument({
        ...provenance,
        scenes: [{ ...provenance.scenes[0], targets: [{ strategy: 'role', role: 'button' }] }],
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('scene validity assessment', () => {
  it('marks all scenes current and reusable when route, targets and recorded fingerprints match', () => {
    const provenance = provenanceFor();
    const report = assessProject(project, {
      provenance,
      freshDiscovery: cloneDiscovery(),
      applicationVersion: '1.4.0',
      generatedAt: '2026-12-26T12:00:00.000Z',
    });
    expect(report.provenance).toMatchObject({ found: true, version: 1, runId: 'run-demo' });
    expect(report.application.checked).toBe(true);
    expect(report.application.versionMatches).toBe(true);
    expect(report.presentationOnlyChanges).toEqual([]);
    expect(report.scenes.map((scene) => scene.status)).toEqual(['current', 'current', 'current']);
    expect(report.scenes.every((scene) => scene.reusable)).toBe(true);
    expect(report.summary).toMatchObject({
      totalScenes: 3,
      current: 3,
      reusableScenes: 3,
      nonReusableScenes: 0,
      recaptureRequiredScenes: 0,
      reviewRequiredScenes: 0,
      requiresRenderScenes: 0,
    });
    expect(report.summary.reuseRatio).toBeGreaterThan(0.9);
    expect(report.scenes[1]!.capture).toMatchObject({
      runId: 'run-demo',
      videoFile: 'demo.mp4',
      startMs: 1000,
      endMs: 2500,
    });
  });

  it('classifies presentation overlays and camera changes as current with re-render only', () => {
    const provenance = provenanceFor();
    const withOverlay: JourneyProject = {
      ...project,
      presentation: {
        ...project.presentation,
        elements: [{ id: 'title-1', kind: 'title', text: 'Acme tour' }],
      },
      steps: project.steps.map((step) =>
        step.id === 'step-007' ? { ...step, motion: { zoom: 1.2 } } : step,
      ),
    };
    const report = assessProject(withOverlay, {
      provenance,
      freshDiscovery: cloneDiscovery(),
    });
    expect(report.presentationOnlyChanges).toEqual(['elements']);
    expect(report.scenes.map((scene) => scene.status)).toEqual(['current', 'current', 'current']);
    expect(report.scenes.map((scene) => scene.reusable)).toEqual([true, true, true]);
    expect(report.scenes.map((scene) => scene.requiresRender)).toEqual([true, true, true]);
    expect(report.scenes[2]!.cameraChanged).toBe(true);
    expect(report.summary.requiresRenderScenes).toBe(3);
    expect(report.scenes[2]!.reasons.some((reason) => reason.includes('recorded video'))).toBe(
      false,
    );
  });

  it('flags changed target as requires_recapture and a likely rename as requires_review for one scene only', () => {
    const provenance = provenanceFor();
    const removed = cloneDiscovery();
    const removedPage = removed.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    removedPage.elements = removedPage.elements.filter((entry) => entry.name !== 'Continue');

    const changed = cloneDiscovery();
    const changedPage = changed.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    changedPage.elements = changedPage.elements.map((entry) =>
      entry.name === 'Continue' ? { ...entry, name: 'Proceed' } : entry,
    );

    const removedReport = assessProject(project, { provenance, freshDiscovery: removed });
    expect(removedReport.scenes.map((scene) => scene.status)).toEqual([
      'current',
      'requires_recapture',
      'current',
    ]);
    expect(
      removedReport.scenes[1]!.reasons.some((reason) =>
        reason.includes('"Continue" is no longer present'),
      ),
    ).toBe(true);

    const changedReport = assessProject(project, { provenance, freshDiscovery: changed });
    expect(changedReport.scenes[1]!.status).toBe('requires_recapture');
    expect(changedReport.scenes[0]!.status).toBe('current');
    expect(changedReport.summary.recaptureRequiredScenes).toBe(1);
    expect(changedReport.summary.estimatedRecaptureMs).toBeGreaterThan(0);
    expect(changedReport.summary.estimatedRecaptureMs).toBeLessThan(
      changedReport.summary.fullRecaptureMs,
    );

    const rename = cloneDiscovery();
    const renamePage = rename.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    renamePage.elements = renamePage.elements.map((entry) =>
      entry.name === 'Continue' ? { ...entry, name: 'Continue setup' } : entry,
    );
    const renameReport = assessProject(project, { provenance, freshDiscovery: rename });
    expect(renameReport.scenes[1]!.status).toBe('requires_review');
    expect(
      renameReport.scenes[1]!.reasons.some((reason) => reason.includes('possible renamed control')),
    ).toBe(true);
    expect(renameReport.scenes[0]!.reusable).toBe(true);
  });

  it('classifies changed and removed routes conservatively', () => {
    const provenance = provenanceFor();
    const removed = cloneDiscovery();
    removed.pages = removed.pages.filter((entry) => !entry.url.endsWith('/pricing'));
    const removedReport = assessProject(project, { provenance, freshDiscovery: removed });
    expect(removedReport.scenes.map((scene) => scene.status)).toEqual([
      'current',
      'current',
      'requires_recapture',
    ]);
    expect(
      removedReport.scenes[2]!.reasons.some((reason) =>
        reason.includes('/pricing is no longer present'),
      ),
    ).toBe(true);

    const moved = cloneDiscovery();
    const pricing = moved.pages.find((entry) => entry.url.endsWith('/pricing'))!;
    pricing.url = `${base}/plans`;
    const movedReport = assessProject(project, { provenance, freshDiscovery: moved });
    expect(movedReport.scenes[2]!.status).toBe('requires_review');
    expect(
      movedReport.scenes[2]!.reasons.some((reason) =>
        reason.includes('scene controls were found at /plans'),
      ),
    ).toBe(true);

    const partial = cloneDiscovery();
    partial.pages = partial.pages.filter((entry) => !entry.url.endsWith('/pricing'));
    const diagnostics: DiscoveryDiagnostics = {
      elapsedMs: 100,
      pagesVisited: 2,
      pagesSkipped: 0,
      linksDiscovered: 1,
      linksQueued: 0,
      linksFiltered: 0,
      stopReason: 'page-limit',
      inaccessible: { viewsWithoutControl: 0, hiddenElementsWithoutPrerequisite: 0 },
      unsupportedInteractions: [],
    };
    const partialReport = assessProject(project, {
      provenance,
      freshDiscovery: { ...partial, diagnostics },
    });
    expect(partialReport.scenes[2]!.status).toBe('unknown');
    expect(
      partialReport.scenes[2]!.reasons.some((reason) => reason.includes('bounded discovery')),
    ).toBe(true);
  });

  it('marks changed content or application state as potentially_stale without hiding current scenes', () => {
    const provenance = provenanceFor();
    const contentChanged = cloneDiscovery();
    const onboarding = contentChanged.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    onboarding.title = 'Team setup';
    onboarding.headings = ['Build your team'];
    onboarding.headingDetails = [{ text: 'Build your team', level: 1, top: 40 }];
    const contentReport = assessProject(project, { provenance, freshDiscovery: contentChanged });
    expect(contentReport.scenes.map((scene) => scene.status)).toEqual([
      'current',
      'potentially_stale',
      'current',
    ]);
    expect(contentReport.scenes[1]!.reusable).toBe(false);
    expect(contentReport.scenes[1]!.reviewRequired).toBe(true);
    expect(contentReport.scenes[0]!.reusable).toBe(true);
    expect(
      contentReport.scenes[1]!.reasons.some((reason) => reason.includes('fingerprint changed')),
    ).toBe(true);

    const stateChanged = cloneDiscovery();
    const statePage = stateChanged.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    statePage.views = [
      {
        id: 'dialog-1',
        name: 'Survey',
        kind: 'dialog',
        control: null,
        active: true,
        elements: [],
      },
    ];
    const stateReport = assessProject(project, { provenance, freshDiscovery: stateChanged });
    expect(stateReport.scenes[1]!.status).toBe('potentially_stale');
    expect(
      stateReport.scenes[0]!.reasons.some((reason) => reason.includes('fingerprint changed')),
    ).toBe(false);
  });

  it('classifies a changed prerequisite as requires_review', () => {
    const provenance = provenanceFor();
    const fresh = cloneDiscovery();
    const pageEntry = fresh.pages.find((entry) => entry.url.endsWith('/onboarding'))!;
    pageEntry.elements = pageEntry.elements.map((entry) =>
      entry.name === 'Continue'
        ? {
            ...entry,
            requires: { role: 'button', name: 'Accept terms' },
            requiresChain: [{ role: 'button', name: 'Accept terms' }],
          }
        : entry,
    );
    const report = assessProject(project, { provenance, freshDiscovery: fresh });
    expect(report.scenes[1]!.status).toBe('requires_review');
    expect(
      report.scenes[1]!.reasons.some((reason) => reason.includes('now requires prerequisite')),
    ).toBe(true);
    expect(report.scenes[0]!.status).toBe('current');
  });

  it('classifies changed project scene steps as requires_recapture, changed origin as invalidated and version mismatch as review', () => {
    const provenance = provenanceFor();
    const changedProject: JourneyProject = {
      ...project,
      steps: project.steps.map((step) =>
        step.id === 'step-005'
          ? {
              ...step,
              action: 'click' as const,
              target: { strategy: 'role' as const, role: 'button', name: 'Next' },
            }
          : step,
      ),
    };
    const report = assessProject(changedProject, {
      provenance,
      freshDiscovery: cloneDiscovery(),
    });
    expect(report.scenes[1]!.status).toBe('requires_recapture');
    expect(report.scenes[1]!.reasons.some((reason) => reason.includes('project scene steps'))).toBe(
      true,
    );
    expect(report.scenes[0]!.status).toBe('current');

    const movedOrigin: JourneyProject = {
      ...project,
      target: { url: 'http://localhost:4999' },
    };
    const originReport = assessProject(movedOrigin, {
      provenance,
      freshDiscovery: cloneDiscovery(),
    });
    expect(originReport.scenes.every((scene) => scene.status === 'invalidated')).toBe(true);

    const versionReport = assessProject(project, {
      provenance,
      freshDiscovery: cloneDiscovery(),
      applicationVersion: '2.0.0',
    });
    expect(versionReport.scenes.every((scene) => scene.status === 'requires_review')).toBe(true);
    expect(versionReport.application.versionMatches).toBe(false);
  });

  it('marks provenance without a recorded fingerprint as potentially_stale', () => {
    const provenance = provenanceFor(project, { withSnapshots: false });
    expect(provenance.scenes.every((scene) => scene.stateFingerprint === null)).toBe(true);
    const report = assessProject(project, {
      provenance,
      freshDiscovery: cloneDiscovery(),
    });
    expect(report.scenes.every((scene) => scene.status === 'potentially_stale')).toBe(true);
    expect(
      report.scenes[0]!.reasons.some((reason) =>
        reason.includes('no structural fingerprint was recorded'),
      ),
    ).toBe(true);
  });

  it('handles missing provenance, no live check, legacy unlabelled projects and capture dependency tampering', () => {
    const missingDir = mkdtempSync(join(tmpdir(), 'journey-assess-missing-'));
    try {
      const missing = assessProject(project, {
        runDir: missingDir,
        freshDiscovery: cloneDiscovery(),
      });
      expect(missing.provenance.found).toBe(false);
      expect(missing.provenance.error).toContain('missing provenance.json');
      expect(missing.scenes.map((scene) => scene.status)).toEqual([
        'unknown',
        'unknown',
        'unknown',
      ]);

      const noLive = assessProject(project, {
        provenance: provenanceFor(),
        noLiveReason: 'live application check skipped (--no-live)',
      });
      expect(noLive.application.checked).toBe(false);
      expect(noLive.application.error).toBe('live application check skipped (--no-live)');
      expect(noLive.scenes.map((scene) => scene.status)).toEqual(['unknown', 'unknown', 'unknown']);
      expect(noLive.scenes[0]!.reviewRequired).toBe(true);

      const legacyProject: JourneyProject = {
        ...project,
        steps: project.steps.map(({ scene: _scene, ...step }) => step),
      };
      const legacyProvenance = provenanceFor(legacyProject);
      expect(legacyProvenance.scenes).toHaveLength(1);
      expect(legacyProvenance.scenes[0]!.name).toBe('Scene 1');
      expect(legacyProvenance.scenes[0]!.routes).toEqual(
        expect.arrayContaining(['/', '/onboarding', '/pricing']),
      );
      const legacyReport = assessProject(legacyProject, {
        provenance: legacyProvenance,
        freshDiscovery: cloneDiscovery(),
      });
      expect(legacyReport.scenes).toHaveLength(1);
      expect(legacyReport.scenes[0]!.status).toBe('current');
    } finally {
      rmSync(missingDir, { recursive: true, force: true });
    }
  });

  it('verifies capture artifacts read-only and preserves the run directory byte-for-byte', () => {
    const provenance = provenanceFor();
    const dir = runDirFor(provenance);
    try {
      const before = readFileSync(join(dir, PROVENANCE_FILE));
      const timelineBefore = readFileSync(join(dir, 'timeline.json'));
      const framesBefore = readFileSync(join(dir, 'frames.json'));
      const report = assessProject(project, {
        runDir: dir,
        freshDiscovery: cloneDiscovery(),
      });
      expect(report.captureDependencies).toMatchObject({
        checked: true,
        ok: true,
        timelineDigestVerified: true,
        framesManifestDigestVerified: true,
        videoPresent: true,
      });
      expect(report.scenes.every((scene) => scene.status === 'current')).toBe(true);
      expect(readFileSync(join(dir, PROVENANCE_FILE)).equals(before)).toBe(true);
      expect(readFileSync(join(dir, 'timeline.json')).equals(timelineBefore)).toBe(true);
      expect(readFileSync(join(dir, 'frames.json')).equals(framesBefore)).toBe(true);

      writeFileSync(join(dir, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n\n`);
      const tampered = assessProject(project, {
        runDir: dir,
        freshDiscovery: cloneDiscovery(),
      });
      expect(tampered.captureDependencies.ok).toBe(false);
      expect(tampered.scenes.every((scene) => scene.status === 'invalidated')).toBe(true);
      expect(
        tampered.scenes[0]!.reasons.some((reason) => reason.includes('timeline.json digest')),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marks a missing recorded video as re-render required instead of invalidating reusable captures', () => {
    const provenance = provenanceFor();
    const dir = runDirFor(provenance, false);
    try {
      const report = assessProject(project, {
        runDir: dir,
        freshDiscovery: cloneDiscovery(),
      });
      expect(report.captureDependencies.ok).toBe(true);
      expect(report.captureDependencies.videoPresent).toBe(false);
      expect(report.scenes.every((scene) => scene.status === 'current')).toBe(true);
      expect(report.scenes.every((scene) => scene.requiresRender)).toBe(true);
      expect(
        report.scenes[0]!.reasons.some((reason) => reason.includes('recorded video is missing')),
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports provenance scenes that are no longer in the project', () => {
    const provenance = provenanceFor();
    const shorter: JourneyProject = {
      ...project,
      steps: project.steps.filter((step) => step.scene !== 'Pricing'),
    };
    const report = assessProject(shorter, {
      provenance,
      freshDiscovery: cloneDiscovery(),
    });
    expect(report.provenanceScenesNotInProject).toEqual(['Pricing']);
    expect(report.scenes.map((scene) => scene.name)).toEqual(['Overview', 'Onboarding']);
  });
});

describe('provenance artifact contract', () => {
  it('keeps provenance in an additive sidecar instead of the project schema', () => {
    expect(PROVENANCE_FILE).toBe('provenance.json');
    expect(Object.keys(project)).not.toContain('provenance');
  });
});
