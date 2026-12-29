import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeParseProject, type JourneyProject } from '@journey/protocol';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type Download, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../../../tests/helpers/fixture-server.js';
import type { HealthCapabilities } from '../shared/types.js';
import { createStudioServer } from './app.js';

/**
 * Browser-level Studio qualification of the v0.3.0 editing surface: the real
 * built UI, real Chromium pointer and keyboard events, real drag and drop.
 * State-level unit tests stay in the component/lib suites; this file only
 * asserts what a person can actually do in the browser.
 */
const uiDir = fileURLToPath(new URL('../dist', import.meta.url));
const hasUi = existsSync(join(uiDir, 'index.html'));
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

// This suite qualifies browser editing and planning interactions, not the
// host's tool probe. Declaring the capabilities ready keeps the start-screen
// flow deterministic on runners where, for example, FFmpeg is not installed;
// missing-tool behavior is covered in ui-start-screen.test.ts and app tests.
const readyCapabilities: HealthCapabilities = {
  recording: {
    ready: true,
    detail: 'Playwright Chromium is installed.',
    hint: 'No action needed.',
  },
  export: {
    ready: true,
    detail: 'FFmpeg and ffprobe are available.',
    hint: 'No action needed.',
  },
};

function poll<T>(read: () => T | Promise<T>, timeout = 10_000) {
  return expect.poll(read, { timeout });
}

const appUrl = 'http://127.0.0.1:9/';
const project: JourneyProject = {
  schemaVersion: 1,
  name: 'Interaction project',
  target: { url: appUrl },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: appUrl, scene: 'Opening' },
    {
      id: 'step-002',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Open filters' },
      scene: 'Opening',
    },
    {
      id: 'step-003',
      action: 'scroll',
      target: { strategy: 'heading', name: 'Activity' },
      scene: 'Activity',
    },
    {
      id: 'step-004',
      action: 'type',
      target: { strategy: 'label', name: 'Invite email' },
      text: 'demo@example.com',
      scene: 'Members',
    },
    { id: 'step-005', action: 'wait', durationMs: 500, scene: 'Members' },
  ],
};

// A real 1x1 PNG used by both logo tests: upload, profile persistence and save/reopen.
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC',
  'base64',
);
const LOGO_PNG_URL = `data:image/png;base64,${LOGO_PNG.toString('base64')}`;

// A silent skip would report a passing browser qualification with nothing
// executed; the browser project must be run after a build.
describe('Studio UI interaction preconditions', () => {
  it('has a built Studio UI', () => {
    expect(hasUi, 'Run pnpm build before pnpm test:browser').toBe(true);
  });
});

describe.skipIf(!hasUi)('Studio UI interactions', () => {
  let app: FastifyInstance;
  let browser: Browser;
  let page: Page;
  let baseUrl: string;
  let directory: string;
  let fixture: Awaited<ReturnType<typeof startFixtureServer>>;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-interactions-'));
    fixture = await startFixtureServer();
    app = await createStudioServer({
      port: 0,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir,
      healthCapabilities: readyCapabilities,
    });
    baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    await closeServer(fixture.server);
    rmSync(directory, { recursive: true, force: true });
  }, 120_000);

  const importProject = async (input: JourneyProject = project): Promise<void> => {
    const file = join(directory, `import-${Date.now()}.journey.json`);
    writeFileSync(file, JSON.stringify(input));
    await page.goto(baseUrl);
    await page.locator('input[type=file]').setInputFiles(file);
    await poll(() => page.getByLabel('Project name').inputValue()).toBe(input.name);
  };

  const rows = () => page.locator('ol li[data-step]');
  const rowTexts = async (): Promise<string[]> => (await rows().allInnerTexts()).map(normalize);
  const timelineBlocks = () => page.getByRole('button', { name: /^Step \d+:/ });

  const readDownload = async (download: Download): Promise<JourneyProject> => {
    const path = await download.path();
    const parsed = safeParseProject(JSON.parse(readFileSync(path!, 'utf8')));
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    return (parsed as { data: JourneyProject }).data;
  };

  it('reorders steps by drag and by keyboard, with undo and redo', async () => {
    await importProject();
    const before = await rowTexts();
    expect(before).toHaveLength(5);

    // Native HTML5 drag: step 1 dropped onto step 3.
    await rows().nth(0).dragTo(rows().nth(2));
    await poll(async () => (await rowTexts())[0]).toContain('click');

    // Keyboard alternative: select the moved row and Alt+ArrowUp once.
    await page.getByLabel('Select step 3').check();
    await page.getByLabel('Select step 3').press('Alt+ArrowUp');
    await poll(async () => (await rowTexts())[1]).toContain('scroll');

    // One undo entry per operation: two undos restore the original order.
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(async () => (await rowTexts()).join('|')).toBe(before.join('|'));

    await page.getByRole('button', { name: 'Redo' }).click();
    await poll(async () => (await rowTexts())[1]).toContain('navigate');
    await page.getByRole('button', { name: 'Redo' }).click();
    await poll(async () => (await rowTexts())[1]).toContain('scroll');
  }, 120_000);

  it('selects ranges, moves, duplicates, removes and edits groups as single undo entries', async () => {
    await importProject();
    const original = await rowTexts();

    // Anchor at 1, shift-click 3: a range selection. Wait for the anchor
    // state to commit first, as a person would between the two clicks.
    await page.getByLabel('Select step 1').check();
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).innerText()).toContain(
      '1 selected',
    );
    await page.getByLabel('Select step 3').click({ modifiers: ['Shift'] });
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).innerText()).toContain(
      '3 selected',
    );

    // Group hold and scene assignment apply to every selected step.
    await page.getByLabel('Motion hold for selected steps').fill('1200');
    await page.getByLabel('Motion hold for selected steps').press('Enter');
    await page.getByLabel('Scene for selected steps').fill('Grouped');
    await page.getByLabel('Scene for selected steps').press('Enter');
    // Scenes render as headers, not inside the step rows.
    await poll(() => page.getByRole('button', { name: 'Grouped', exact: true }).count()).toBe(1);

    // Group duplication inserts after the selection and selects the copies.
    await page.getByRole('button', { name: 'Duplicate selected steps' }).click();
    await poll(async () => await rows().count()).toBe(8);
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).innerText()).toContain(
      '3 selected',
    );

    // Group removal, then undo twice (scene+hold were two entries, dup one).
    await page.getByRole('button', { name: 'Remove selected steps' }).click();
    await poll(async () => await rows().count()).toBe(5);
    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(async () => await rows().count()).toBe(8);

    // A selection edit followed by an ordinary edit clears the selection.
    await page.getByLabel('Select step 1').check();
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Move step 2 up' }).click();
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).count()).toBe(0);

    // Clear selection explicitly.
    await page.getByLabel('Select step 2').check();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).count()).toBe(0);

    expect(original.length).toBe(5);
  }, 120_000);

  it('duplicates and removes a scene as a group', async () => {
    await importProject();
    await page.getByRole('button', { name: 'Select scene Activity' }).click();
    await poll(() => page.getByRole('toolbar', { name: 'Selected steps' }).innerText()).toContain(
      '1 selected',
    );
    await page.getByRole('button', { name: 'Duplicate scene Activity' }).click();
    await poll(async () => await rows().count()).toBe(6);
    await page.getByRole('button', { name: 'Clear scene Activity' }).click();
    await poll(() => page.getByRole('button', { name: 'Clear scene Activity' }).count()).toBe(0);
  }, 120_000);

  it('edits the timeline: zoom, scrub, play, keyframe drag, snap and keyboard', async () => {
    await importProject();

    // Zoom is bounded and visible.
    await page.getByRole('button', { name: 'Zoom timeline in' }).click();
    await poll(() => page.getByText('1.5×').count()).toBe(1);
    await page.getByRole('button', { name: 'Zoom timeline out' }).click();
    await poll(() => page.getByText('1×').count()).toBe(1);

    // Selecting a block updates the inspector and the step selection.
    await timelineBlocks().nth(1).click();
    await poll(() => page.getByText(/Selected step 2:/).count()).toBe(1);

    // Scrub with the range input, then play until the clock advances and pause.
    await page.getByLabel('Timeline position').fill('800');
    await poll(() => page.getByLabel('Timeline position').inputValue()).toBe('800');
    await page.getByRole('button', { name: 'Play timeline' }).click();
    await poll(async () =>
      Number(await page.getByLabel('Timeline position').inputValue()),
    ).toBeGreaterThan(800);
    await page.getByRole('button', { name: 'Pause timeline' }).click();

    // Add a keyframe from the inspector (its disclosure starts closed), then
    // drag it left and check snapping.
    await page
      .getByRole('region', { name: 'Timeline' })
      .locator('summary', { hasText: 'Motion keyframes' })
      .click();
    await page
      .getByRole('region', { name: 'Timeline' })
      .getByRole('button', { name: '+ Keyframe' })
      .click();
    const marker = page.getByRole('button', { name: /^Keyframe 1 of step 2 at / });
    await poll(async () => await marker.count()).toBe(1);
    const box = (await marker.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 17, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const dragged = await marker.getAttribute('aria-label');
    const draggedMs = Number(/at (\d+) ms/.exec(dragged ?? '')?.[1]);
    // Compute the expected snapped time from the measured track, the displayed
    // total and the step span instead of hardcoding a magic number.
    const trackWidth = (await page.getByRole('group', { name: /^Step timeline/ }).boundingBox())!
      .width;
    const clock = await page.getByText(/\d+:\d\d\.\d \/ \d+:\d\d\.\d/).innerText();
    const [, minutes, seconds] = /\/ (\d+):(\d+\.\d)/.exec(clock)!;
    const totalMs = (Number(minutes) * 60 + Number(seconds)) * 1000;
    const span = Number(await page.getByLabel('Selected step hold in milliseconds').inputValue());
    const deltaPx = -(box.width / 2 + 17);
    const expected = Math.min(
      span,
      Math.max(0, Math.round((200 + (deltaPx / trackWidth) * totalMs) / 50) * 50),
    );
    expect(draggedMs % 50).toBe(0);
    expect(Math.abs(draggedMs - expected)).toBeLessThanOrEqual(50);

    // Keyboard nudge and delete are the same contract without a pointer.
    await marker.focus();
    await marker.press('ArrowRight');
    await poll(async () => marker.getAttribute('aria-label')).toContain(`at ${draggedMs + 50} ms`);
    await marker.press('Delete');
    await poll(async () => marker.count()).toBe(0);

    // Hold editing is reflected in the step list and the timeline.
    await page.getByLabel('Selected step hold in milliseconds').fill('1500');
    await poll(async () => page.getByLabel('Selected step hold in milliseconds').inputValue()).toBe(
      '1500',
    );
  }, 120_000);

  it('navigates the timeline track from the keyboard', async () => {
    await importProject();
    const track = page.getByRole('group', { name: /^Step timeline/ });
    await track.focus();
    await track.press('End');
    await poll(() => page.getByText(/Selected step 5:/).count()).toBe(1);
    await track.press('Home');
    await poll(() => page.getByText(/Selected step 1:/).count()).toBe(1);
    await track.press('ArrowRight');
    await poll(() => page.getByText(/Selected step 2:/).count()).toBe(1);
    await track.press('+');
    const hold = Number(await page.getByLabel('Selected step hold in milliseconds').inputValue());
    expect(hold).toBeGreaterThan(0);
  }, 120_000);

  it('adds, edits, layers, templates and removes presentation elements, with undo', async () => {
    await importProject();
    await page.getByLabel('New element kind').selectOption({ label: 'Callout' });
    await page.getByRole('button', { name: 'Add element' }).click();
    await poll(() => page.getByText('Presentation elements (1)').count()).toBe(1);

    await page.getByLabel('Element 1 text').fill('Check this out');
    await page.getByLabel('Element 1 start').fill('500');
    await page.getByLabel('Element 1 duration').fill('2000');
    await page.getByLabel('Element 1 layer').fill('4');
    await page.getByLabel('Element 1 X').fill('0.25');
    await page.getByLabel('Element 1 Y').fill('0.75');
    await page.getByLabel('Element 1 region x').fill('120');
    await page.getByLabel('Element 1 region width').fill('640');

    // A template adds title/end/caption overlays in one action.
    await page.getByLabel('Presentation template').selectOption({ index: 0 });
    await page.getByRole('button', { name: 'Apply template' }).click();
    await poll(
      async () => await page.getByText(/Presentation elements \(\d+\)/).innerText(),
    ).not.toContain('(1)');
    const countAfterTemplate = await page.getByText(/Presentation elements \(\d+\)/).innerText();

    // Branding is part of the same validated project state.
    await page.getByLabel('Brand name').fill('Journey Labs');
    await page.getByLabel('Logo text').fill('JL');
    await page.getByLabel('Logo position').selectOption('bottom-left');

    // Undo the branding, then redo it.
    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(() => page.getByLabel('Logo position').inputValue()).toBe('top-right');
    await page.getByRole('button', { name: 'Redo' }).click();
    await poll(() => page.getByLabel('Logo position').inputValue()).toBe('bottom-left');

    // Removing an element is undoable too.
    await page.getByRole('button', { name: 'Remove element 1' }).click();
    await poll(() => page.getByText('Presentation elements (1)').count()).toBe(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await poll(async () => page.getByText(countAfterTemplate).count()).toBeGreaterThan(0);
  }, 120_000);

  it('saves and reapplies a local brand profile with rights and contrast warnings', async () => {
    await importProject();
    await page.getByLabel('Brand name').fill('Atlas');

    // Without the rights declaration the profile is refused with clear advice.
    await page.getByRole('button', { name: 'Save brand profile' }).click();
    await poll(() =>
      page
        .getByRole('status')
        .filter({ hasText: /Confirm that you have/ })
        .count(),
    ).toBe(1);

    // SVG and truncated PNG uploads are refused before they reach the project.
    await page.getByLabel('Logo image').setInputFiles({
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    await poll(() => page.getByText('Choose a PNG, JPEG or WebP image.').count()).toBe(1);
    expect(await page.locator('img[alt="Brand logo preview"]').count()).toBe(0);
    await page.getByLabel('Logo image').setInputFiles({
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: LOGO_PNG.subarray(0, 20),
    });
    await poll(() => page.getByText(/complete PNG, JPEG or WebP file/).count()).toBe(1);
    expect(await page.locator('img[alt="Brand logo preview"]').count()).toBe(0);

    // A generic file MIME type still works because the bytes decide the format.
    await page.getByLabel('Logo image').setInputFiles({
      name: 'logo.png',
      mimeType: 'application/octet-stream',
      buffer: LOGO_PNG,
    });
    await poll(() => page.getByText('Added 1x1 logo image.').count()).toBe(1);
    await poll(() => page.locator('img[alt="Brand logo preview"]').count()).toBe(1);

    await page.getByLabel('Brand rights holder').fill('Atlas Studio');
    await page.getByLabel('Confirm brand rights').check();
    await page.getByRole('button', { name: 'Save brand profile' }).click();
    // The default accent has low contrast on the light stage: save works with a warning.
    await poll(() => page.getByText(/Saved with warnings:/).count()).toBe(1);

    await page.getByLabel('Brand name').fill('Changed');
    await page.getByRole('button', { name: 'Remove logo image' }).click();
    await poll(() => page.locator('img[alt="Brand logo preview"]').count()).toBe(0);
    await page.getByRole('button', { name: 'Apply saved brand' }).click();
    await poll(() => page.getByLabel('Brand name').inputValue()).toBe('Atlas');
    expect(await page.getByLabel('Brand rights holder').inputValue()).toBe('Atlas Studio');
    await poll(() => page.locator('img[alt="Brand logo preview"]').count()).toBe(1);

    // The profile survives a reload, restores the rights fields and image, and can be removed.
    await page.reload();
    await importProject();
    await poll(() => page.getByRole('button', { name: 'Apply saved brand' }).isEnabled()).toBe(
      true,
    );
    expect(await page.getByLabel('Brand rights holder').inputValue()).toBe('Atlas Studio');
    expect(await page.getByLabel('Confirm brand rights').isChecked()).toBe(true);
    await page.getByRole('button', { name: 'Apply saved brand' }).click();
    await poll(() => page.getByLabel('Brand name').inputValue()).toBe('Atlas');
    await poll(() => page.locator('img[alt="Brand logo preview"]').count()).toBe(1);
    expect(await page.locator('img[alt="Brand logo preview"]').getAttribute('src')).toBe(
      LOGO_PNG_URL,
    );
    await page.getByRole('button', { name: 'Remove saved brand' }).click();
    await poll(() => page.getByRole('button', { name: 'Apply saved brand' }).isDisabled()).toBe(
      true,
    );
  }, 120_000);

  it('persists a complex edit through save and reopen, and exports a valid project', async () => {
    await importProject();
    // A realistic mixed sequence: reorder, group scene, hold, keyframe, element.
    await page.getByRole('button', { name: 'Move step 2 down' }).click();
    await page.getByLabel('Select step 1').check();
    await page.getByLabel('Select step 3').click({ modifiers: ['Shift'] });
    await page.getByLabel('Scene for selected steps').fill('Merged');
    await page.getByLabel('Scene for selected steps').press('Enter');
    await page.getByLabel('Motion hold for selected steps').fill('900');
    await page.getByLabel('Motion hold for selected steps').press('Enter');
    await timelineBlocks().nth(0).click();
    await page
      .getByRole('region', { name: 'Timeline' })
      .locator('summary', { hasText: 'Motion keyframes' })
      .click();
    await page
      .getByRole('region', { name: 'Timeline' })
      .getByRole('button', { name: '+ Keyframe' })
      .click();
    await page.getByLabel('New element kind').selectOption({ label: 'Title card' });
    await page.getByRole('button', { name: 'Add element' }).click();
    await page.getByLabel('Element 1 text').fill('A complex edit');
    await page.getByLabel('Brand name').fill('Studio');

    await page.getByRole('button', { name: 'Save project' }).click();
    await poll(() => page.getByText('Interaction project').count()).toBeGreaterThan(0);

    await page.reload();
    await page.getByRole('button', { name: 'Open' }).click();
    await poll(() => page.getByLabel('Project name').inputValue()).toBe('Interaction project');
    await poll(() => page.getByLabel('Brand name').inputValue()).toBe('Studio');
    await poll(() => page.getByText('Presentation elements (1)').count()).toBe(1);
    await poll(() => page.getByRole('button', { name: 'Merged', exact: true }).count()).toBe(1);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const exported = await readDownload(await download);
    expect(exported.presentation.brand?.name).toBe('Studio');
    expect(exported.presentation.elements).toHaveLength(1);
    expect(exported.steps.some((step) => step.motion?.keyframes?.length)).toBe(true);
    expect(exported.steps.filter((step) => step.scene === 'Merged')).toHaveLength(3);
    expect(exported.steps.filter((step) => step.motion?.durationMs === 900).length).toBeGreaterThan(
      0,
    );
  }, 120_000);

  it('saves an uploaded logo image and restores it after reopening the project', async () => {
    const projectName = 'Logo save project';
    await importProject({ ...project, name: projectName });

    await page.getByLabel('Logo image').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: LOGO_PNG,
    });
    await poll(() => page.getByText('Added 1x1 logo image.').count()).toBe(1);
    await page.getByLabel('Brand name').fill('Atlas');
    await page.getByLabel('Logo position').selectOption('bottom-left');
    await poll(() => page.locator('img[alt="Brand logo preview"]').getAttribute('src')).toBe(
      LOGO_PNG_URL,
    );

    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/projects') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Save project' }).click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.ok()).toBe(true);
    const saved = (await saveResponse.json()) as { id: string; name: string };
    expect(saved.name).toBe(projectName);
    await poll(() => page.getByRole('button', { name: 'Update saved project' }).count()).toBe(1);

    // The exact data URL must reach disk through the validated save path.
    const stored = JSON.parse(
      readFileSync(join(directory, 'projects', `${saved.id}.journey.json`), 'utf8'),
    ) as { project: JourneyProject };
    expect(stored.project.presentation.brand).toEqual({
      name: 'Atlas',
      logo: { image: LOGO_PNG_URL, position: 'bottom-left' },
    });

    // Reopen from the saved-projects list in a fresh page load.
    await page.reload();
    const savedRow = page.getByRole('listitem').filter({ hasText: projectName });
    await poll(() => savedRow.count()).toBe(1);
    await savedRow.getByRole('button', { name: 'Open' }).click();
    await poll(() => page.getByLabel('Project name').inputValue()).toBe(projectName);
    await poll(() => page.getByLabel('Brand name').inputValue()).toBe('Atlas');
    await poll(() => page.getByLabel('Logo position').inputValue()).toBe('bottom-left');
    await poll(() => page.locator('img[alt="Brand logo preview"]').getAttribute('src')).toBe(
      LOGO_PNG_URL,
    );

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const exported = await readDownload(await download);
    expect(exported.presentation.brand).toEqual({
      name: 'Atlas',
      logo: { image: LOGO_PNG_URL, position: 'bottom-left' },
    });
  }, 120_000);

  it('maps a real application, excludes a control and inserts a grounded step', async () => {
    const target = `${fixture.origin}/stateful/`;
    await importProject({ ...project, target: { url: target } });

    await page.getByRole('button', { name: 'Map application' }).click();
    await poll(() => page.getByText(/pages ·/).count()).toBe(1);
    await poll(() => page.getByText('opening page').count()).toBe(1);

    // Hierarchy: the linked Reports page is a child of the opening page.
    await poll(() => page.getByText('Linked from /stateful/').count()).toBeGreaterThan(0);

    // A prerequisite control is labelled with what it needs.
    await poll(() => page.getByText(/needs /).count()).toBeGreaterThan(0);

    // Excluding a control is real state, and it removes its add-step action.
    await page.getByLabel('Exclude More filters').check();
    await poll(() => page.getByLabel('Exclude More filters').isChecked()).toBe(true);

    // Grounded insertion appends a step and a timeline block together.
    const blocksBefore = await timelineBlocks().count();
    await page
      .getByRole('button', { name: /^Add a .* step for / })
      .first()
      .click();
    await poll(async () => await rows().count()).toBe(6);
    await poll(async () => await timelineBlocks().count()).toBe(blocksBefore + 1);

    // The inserted step is selectable from the timeline (map -> timeline sync).
    await timelineBlocks().last().click();
    await poll(() => page.getByText(/Selected step 6:/).count()).toBe(1);
  }, 120_000);

  it('plans from the start screen URL field, showing planning explanations', async () => {
    const target = `${fixture.origin}/stateful/`;
    await page.goto(baseUrl);
    await page.getByLabel('Application URL', { exact: true }).fill(target);
    await page.getByRole('button', { name: 'Record URL' }).click();
    // The job panel reports planning, then the plan replaces the start screen
    // and the automatic recording starts.
    await poll(() => page.getByLabel('Project name').inputValue(), 60_000).toBe(
      '127.0.0.1 demonstration',
    );
    await poll(() => page.getByText(/Planning explanations \(\d+\)/).count()).toBe(1);
    await poll(async () => await rows().count()).toBeGreaterThan(0);
    const cancel = page.getByRole('button', { name: 'Cancel' });
    if ((await cancel.count()) > 0) {
      await cancel.click();
      await poll(
        () => page.getByRole('heading', { name: /Recording · cancelled/ }).count(),
        30_000,
      ).toBe(1);
    }
  }, 180_000);

  it('maps and persists exclusions before planning', async () => {
    const target = `${fixture.origin}/forms/`;
    await page.goto(baseUrl);
    await page.evaluate(() => window.localStorage.clear());
    await page.getByLabel('URL', { exact: true }).fill(target);
    await page.getByRole('button', { name: 'Map application' }).click();
    await poll(() => page.getByText(/pages ·/).count()).toBe(1);

    // Before a project exists the map cannot insert steps, but it can exclude.
    expect(await page.getByRole('button', { name: /^Add a .* step for / }).count()).toBe(0);
    await page.getByLabel('Exclude Email').check();
    await poll(() => page.getByLabel('Exclude Email').isChecked()).toBe(true);

    // A reload restores the saved map and exclusion for the same URL.
    await page.reload();
    await page.getByLabel('URL', { exact: true }).fill(target);
    await poll(() => page.getByText(/pages ·/).count()).toBe(1);
    await poll(() => page.getByLabel('Exclude Email').isChecked()).toBe(true);

    // Removing an exclusion also persists, then restore it for the plan.
    await page.getByLabel('Exclude Email').uncheck();
    await page.reload();
    await page.getByLabel('URL', { exact: true }).fill(target);
    await poll(() => page.getByText(/pages ·/).count()).toBe(1);
    await poll(async () => await page.getByLabel('Exclude Email').isChecked()).toBe(false);
    await page.getByLabel('Exclude Email').check();
    await poll(() => page.getByLabel('Exclude Email').isChecked()).toBe(true);

    // The pre-plan exclusion reaches the planner for the project.
    await page.getByRole('button', { name: 'Discover & plan' }).click();
    await poll(() => page.getByLabel('Project name').inputValue(), 60_000).toBe(
      '127.0.0.1 demonstration',
    );
    const stepTexts = (await page.locator('ol li[data-step]').allInnerTexts()).join('\n');
    expect(stepTexts).not.toContain('Email');
    await page.evaluate(() => window.localStorage.clear());
  }, 180_000);

  it('has named, labelled controls, a sane tab order and visible focus', async () => {
    await importProject();

    const audit = await page.evaluate(() => {
      const visible = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const accessibleName = (element: Element): string => {
        const labelledby = (element.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ');
        const labels = [...((element as HTMLInputElement).labels ?? [])]
          .map((label) => label.textContent ?? '')
          .join(' ');
        return (
          element.getAttribute('aria-label') ||
          labelledby ||
          labels ||
          element.textContent ||
          element.getAttribute('title') ||
          element.getAttribute('placeholder') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim();
      };
      const controls = [
        ...document.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'),
      ].filter(
        (element) =>
          visible(element) &&
          (element as HTMLInputElement).type !== 'hidden' &&
          !element.hasAttribute('disabled'),
      );
      const unnamed = controls
        .filter((element) => accessibleName(element) === '')
        .map((element) => element.outerHTML.slice(0, 120));
      const unlabeled = [...document.querySelectorAll('input, select, textarea')]
        .filter(visible)
        .filter((element) => {
          const input = element as HTMLInputElement;
          return (
            !input.labels?.length &&
            !element.getAttribute('aria-label') &&
            !element.getAttribute('aria-labelledby') &&
            !element.closest('label')
          );
        })
        .map((element) => element.outerHTML.slice(0, 120));
      const positiveTabindex = [...document.querySelectorAll('[tabindex]')].filter(
        (element) => Number(element.getAttribute('tabindex')) > 0,
      ).length;
      return { unnamed, unlabeled, positiveTabindex };
    });
    expect(audit.unnamed).toEqual([]);
    expect(audit.unlabeled).toEqual([]);
    expect(audit.positiveTabindex).toBe(0);

    // Keyboard order is document order, and every stop shows a focus indicator.
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    const stops: Array<{ name: string; indicator: boolean }> = [];
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab');
      stops.push(
        await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          if (!active) return { name: '', indicator: false };
          const style = getComputedStyle(active);
          return {
            name: (
              active.getAttribute('aria-label') ||
              active.textContent ||
              active.getAttribute('placeholder') ||
              active.id ||
              active.tagName
            )
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 60),
            indicator:
              style.outlineStyle !== 'none' ||
              (style.boxShadow !== 'none' && style.boxShadow !== ''),
          };
        }),
      );
    }
    expect(new Set(stops.map((stop) => stop.name)).size).toBeGreaterThanOrEqual(10);
    expect(stops.filter((stop) => !stop.indicator)).toEqual([]);
  }, 120_000);

  it('keeps text contrast, text scaling and responsive layouts usable', async () => {
    await importProject();
    await page.getByLabel('Select step 1').check();
    await page.getByRole('button', { name: 'Add element' }).click();

    // Scope of this audit: visible text over solid backgrounds, using the
    // nearest non-transparent ancestor background composited over the page.
    // Text over images or gradients and inherited opacity are not covered.
    const contrast = await page.evaluate(() => {
      // Tailwind 4 emits oklch(); let the browser's own colour parser turn any
      // CSS colour into sRGB bytes instead of reimplementing colour spaces.
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d')!;
      const cache = new Map<string, [number, number, number, number]>();
      const parse = (value: string): [number, number, number, number] => {
        const cached = cache.get(value);
        if (cached) return cached;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        const result: [number, number, number, number] = [r!, g!, b!, a! / 255];
        cache.set(value, result);
        return result;
      };
      const luminance = ([r, g, b]: [number, number, number, number]): number => {
        const channel = (value: number): number => {
          const scaled = value / 255;
          return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const backgroundOf = (element: Element): [number, number, number, number] => {
        let node: Element | null = element;
        while (node) {
          const [r, g, b, a] = parse(getComputedStyle(node).backgroundColor);
          if (a > 0) return [r, g, b, a];
          node = node.parentElement;
        }
        return [255, 255, 255, 1];
      };
      const failures: string[] = [];
      for (const element of document.querySelectorAll('body *')) {
        const ownText = [...element.childNodes]
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? '')
          .join('')
          .trim();
        if (!ownText) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const style = getComputedStyle(element);
        if (style.visibility === 'hidden' || style.opacity === '0') continue;
        const [fgR, fgG, fgB, fgA] = parse(style.color);
        const [rawR, rawG, rawB, bgA] = backgroundOf(element);
        // Composite the foreground and background over the dark page.
        const over = (value: number, alpha: number, base: number) =>
          value * alpha + base * (1 - alpha);
        const bgR = over(rawR, bgA, 10);
        const bgG = over(rawG, bgA, 10);
        const bgB = over(rawB, bgA, 10);
        const fg = [over(fgR, fgA, bgR), over(fgG, fgA, bgG), over(fgB, fgA, bgB), 1] as const;
        const lighter = Math.max(luminance([...fg]), luminance([bgR, bgG, bgB, 1]));
        const darker = Math.min(luminance([...fg]), luminance([bgR, bgG, bgB, 1]));
        const ratio = (lighter + 0.05) / (darker + 0.05);
        const size = Number.parseFloat(style.fontSize);
        const bold = Number.parseInt(style.fontWeight, 10) >= 700;
        const large = size >= 24 || (bold && size >= 18.66);
        if (ratio < (large ? 3 : 4.5)) {
          failures.push(
            `${ratio.toFixed(2)}:1 ${size}px "${ownText.slice(0, 40)}" ${style.color} on rgb(${Math.round(bgR)},${Math.round(bgG)},${Math.round(bgB)})`,
          );
        }
      }
      return [...new Set(failures)];
    });
    expect(contrast).toEqual([]);

    // 200% text scaling must reflow, not clip.
    await page.evaluate(() => (document.documentElement.style.fontSize = '32px'));
    const scaledOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(scaledOverflow).toBeLessThanOrEqual(0);
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));

    for (const [width, height] of [
      [320, 844],
      [390, 844],
      [768, 1024],
      [1280, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `horizontal overflow at ${width}x${height}`).toBeLessThanOrEqual(0);
    }
  }, 120_000);

  it.skipIf(!hasFfmpeg)(
    'records a short project against a real application and produces a video',
    async () => {
      const target = `${fixture.origin}/landing/`;
      await importProject({
        ...project,
        name: 'Recorded project',
        target: { url: target },
        presentation: { ...project.presentation, width: 1280, height: 720 },
        steps: [
          { id: 'record-001', action: 'navigate', url: target },
          {
            id: 'record-002',
            action: 'click',
            target: { strategy: 'role', role: 'link', name: 'Docs' },
          },
          { id: 'record-003', action: 'wait', durationMs: 300 },
        ],
      });
      await page.getByRole('button', { name: /Record 1280×720/ }).click();
      await poll(() =>
        page.getByText(/Recording|Composing|Saved|completed/i).count(),
      ).toBeGreaterThan(0);
      // The run appears in the runs panel; wait until its video exists and
      // the Play control is enabled before clicking it.
      const play = page.getByRole('button', { name: /^Play run / }).first();
      await poll(() => play.count(), 90_000).toBeGreaterThan(0);
      await poll(() => play.isEnabled(), 90_000).toBe(true);
      await play.click();
      await poll(() => page.locator('video').count()).toBe(1);

      // The run manifest records each local phase separately.
      const runsDir = join(directory, 'runs');
      const recordedTimings = () => {
        for (const id of readdirSync(runsDir)) {
          try {
            const manifest = JSON.parse(readFileSync(join(runsDir, id, 'run.json'), 'utf8')) as {
              status?: string;
              timings?: {
                launchMs?: number;
                captureMs?: number;
                rebuildMs?: number;
                renderMs?: number;
                encodeMs?: number;
                exportMs?: number;
              };
            };
            if (manifest.status === 'completed' && manifest.timings) return manifest.timings;
          } catch {
            // A run directory may still be writing its manifest.
          }
        }
        return null;
      };
      await poll(() => recordedTimings() !== null, 30_000).toBe(true);
      const timings = recordedTimings();
      expect(timings).toBeDefined();
      expect(timings?.launchMs).toBeGreaterThanOrEqual(0);
      expect(timings?.captureMs).toBeGreaterThan(0);
      expect(timings?.rebuildMs).toBeGreaterThanOrEqual(0);
      expect(timings?.renderMs).toBeGreaterThanOrEqual(0);
      expect(timings?.encodeMs).toBeGreaterThanOrEqual(0);
      expect(timings?.exportMs).toBeGreaterThanOrEqual(0);
    },
    180_000,
  );
});

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
