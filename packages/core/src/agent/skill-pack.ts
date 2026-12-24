import {
  agentTaskSchema,
  policyDecisionSchema,
  riskClassSchema,
  type AgentTask,
  type PolicyDecision,
  type RiskClass,
} from '@journey/protocol';
import { z } from 'zod';

/**
 * Skill packs: a shareable, untrusted bundle of tasks, prompts and policy
 * fragments.
 *
 * A pack is data from outside the machine, so nothing in it is trusted: the
 * manifest is validated, task files are parsed with the protocol schema, and
 * paths may never be absolute or climb out of the pack directory.
 *
 * Installing a pack is a consequential action. The caller must supply a
 * `trust` decision before anything is written, and even an installed pack can
 * never widen the policy: a pack only adds restrictions on top of what the
 * runtime policy already decides.
 */

export const SKILL_PACK_VERSION = 1;

/** 2-40 characters, lowercase, starting with a letter. */
const packNameSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{1,39}$/,
    'Names use 2-40 lowercase letters, digits or "-", starting with a letter',
  );

const packVersionSchema = z.string().regex(/^\d+\.\d+\.\d+$/, 'Versions look like "1.2.3"');

/**
 * True for a relative path that stays inside its directory: no leading
 * separator, no drive or stream prefix and no "." or ".." segment. Both
 * separators count, so a Windows-style path cannot slip past the check.
 */
function isSafePackPath(path: string): boolean {
  if (path.length === 0) return false;
  if (path.startsWith('/') || path.startsWith('\\')) return false;
  if (path.includes(':')) return false;
  return path
    .split(/[\\/]/)
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export const skillPackManifestSchema = z
  .object({
    schemaVersion: z.literal(SKILL_PACK_VERSION),
    name: packNameSchema,
    version: packVersionSchema,
    description: z.string().min(1).max(200),
    tasks: z
      .array(
        z.object({
          name: packNameSchema,
          file: z.string().min(1).max(200),
        }),
      )
      .max(50),
    prompts: z.array(z.string().min(1).max(4000)).max(50).optional(),
    policy: z
      .array(z.object({ risk: riskClassSchema, decision: policyDecisionSchema }))
      .max(20)
      .optional(),
  })
  .superRefine((manifest, context) => {
    const seen = new Set<string>();
    manifest.tasks.forEach((task, index) => {
      if (seen.has(task.name)) {
        context.addIssue({
          code: 'custom',
          path: ['tasks', index, 'name'],
          message: `Duplicate task name "${task.name}"`,
        });
      }
      seen.add(task.name);
      if (!isSafePackPath(task.file)) {
        context.addIssue({
          code: 'custom',
          path: ['tasks', index, 'file'],
          message: `Task file "${task.file}" must be a relative path without ".." or a leading slash`,
        });
      }
    });
  });

export type SkillPackManifest = z.infer<typeof skillPackManifestSchema>;

/** The files a pack ships, as an existence check plus a reader. */
export interface SkillPackFiles {
  has(path: string): boolean;
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${where}${issue.message}`;
    })
    .join('; ');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validate a manifest and load every task it names. The first problem wins:
 * a missing file, unreadable content, an invalid task document, or a task
 * whose own name does not match the manifest entry (so one file cannot be
 * swapped in for another task).
 */
export function loadSkillPack(input: {
  manifest: unknown;
  files: SkillPackFiles;
  read(path: string): string;
}): { manifest: SkillPackManifest; tasks: AgentTask[] } {
  const parsed = skillPackManifestSchema.safeParse(input.manifest);
  if (!parsed.success) {
    throw new Error(`Invalid skill pack manifest: ${describeIssues(parsed.error)}`);
  }
  const manifest = parsed.data;
  const tasks: AgentTask[] = [];

  for (const entry of manifest.tasks) {
    if (!input.files.has(entry.file)) {
      throw new Error(`Skill pack "${manifest.name}" is missing task file "${entry.file}"`);
    }

    let content: string;
    try {
      content = input.read(entry.file);
    } catch (error) {
      throw new Error(`Could not read task file "${entry.file}": ${errorMessage(error)}`, {
        cause: error,
      });
    }

    let document: unknown;
    try {
      document = JSON.parse(content);
    } catch (error) {
      throw new Error(`Task file "${entry.file}" is not valid JSON: ${errorMessage(error)}`, {
        cause: error,
      });
    }

    const task = agentTaskSchema.safeParse(document);
    if (!task.success) {
      throw new Error(
        `Task file "${entry.file}" is not a valid agent task: ${describeIssues(task.error)}`,
      );
    }
    if (task.data.name !== entry.name) {
      throw new Error(
        `Task file "${entry.file}" is named "${task.data.name}" but the manifest entry is "${entry.name}"`,
      );
    }
    tasks.push(task.data);
  }

  return { manifest, tasks };
}

/** Where an installed pack writes its files. */
export interface PackInstaller {
  write(path: string, content: string): void;
  list(): string[];
}

export interface InstallOptions {
  manifest: SkillPackManifest;
  contents: Map<string, string>;
  installer: PackInstaller;
  trust: (manifest: SkillPackManifest) => Promise<boolean>;
  root?: string;
}

/**
 * Ask the caller whether this pack is trusted, then write every file under
 * `<root>/<name>/<version>/`. A declined pack writes nothing. An install that
 * would overwrite anything is refused before the first write, so a refusal
 * never leaves a half-installed pack behind.
 */
export async function installSkillPack(
  options: InstallOptions,
): Promise<{ installed: string[]; declined: boolean }> {
  const trusted = await options.trust(options.manifest);
  if (!trusted) return { installed: [], declined: true };

  const base = `${options.root ?? 'skills'}/${options.manifest.name}/${options.manifest.version}`;
  const planned = [...options.contents.entries()].map(([path, content]) => {
    if (!isSafePackPath(path)) {
      throw new Error(
        `Pack file "${path}" must be a relative path without ".." or a leading slash`,
      );
    }
    return { target: `${base}/${path.replaceAll('\\', '/')}`, content };
  });

  const targets = new Set<string>();
  for (const { target } of planned) {
    if (targets.has(target)) {
      throw new Error(`Pack contains the same target path twice: "${target}"`);
    }
    targets.add(target);
  }
  const existing = new Set(options.installer.list());
  for (const target of targets) {
    if (existing.has(target)) {
      throw new Error(`Refusing to overwrite existing file "${target}"`);
    }
  }

  const installed: string[] = [];
  for (const { target, content } of planned) {
    options.installer.write(target, content);
    installed.push(target);
  }
  return { installed, declined: false };
}

const DECISION_STRICTNESS: Record<PolicyDecision, number> = { allow: 0, confirm: 1, deny: 2 };

function stricterDecision(a: PolicyDecision, b: PolicyDecision): PolicyDecision {
  return DECISION_STRICTNESS[a] >= DECISION_STRICTNESS[b] ? a : b;
}

/**
 * Resolve a pack's policy fragments into one decision per risk class.
 *
 * A pack can only tighten: "allow" is the floor, so a fragment asking for
 * "allow" is kept as-is rather than turned into something looser - and the
 * runtime policy still classifies and confirms consequential actions, so an
 * "allow" here cannot bypass a confirmation. Duplicate risks keep the
 * strictest decision (deny > confirm > allow).
 */
export function resolvePackPolicy(
  decisions: Array<{ risk: RiskClass; decision: PolicyDecision }>,
): Array<{ risk: RiskClass; decision: PolicyDecision }> {
  const resolved = new Map<RiskClass, PolicyDecision>();
  for (const { risk, decision } of decisions) {
    resolved.set(risk, stricterDecision(decision, resolved.get(risk) ?? 'allow'));
  }
  return [...resolved].map(([risk, decision]) => ({ risk, decision }));
}
