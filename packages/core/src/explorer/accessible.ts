/**
 * Accessible-name helpers.
 *
 * Journey does not reimplement the accessible-name computation. Playwright's
 * accessibility snapshot is the authoritative view of what a browser
 * automation client can actually resolve, so discovery asks it for each
 * candidate's role and name and only parses the resulting one-line YAML here.
 */

import { normalizeWhitespace } from '../identity.js';

export interface AriaIdentity {
  role: string;
  name: string;
}

/**
 * Read the role and accessible name from the first line of a Playwright
 * aria snapshot such as `- button "Buy now" [disabled]`. Returns null when the
 * snapshot does not start with a role (an empty or purely textual subtree).
 */
export function parseAriaSnapshot(snapshot: string): AriaIdentity | null {
  const firstLine = snapshot.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const match = /^-\s+([a-zA-Z][\w-]*)(?=\s|$)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(firstLine);
  if (!match) return null;
  const role = match[1];
  if (!role) return null;
  return { role, name: unescapeYamlString(match[2] ?? '') };
}

function unescapeYamlString(value: string): string {
  return normalizeWhitespace(
    value.replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\n/g, '\n'),
  );
}
