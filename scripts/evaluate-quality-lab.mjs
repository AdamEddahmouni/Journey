/**
 * Durable demonstration quality laboratory evaluator (Sprint 3 B8).
 *
 * Validates the ten-category corpus and attaches evidence from the latest
 * synthetic qualification report. It never invents timings or quality scores:
 * cases whose presentation variant has not been recorded stay marked as
 * not-yet-qualified. Usage:
 *   node scripts/evaluate-quality-lab.mjs [--out path] [--qualification path]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const corpusPath = join(root, 'tests', 'fixtures', 'quality-lab', 'corpus.json');
const qualificationPath = resolve(
  root,
  option('--qualification', 'artifacts/velocity/applications/qualification.json'),
);
const outPath = resolve(root, option('--out', 'artifacts/velocity/quality-lab/report.json'));

const REQUIRED_CATEGORIES = [
  'product-landing-page',
  'dashboard-demonstration',
  'multi-step-onboarding',
  'form-based-workflow',
  'feature-comparison',
  'portrait-social-media-clip',
  'documentation-walkthrough',
  'modal-heavy-application',
  'complex-scrolling-layout',
  'rich-visual-animated-application',
];
const REQUIRED_FIELDS = [
  'id',
  'category',
  'fixtureId',
  'source',
  'applicationVersion',
  'objective',
  'expectedOutcomes',
  'projectSpec',
  'captureSettings',
  'presentationSettings',
  'engineRequirements',
  'evaluationMethod',
  'knownLimitations',
];

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
const problems = [];
if (!Array.isArray(corpus.cases)) problems.push('corpus.cases must be an array');
const cases = Array.isArray(corpus.cases) ? corpus.cases : [];
if (cases.length !== REQUIRED_CATEGORIES.length) {
  problems.push(`expected ${REQUIRED_CATEGORIES.length} cases, found ${cases.length}`);
}
const ids = new Set();
for (const entry of cases) {
  for (const field of REQUIRED_FIELDS) {
    if (entry[field] === undefined || entry[field] === null) {
      problems.push(`${entry.id ?? '(missing id)'}: missing ${field}`);
    }
  }
  if (ids.has(entry.id)) problems.push(`duplicate case id ${entry.id}`);
  ids.add(entry.id);
  if (!existsSync(join(root, entry.source))) problems.push(`${entry.id}: fixture path not found`);
}
const categories = new Set(cases.map((entry) => entry.category));
for (const category of REQUIRED_CATEGORIES) {
  if (!categories.has(category)) problems.push(`missing category ${category}`);
}
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}

const qualification = existsSync(qualificationPath)
  ? JSON.parse(readFileSync(qualificationPath, 'utf8'))
  : null;

function metricSummary(entry) {
  const app = qualification?.applications?.find((item) => item.id === entry.fixtureId);
  if (!app) {
    return { status: 'not-yet-qualified', note: 'No matching synthetic qualification record.' };
  }
  const chromium = app.engines?.chromium ?? {};
  const record = chromium.record ?? chromium.recording ?? null;
  const plan = chromium.plan ?? null;
  const discovery = chromium.discovery ?? null;
  const presentationVariant =
    entry.presentationSettings.width !== 1920 || entry.presentationSettings.height !== 1080;
  // The synthetic qualification harness always records at the source stage.
  const qualified = !presentationVariant && Boolean(discovery?.ok && plan?.ok);
  return {
    status: qualified ? 'qualified-synthetic-only' : 'not-yet-qualified',
    note: presentationVariant
      ? 'Portrait/presentation variant is defined in the lab corpus but not yet recorded by the qualification harness.'
      : 'Attached from artifacts/velocity/applications/qualification.json (synthetic fixture, Chromium capture-only).',
    qualificationGeneratedAt: qualification.generatedAt ?? null,
    discovery: discovery
      ? {
          ok: discovery.ok,
          wallMs: discovery.wallMs,
          pagesFound: discovery.pagesFound,
          peakTreeMB: discovery.peakTreeMB,
          stopReason: discovery.stopReason,
        }
      : null,
    plan: plan ? { ok: plan.ok, wallMs: plan.wallMs, planner: plan.planner ?? null } : null,
    record: record
      ? {
          ok: record.ok,
          wallMs: record.wallMs,
          frames: record.frames ?? null,
          peakTreeMB: record.peakTreeMB ?? null,
        }
      : null,
  };
}

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  corpus: 'tests/fixtures/quality-lab/corpus.json',
  qualificationSource: existsSync(qualificationPath) ? qualificationPath : null,
  categoriesCovered: [...categories].sort(),
  evaluationSummary: {
    cases: cases.length,
    qualifiedSyntheticOnly: cases.filter(
      (entry) => metricSummary(entry).status === 'qualified-synthetic-only',
    ).length,
    notYetQualified: cases.filter((entry) => metricSummary(entry).status === 'not-yet-qualified')
      .length,
    note: 'This evaluator attaches existing synthetic qualification evidence. It does not measure export performance or visual quality for each case; rendered contact sheets must be inspected separately and subjective quality is not inferred from metrics.',
  },
  cases: cases.map((entry) => ({
    id: entry.id,
    category: entry.category,
    fixtureId: entry.fixtureId,
    objective: entry.objective,
    presentationSettings: entry.presentationSettings,
    knownLimitations: entry.knownLimitations,
    evidence: metricSummary(entry),
  })),
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `quality lab: ${report.evaluationSummary.cases} cases, ` +
    `${report.evaluationSummary.qualifiedSyntheticOnly} attached to synthetic qualification, ` +
    `${report.evaluationSummary.notYetQualified} not yet qualified -> ${outPath}`,
);
