/**
 * Brand-kit import for Journey projects.
 *
 * A brand kit is untrusted input. Manual values, JSON files and web pages are
 * validated before they become a protocol `Brand`. URL import is explicit,
 * bounded in time and bytes, never executes scripts and never logs query
 * strings or credentials. Logo images are embedded as validated base64 data
 * URLs; SVG and remote logo URLs are rejected.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  BRAND_LOGO_IMAGE_LIMITS,
  brandSchema,
  detectBrandLogoImageMimeType,
  projectSchema,
  validateBrandLogoImage,
  type Brand,
  type JourneyProject,
} from '@journey/protocol';

export const BRAND_IMPORT_LIMITS = {
  /** Largest HTML document read during URL import. */
  htmlBytes: 1_000_000,
  /** Largest JSON brand file read from disk. */
  fileBytes: 1_000_000,
  /** Largest logo image read during URL import. */
  logoBytes: BRAND_LOGO_IMAGE_LIMITS.maxBytes,
  /** Network timeout for one URL request. */
  timeoutMs: 8_000,
  /** Logo candidates tried before giving up. */
  maxLogoAttempts: 5,
} as const;

export const BRAND_RIGHTS_REMINDER =
  'Confirm that you have the right to use this brand mark before recording or publishing.';

export type BrandFont = 'system' | 'serif' | 'mono';
export type BrandLogoPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** A user-facing brand import failure; messages never echo URL queries or credentials. */
export class BrandImportError extends Error {
  override name = 'BrandImportError';
}

export interface BrandRights {
  confirmed: boolean;
  holder: string | null;
}

export interface BrandImportInput {
  name?: string | undefined;
  accent?: string | undefined;
  font?: string | undefined;
  logoText?: string | undefined;
  logoImage?: string | undefined;
  logoPosition?: string | undefined;
  rightsHolder?: string | undefined;
  rightsConfirmed?: boolean | undefined;
}

export interface BrandImportOptions {
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  maxHtmlBytes?: number | undefined;
  maxFileBytes?: number | undefined;
  rightsHolder?: string | undefined;
  rightsConfirmed?: boolean | undefined;
  /** Values that override fields imported from a URL or file. */
  overrides?: BrandImportInput | undefined;
}

export interface BrandImportResult {
  brand: Brand;
  rights: BrandRights;
  warnings: string[];
  source: {
    kind: 'manual' | 'file' | 'url';
    /** Redacted label: file name, "manual", or URL origin and path without query. */
    label: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Normalize a 3- or 6-digit hex colour to lower-case six digits, or null. */
export function normalizeBrandAccent(value: string): string | null {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return null;
  const digits = match[1]!.toLowerCase();
  if (digits.length === 3) {
    return `#${digits
      .split('')
      .map((character) => character + character)
      .join('')}`;
  }
  return `#${digits}`;
}

function parseBrandFont(value: string): BrandFont | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'system' || normalized === 'serif' || normalized === 'mono') {
    return normalized;
  }
  return null;
}

function parseLogoPosition(value: string): BrandLogoPosition | null {
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'top-left' ||
    normalized === 'top-right' ||
    normalized === 'bottom-left' ||
    normalized === 'bottom-right'
  ) {
    return normalized;
  }
  return null;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function replaceControlCharacters(value: string): string {
  let output = '';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    output += code <= 0x1f || code === 0x7f ? ' ' : character;
  }
  return output;
}

function cleanText(value: string, maxLength: number): string {
  const cleaned = replaceControlCharacters(value).replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, maxLength).join('').trim();
}

function brandErrorMessage(error: unknown): string {
  if (error instanceof BrandImportError) return error.message;
  return 'The brand values are not valid.';
}

function validateBrand(candidate: Record<string, unknown>): Brand {
  const parsed = brandSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? issue.path.join('.') : 'brand';
    throw new BrandImportError(
      `Brand values are invalid (${path}): ${issue?.message ?? 'check the values.'}`,
    );
  }
  return parsed.data;
}

/** Build and validate a protocol Brand from explicit fields. */
export function brandFromBrandInput(input: BrandImportInput): Brand {
  const candidate: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = cleanText(input.name, 60);
    if (name.length > 0) candidate.name = name;
  }
  if (input.accent !== undefined && input.accent.trim() !== '') {
    const accent = normalizeBrandAccent(input.accent);
    if (!accent) {
      throw new BrandImportError('Accent colour must be a six-digit hex colour such as "#38bdf8".');
    }
    candidate.accent = accent;
  }
  if (input.font !== undefined && input.font.trim() !== '') {
    const font = parseBrandFont(input.font);
    if (!font) throw new BrandImportError('Font must be system, serif or mono.');
    candidate.font = font;
  }

  const logo: Record<string, unknown> = {};
  if (input.logoText !== undefined) {
    const text = cleanText(input.logoText, 40);
    if (text.length > 0) logo.text = text;
  }
  if (input.logoImage !== undefined && input.logoImage.trim() !== '') {
    const image = input.logoImage.trim();
    const validation = validateBrandLogoImage(image);
    if (!validation.ok) throw new BrandImportError(validation.error);
    logo.image = image;
  }
  if (input.logoPosition !== undefined && input.logoPosition.trim() !== '') {
    const position = parseLogoPosition(input.logoPosition);
    if (!position) {
      throw new BrandImportError(
        'Logo position must be top-left, top-right, bottom-left or bottom-right.',
      );
    }
    if (logo.text !== undefined || logo.image !== undefined) logo.position = position;
  }
  if (logo.text !== undefined || logo.image !== undefined) candidate.logo = logo;

  if (Object.keys(candidate).length === 0) {
    throw new BrandImportError('No brand values were provided.');
  }
  return validateBrand(candidate);
}

function brandInputFromBrand(brand: Brand): BrandImportInput {
  return {
    ...(brand.name === undefined ? {} : { name: brand.name }),
    ...(brand.accent === undefined ? {} : { accent: brand.accent }),
    ...(brand.font === undefined ? {} : { font: brand.font }),
    ...(brand.logo?.text === undefined ? {} : { logoText: brand.logo.text }),
    ...(brand.logo?.image === undefined ? {} : { logoImage: brand.logo.image }),
    ...(brand.logo?.position === undefined ? {} : { logoPosition: brand.logo.position }),
  };
}

/** Merge explicit overrides over an existing brand and validate the result. */
export function applyBrandOverrides(base: Brand, overrides: BrandImportInput): Brand {
  const baseInput = brandInputFromBrand(base);
  const merged: BrandImportInput = { ...baseInput };
  if (overrides.name !== undefined) merged.name = overrides.name;
  if (overrides.accent !== undefined) merged.accent = overrides.accent;
  if (overrides.font !== undefined) merged.font = overrides.font;
  if (overrides.logoText !== undefined) merged.logoText = overrides.logoText;
  if (overrides.logoImage !== undefined) merged.logoImage = overrides.logoImage;
  if (overrides.logoPosition !== undefined) merged.logoPosition = overrides.logoPosition;
  if (Object.keys(baseInput).length === 0) {
    // Manual override only: keep the rights fields out of the Brand shape.
    return brandFromBrandInput(merged);
  }
  return brandFromBrandInput(merged);
}

function normalizeRights(holderInput?: string, confirmed?: boolean): BrandRights {
  const holderRaw = holderInput?.trim();
  if (holderRaw !== undefined && holderRaw.length > 80) {
    throw new BrandImportError('Rights holder must be 1 to 80 characters.');
  }
  const holder = holderRaw && holderRaw.length > 0 ? holderRaw : null;
  return { confirmed: confirmed === true && holder !== null, holder };
}

function rightsFromInput(
  input: { rightsHolder?: string | undefined; rightsConfirmed?: boolean | undefined },
  fallback?: BrandRights,
): BrandRights {
  if (input.rightsHolder !== undefined || input.rightsConfirmed !== undefined) {
    return normalizeRights(
      input.rightsHolder ?? fallback?.holder ?? undefined,
      input.rightsConfirmed ?? fallback?.confirmed ?? undefined,
    );
  }
  return fallback ? { ...fallback } : { confirmed: false, holder: null };
}

function rightsWarnings(warnings: string[], rights: BrandRights): void {
  if (!rights.confirmed) warnings.push(BRAND_RIGHTS_REMINDER);
}

function brandFromManual(
  input: BrandImportInput,
  options: BrandImportOptions = {},
): BrandImportResult {
  const brand = brandFromBrandInput(input);
  const rights = rightsFromInput(input, {
    confirmed: options.rightsConfirmed === true,
    holder: options.rightsHolder?.trim() || null,
  });
  const warnings: string[] = [];
  rightsWarnings(warnings, rights);
  return { brand, rights, warnings, source: { kind: 'manual', label: 'manual' } };
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g,
    (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower === 'amp') return '&';
      if (lower === 'lt') return '<';
      if (lower === 'gt') return '>';
      if (lower === 'quot') return '"';
      if (lower === 'apos') return "'";
      if (lower === 'nbsp') return ' ';
      if (lower.startsWith('#x')) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (lower.startsWith('#')) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return match;
    },
  );
}

function parseHtmlAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const body = tag.replace(/^<[a-zA-Z0-9-]+/, '').replace(/\/?>$/, '');
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null) {
    const name = match[1]!.toLowerCase();
    const value = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

function metaContent(html: string, key: string): string | undefined {
  const metaPattern = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaPattern.exec(html)) !== null) {
    const attributes = parseHtmlAttributes(match[0]);
    const name = (attributes.get('name') ?? attributes.get('property') ?? '').toLowerCase();
    if (name === key) {
      const content = attributes.get('content');
      if (content !== undefined && content.trim() !== '') return content;
    }
  }
  return undefined;
}

function firstTagText(html: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(html);
  if (!match) return undefined;
  const text = decodeHtmlEntities(match[1]!.replace(/<[^>]*>/g, ' '));
  return cleanText(text, 200);
}

function redactUrl(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

function parseIpv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function isPrivateIpv4(octets: readonly number[]): boolean {
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  const c = octets[2] ?? 0;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPrivateIpv6(raw: string): boolean {
  const host = raw.toLowerCase();
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('::ffff:')) {
    const mapped = parseIpv4(host.slice('::ffff:'.length));
    if (mapped) return isPrivateIpv4(mapped);
  }
  const first = host.split(':')[0] ?? '';
  return /^f[cd]/.test(first) || /^fe[89ab]/.test(first) || /^ff/.test(first) || first === '0';
}

/** Loopback, private, link-local and metadata hosts are never fetched. */
function isBlockedBrandHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (host.length === 0) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }
  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateIpv4(ipv4);
  return host.includes(':') ? isPrivateIpv6(host) : false;
}

function assertPublicBrandUrl(url: URL): void {
  if (isBlockedBrandHost(url.hostname)) {
    throw new BrandImportError(
      'Brand URLs must use a public http(s) host; loopback, private and link-local addresses are not fetched.',
    );
  }
}

function parseBrandUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrandImportError('Brand URL is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BrandImportError('Only http(s) URLs can be imported.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new BrandImportError('URLs with embedded credentials are not supported.');
  }
  assertPublicBrandUrl(url);
  return url;
}

/** A conservative eTLD+1 style suffix for same-site logo candidate checks. */
function siteSuffix(hostname: string): string {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const withoutWww = parts[0] === 'www' ? parts.slice(1) : parts;
  if (withoutWww.length <= 2) return withoutWww.join('.');
  const secondLevel = withoutWww[withoutWww.length - 2] ?? '';
  if (/^(co|com|org|net|gov|edu|ac)$/.test(secondLevel)) {
    return withoutWww.slice(-3).join('.');
  }
  return withoutWww.slice(-2).join('.');
}

function isSameSiteHost(pageHostname: string, candidateHostname: string): boolean {
  const page = pageHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const candidate = candidateHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (page === candidate) return true;
  const suffix = siteSuffix(page);
  return suffix.length > 0 && (candidate === suffix || candidate.endsWith(`.${suffix}`));
}

function resolveAssetUrl(raw: string, base: URL): URL | null {
  const trimmed = raw.trim();
  if (trimmed === '' || /^data:/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username !== '' || url.password !== '') return null;
    return url;
  } catch {
    return null;
  }
}

type FontClassification = { font: BrandFont; custom: boolean };

function classifyFontFamily(raw: string): FontClassification | null {
  const firstFamily = raw
    .split(',')[0]!
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
  if (firstFamily.length === 0 || firstFamily.length > 80) return null;
  if (hasControlCharacters(firstFamily) || /[;{}<>]/.test(firstFamily)) return null;
  const lower = firstFamily.toLowerCase();
  if (
    lower === 'system' ||
    lower === 'system-ui' ||
    lower === 'sans-serif' ||
    lower === 'serif' ||
    lower === 'mono' ||
    lower === 'monospace'
  ) {
    return {
      font:
        lower === 'serif' ? 'serif' : lower === 'mono' || lower === 'monospace' ? 'mono' : 'system',
      custom: false,
    };
  }
  if (/(mono|courier|consolas|menlo|fira code|jetbrains)/i.test(lower)) {
    return { font: 'mono', custom: true };
  }
  if (
    /(sans-serif|system-ui|inter|arial|helvetica|segoe|roboto|open sans|lato|noto sans)/i.test(
      lower,
    )
  ) {
    return { font: 'system', custom: true };
  }
  if (/(serif|georgia|times|garamond|playfair|merriweather|noto serif)/i.test(lower)) {
    return { font: 'serif', custom: true };
  }
  return { font: 'system', custom: true };
}

interface HtmlBrandHints {
  name?: string;
  accent?: string;
  font?: BrandFont;
  fontCustom?: boolean;
  logoCandidates: URL[];
}

function extractHtmlBrandHints(html: string, pageUrl: URL, warnings: string[]): HtmlBrandHints {
  const baseMatch = /<base\b[^>]*>/i.exec(html);
  let base = pageUrl;
  if (baseMatch) {
    const baseHref = parseHtmlAttributes(baseMatch[0]).get('href');
    if (baseHref !== undefined) {
      const resolved = resolveAssetUrl(baseHref, pageUrl);
      if (resolved) base = resolved;
    }
  }

  const siteNameMeta = metaContent(html, 'og:site_name');
  const title = firstTagText(html, 'title');
  const nameSource = siteNameMeta ?? title;
  // Both metaContent and firstTagText already decode HTML entities once.
  const name = nameSource === undefined ? undefined : cleanText(nameSource, 60);

  let accent: string | undefined;
  const themeColor = metaContent(html, 'theme-color');
  if (themeColor !== undefined) {
    const normalized = normalizeBrandAccent(themeColor);
    if (normalized) accent = normalized;
    else warnings.push('Ignored an invalid theme-color meta value.');
  }

  const styleText: string[] = [];
  const stylePattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = stylePattern.exec(html)) !== null) {
    styleText.push(styleMatch[1]!);
  }
  const styles = styleText.join('\n');

  if (accent === undefined && styles.length > 0) {
    const variablePattern =
      /--([a-zA-Z0-9_-]+)\s*:\s*(#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3}))(?![0-9a-fA-F])/g;
    let best: { name: string; color: string; score: number } | null = null;
    let variable: RegExpExecArray | null;
    while ((variable = variablePattern.exec(styles)) !== null) {
      const normalized = normalizeBrandAccent(variable[2]!);
      if (!normalized) continue;
      const variableName = variable[1]!.toLowerCase();
      const score = /(brand|accent|primary)/.test(variableName)
        ? 3
        : /(theme|color)/.test(variableName)
          ? 2
          : 1;
      if (best === null || score > best.score)
        best = { name: variableName, color: normalized, score };
    }
    if (best) accent = best.color;
  }

  let font: BrandFont | undefined;
  let fontCustom: boolean | undefined;
  if (styles.length > 0) {
    const fontPattern = /font-family\s*:\s*([^;}{]+)/gi;
    const fontMatch = fontPattern.exec(styles);
    if (fontMatch) {
      const classified = classifyFontFamily(fontMatch[1]!);
      if (classified) {
        font = classified.font;
        fontCustom = classified.custom;
      }
    }
  }

  interface LogoEntry {
    url: URL;
    priority: number;
    size: number;
    order: number;
  }
  const entries: LogoEntry[] = [];
  const linkPattern = /<link\b[^>]*>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkPattern.exec(html)) !== null) {
    const attributes = parseHtmlAttributes(linkMatch[0]);
    const rel = (attributes.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const href = attributes.get('href');
    if (!href) continue;
    const isApple =
      rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
    const isIcon = rel.includes('icon');
    if (!isApple && !isIcon) continue;
    const resolved = resolveAssetUrl(href, base);
    if (!resolved) continue;
    const type = (attributes.get('type') ?? '').toLowerCase();
    if (type.includes('svg') || resolved.pathname.toLowerCase().endsWith('.svg')) {
      warnings.push(`Skipped an SVG logo candidate at ${redactUrl(resolved)}.`);
      continue;
    }
    const sizes = attributes.get('sizes') ?? '';
    let size = 0;
    for (const token of sizes.toLowerCase().split(/\s+/)) {
      const match = /^(\d+)x(\d+)$/.exec(token);
      if (match) size = Math.max(size, Number(match[1]) * Number(match[2]));
    }
    entries.push({ url: resolved, priority: isApple ? 3 : 2, size, order: entries.length });
  }
  const ogImage = metaContent(html, 'og:image');
  if (ogImage) {
    const resolved = resolveAssetUrl(ogImage, base);
    if (resolved) {
      if (resolved.pathname.toLowerCase().endsWith('.svg')) {
        warnings.push(`Skipped an SVG logo candidate at ${redactUrl(resolved)}.`);
      } else {
        entries.push({ url: resolved, priority: 1, size: 0, order: entries.length });
      }
    }
  }
  entries.sort((a, b) => b.priority - a.priority || b.size - a.size || a.order - b.order);
  const seen = new Set<string>();
  const logoCandidates: URL[] = [];
  for (const entry of entries) {
    const href = entry.url.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    logoCandidates.push(entry.url);
  }

  const hints: HtmlBrandHints = { logoCandidates };
  if (name !== undefined && name.length > 0) hints.name = name;
  if (accent !== undefined) hints.accent = accent;
  if (font !== undefined) hints.font = font;
  if (fontCustom !== undefined) hints.fontCustom = fontCustom;
  return hints;
}

async function readResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new BrandImportError(`Response is larger than ${maxBytes} bytes.`);
    }
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > maxBytes) {
      throw new BrandImportError(`Response is larger than ${maxBytes} bytes.`);
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BrandImportError(`Response is larger than ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // An already-cancelled reader has nothing to release.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

interface FetchedResource {
  bytes: Uint8Array;
  finalUrl: URL;
  contentType: string | null;
}

const MAX_BRAND_REDIRECTS = 5;

async function fetchBounded(
  fetchImpl: typeof fetch,
  url: URL,
  limits: { maxBytes: number; timeoutMs: number },
): Promise<FetchedResource> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
  try {
    let current = url;
    assertPublicBrandUrl(current);
    for (let redirects = 0; ; redirects += 1) {
      let response: Response;
      try {
        response = await fetchImpl(current.toString(), {
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch {
        throw new BrandImportError('Brand import request failed or timed out.');
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new BrandImportError('Brand import redirect is missing a Location header.');
        }
        if (redirects >= MAX_BRAND_REDIRECTS) {
          throw new BrandImportError('Brand import followed too many redirects.');
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new BrandImportError('Brand import redirect URL is invalid.');
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new BrandImportError('Only http(s) URLs can be imported.');
        }
        if (next.username !== '' || next.password !== '') {
          throw new BrandImportError('URLs with embedded credentials are not supported.');
        }
        assertPublicBrandUrl(next);
        current = next;
        continue;
      }
      if (!response.ok) {
        throw new BrandImportError(`Brand import request failed with HTTP ${response.status}.`);
      }
      let bytes: Uint8Array;
      try {
        bytes = await readResponseBytes(response, limits.maxBytes);
      } catch (error) {
        if (error instanceof BrandImportError) throw error;
        throw new BrandImportError('Could not read the brand import response.');
      }
      return { bytes, finalUrl: current, contentType: response.headers.get('content-type') };
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Import brand values from an explicit http(s) page. */
export async function importBrandFromUrl(
  urlInput: string,
  options: BrandImportOptions = {},
): Promise<BrandImportResult> {
  const url = parseBrandUrl(urlInput);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? BRAND_IMPORT_LIMITS.timeoutMs;
  const maxHtmlBytes = options.maxHtmlBytes ?? BRAND_IMPORT_LIMITS.htmlBytes;
  const warnings: string[] = [];

  const page = await fetchBounded(fetchImpl, url, { maxBytes: maxHtmlBytes, timeoutMs });
  const html = new TextDecoder('utf-8', { fatal: false }).decode(page.bytes);
  const hints = extractHtmlBrandHints(html, page.finalUrl, warnings);

  let logoImage: string | undefined;
  for (const candidate of hints.logoCandidates.slice(0, BRAND_IMPORT_LIMITS.maxLogoAttempts)) {
    if (isBlockedBrandHost(candidate.hostname)) {
      warnings.push(
        `Skipped a logo candidate at ${redactUrl(candidate)}: it is a private or local address.`,
      );
      continue;
    }
    if (!isSameSiteHost(page.finalUrl.hostname, candidate.hostname)) {
      warnings.push(
        `Skipped a logo candidate at ${redactUrl(candidate)}: it is outside the page's site.`,
      );
      continue;
    }
    try {
      const resource = await fetchBounded(fetchImpl, candidate, {
        maxBytes: BRAND_IMPORT_LIMITS.logoBytes,
        timeoutMs,
      });
      const mime = detectBrandLogoImageMimeType(resource.bytes);
      if (!mime) {
        warnings.push(
          `Skipped a logo candidate at ${redactUrl(candidate)}: only PNG, JPEG or WebP images are supported.`,
        );
        continue;
      }
      const dataUrl = `data:${mime};base64,${Buffer.from(resource.bytes).toString('base64')}`;
      const validation = validateBrandLogoImage(dataUrl);
      if (!validation.ok) {
        warnings.push(`Skipped a logo candidate at ${redactUrl(candidate)}: ${validation.error}`);
        continue;
      }
      logoImage = dataUrl;
      break;
    } catch (error) {
      warnings.push(
        `Could not download a logo candidate at ${redactUrl(candidate)}${error instanceof BrandImportError ? `: ${error.message}` : '.'}`,
      );
    }
  }

  let logoText: string | undefined;
  if (logoImage === undefined) {
    if (hints.name !== undefined) {
      logoText = cleanText(hints.name, 40);
      warnings.push('No usable logo image was found; using the brand name as logo text.');
    } else {
      warnings.push('No usable logo image was found.');
    }
  }

  let baseBrand: Brand;
  try {
    baseBrand = brandFromBrandInput({
      ...(hints.name === undefined ? {} : { name: hints.name }),
      ...(hints.accent === undefined ? {} : { accent: hints.accent }),
      ...(hints.font === undefined ? {} : { font: hints.font }),
      ...(logoText === undefined ? {} : { logoText }),
      ...(logoImage === undefined ? {} : { logoImage }),
    });
  } catch (error) {
    throw new BrandImportError(
      `No usable brand values were found at ${redactUrl(url)}${error instanceof BrandImportError ? `: ${error.message}` : '.'}`,
    );
  }
  if (hints.fontCustom === true) {
    warnings.push(
      `Mapped a custom font family to ${hints.font ?? 'system'}; Journey supports system, serif and mono.`,
    );
  }

  const brand =
    options.overrides === undefined ? baseBrand : applyBrandOverrides(baseBrand, options.overrides);
  const rights = rightsFromInput(
    {
      rightsHolder: options.rightsHolder ?? options.overrides?.rightsHolder,
      rightsConfirmed: options.rightsConfirmed ?? options.overrides?.rightsConfirmed,
    },
    { confirmed: false, holder: null },
  );
  rightsWarnings(warnings, rights);
  return { brand, rights, warnings, source: { kind: 'url', label: redactUrl(url) } };
}

interface ExtractedJsonBrand {
  brand: Brand;
  rights: BrandRights;
  warnings: string[];
}

function extractJsonRights(raw: Record<string, unknown>): BrandRights | undefined {
  if (!('rights' in raw) || raw.rights === undefined) return undefined;
  if (!isRecord(raw.rights)) {
    throw new BrandImportError('Brand rights must be an object with confirmed and holder.');
  }
  return normalizeRights(stringValue(raw.rights.holder), raw.rights.confirmed === true);
}

function logoFieldsFrom(rawLogo: unknown): BrandImportInput {
  if (!isRecord(rawLogo)) return {};
  return {
    ...(rawLogo.text === undefined ? {} : { logoText: stringValue(rawLogo.text) }),
    ...(rawLogo.image === undefined ? {} : { logoImage: stringValue(rawLogo.image) }),
    ...(rawLogo.position === undefined ? {} : { logoPosition: stringValue(rawLogo.position) }),
  };
}

function extractProfileBrand(raw: Record<string, unknown>): ExtractedJsonBrand | null {
  const schemaVersion = raw.schemaVersion;
  if (schemaVersion !== undefined && schemaVersion !== 1) {
    throw new BrandImportError(`Unsupported brand profile schemaVersion ${String(schemaVersion)}.`);
  }
  const hasTopLevelBrandField =
    raw.name !== undefined ||
    raw.accent !== undefined ||
    raw.font !== undefined ||
    raw.logo !== undefined;
  const hasProfileShape =
    schemaVersion === 1 || (raw.rights !== undefined && hasTopLevelBrandField);
  if (!hasProfileShape) return null;
  if (
    raw.name === undefined &&
    raw.accent === undefined &&
    raw.font === undefined &&
    raw.logo === undefined
  ) {
    throw new BrandImportError('The brand profile has no brand values.');
  }
  const brand = brandFromBrandInput({
    ...(raw.name === undefined ? {} : { name: stringValue(raw.name) }),
    ...(raw.accent === undefined ? {} : { accent: stringValue(raw.accent) }),
    ...(raw.font === undefined ? {} : { font: stringValue(raw.font) }),
    ...logoFieldsFrom(raw.logo),
  });
  const rights = extractJsonRights(raw) ?? { confirmed: false, holder: null };
  return { brand, rights, warnings: [] };
}

function extractPlainBrand(raw: Record<string, unknown>): ExtractedJsonBrand | null {
  const wrapped = isRecord(raw.brand) ? raw.brand : raw;
  const hasBrandField =
    'name' in wrapped || 'accent' in wrapped || 'font' in wrapped || 'logo' in wrapped;
  if (!hasBrandField) return null;
  if (wrapped === raw) {
    // A Figma variables or design-token file can carry a top-level `name`;
    // that name describes the token set, not a complete plain brand object.
    const tokenContainer = [
      'variables',
      'collections',
      'color',
      'colors',
      'fonts',
      'typography',
      'tokens',
    ].some((key) => key in raw && (isRecord(raw[key]) || Array.isArray(raw[key])));
    const hasBrandFields =
      raw.accent !== undefined || raw.logo !== undefined || typeof raw.font === 'string';
    if (tokenContainer && !hasBrandFields) return null;
  }
  const brand = brandFromBrandInput({
    ...(wrapped.name === undefined ? {} : { name: stringValue(wrapped.name) }),
    ...(wrapped.accent === undefined ? {} : { accent: stringValue(wrapped.accent) }),
    ...(wrapped.font === undefined ? {} : { font: stringValue(wrapped.font) }),
    ...logoFieldsFrom(wrapped.logo),
  });
  const rights = extractJsonRights(raw) ??
    (wrapped !== raw ? extractJsonRights(wrapped) : undefined) ?? {
      confirmed: false,
      holder: null,
    };
  return { brand, rights, warnings: [] };
}

interface TokenWalkState {
  colors: Array<{ path: string; color: string }>;
  fonts: Array<{ path: string; font: BrandFont; custom: boolean }>;
  names: string[];
  logoImage?: string;
  nodes: number;
}

function addColorCandidate(state: TokenWalkState, path: string, raw: string): void {
  const color = normalizeBrandAccent(raw);
  if (!color) return;
  state.colors.push({ path, color });
}

function rgbaToHex(value: Record<string, unknown>): string | null {
  const channels = [value.r, value.g, value.b];
  if (!channels.every((channel) => typeof channel === 'number' && Number.isFinite(channel))) {
    return null;
  }
  const [r, g, b] = channels as [number, number, number];
  if ([r, g, b].some((channel) => channel < 0 || channel > 1)) return null;
  if (typeof value.a === 'number' && value.a <= 0) return null;
  const toHex = (channel: number): string =>
    Math.round(channel * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function colorScore(path: string, color: string): number {
  const lower = path.toLowerCase();
  let score = 0;
  if (/(^|[^a-z])(brand|primary|accent)([^a-z]|$)/.test(lower)) score += 10;
  if (lower.includes('brand')) score += 4;
  if (lower.includes('primary')) score += 3;
  if (lower.includes('accent')) score += 3;
  if (lower.includes('theme')) score += 1;
  if (/(background|backdrop|surface|bg)([^a-z]|$)/.test(lower)) score -= 2;
  if (/(text|foreground|border|outline|shadow)([^a-z]|$)/.test(lower)) score -= 1;
  if (color === '#ffffff' || color === '#000000') score -= 5;
  return score;
}

function walkTokens(value: unknown, path: string, depth: number, state: TokenWalkState): void {
  if (depth > 12 || state.nodes > 20_000) return;
  state.nodes += 1;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => walkTokens(entry, `${path}[${index}]`, depth + 1, state));
    return;
  }
  if (!isRecord(value)) {
    if (typeof value === 'string') handleTokenString(path, path, value, state);
    return;
  }
  const rgba = rgbaToHex(value);
  if (rgba !== null && ('r' in value || 'g' in value || 'b' in value)) {
    state.colors.push({ path, color: rgba });
  }
  // A Figma variable entry names itself in a sibling `name`; include that
  // name in child paths so color/font heuristics can see "brand" or "font".
  const variableName =
    typeof value.name === 'string' && ('value' in value || '$value' in value || 'type' in value)
      ? cleanText(value.name, 80)
      : '';
  const labelledPath = variableName.length > 0 ? `${path}[${variableName}]` : path;
  for (const [key, child] of Object.entries(value)) {
    const childPath = labelledPath === '' ? key : `${labelledPath}.${key}`;
    if (typeof child === 'string') {
      handleTokenString(childPath, key, child, state);
    } else {
      walkTokens(child, childPath, depth + 1, state);
    }
  }
}

function handleTokenString(path: string, key: string, value: string, state: TokenWalkState): void {
  const trimmed = value.trim();
  if (trimmed.startsWith('data:image/')) {
    const validation = validateBrandLogoImage(trimmed);
    if (validation.ok && state.logoImage === undefined) state.logoImage = trimmed;
    return;
  }
  if (/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(trimmed)) {
    addColorCandidate(state, path, trimmed);
    return;
  }
  if (path.length > 0 && /(font|typography)/i.test(path) && !/^#[0-9a-fA-F]/.test(trimmed)) {
    if (
      !['name', 'type', '$type', 'description', '$description', '$extensions'].includes(key) &&
      !/(size|weight|line-height|letter-spacing|spacing|style|align)/i.test(key)
    ) {
      const classified = classifyFontFamily(trimmed);
      if (classified) {
        state.fonts.push({ path, font: classified.font, custom: classified.custom });
      }
    }
  }
  const isNameValue = /name/i.test(key) || (key === '$value' && /name/i.test(path));
  if (
    isNameValue &&
    /brand/i.test(path) &&
    trimmed.length > 0 &&
    trimmed.length <= 60 &&
    !hasControlCharacters(trimmed)
  ) {
    state.names.push(cleanText(trimmed, 60));
  }
}

function extractTokenBrand(raw: Record<string, unknown>): ExtractedJsonBrand | null {
  const state: TokenWalkState = { colors: [], fonts: [], names: [], nodes: 0 };
  walkTokens(raw, '', 0, state);

  const warnings: string[] = [];
  const rootName =
    typeof raw.name === 'string' && raw.name.trim() !== ''
      ? cleanText(raw.name, 60)
      : state.names[0];
  let accent: string | undefined;
  if (state.colors.length > 0) {
    const sorted = [...state.colors].sort(
      (a, b) => colorScore(b.path, b.color) - colorScore(a.path, a.color),
    );
    const nonNeutral = sorted.find(
      (entry) => entry.color !== '#ffffff' && entry.color !== '#000000',
    );
    accent = (nonNeutral ?? sorted[0])?.color;
  }
  let font: BrandFont | undefined;
  let fontCustom = false;
  const fontCandidate = [...state.fonts].sort((a, b) => {
    const score = (path: string): number =>
      /(brand|body|base|primary)/i.test(path) ? 2 : /(heading|display)/i.test(path) ? 1 : 0;
    return score(b.path) - score(a.path);
  })[0];
  if (fontCandidate) {
    font = fontCandidate.font;
    fontCustom = fontCandidate.custom;
  }
  if (fontCustom && font !== undefined) {
    warnings.push(
      `Mapped a custom font family to ${font}; Journey supports system, serif and mono.`,
    );
  }

  const fields: BrandImportInput = {
    ...(rootName === undefined ? {} : { name: rootName }),
    ...(accent === undefined ? {} : { accent }),
    ...(font === undefined ? {} : { font }),
    ...(state.logoImage === undefined ? {} : { logoImage: state.logoImage }),
  };
  if (
    fields.name === undefined &&
    fields.accent === undefined &&
    fields.font === undefined &&
    fields.logoImage === undefined
  ) {
    return null;
  }
  let brand: Brand;
  try {
    brand = brandFromBrandInput(fields);
  } catch (error) {
    throw new BrandImportError(brandErrorMessage(error));
  }
  const rights = extractJsonRights(raw) ?? { confirmed: false, holder: null };
  return { brand, rights, warnings };
}

function extractBrandFromJson(raw: unknown): ExtractedJsonBrand {
  if (!isRecord(raw)) {
    throw new BrandImportError('Brand file must contain a JSON object.');
  }
  const profile = extractProfileBrand(raw);
  if (profile) return profile;
  const plain = extractPlainBrand(raw);
  if (plain) return plain;
  const tokens = extractTokenBrand(raw);
  if (tokens) return tokens;
  throw new BrandImportError(
    'Brand file must contain a Journey brand profile, a brand object or design tokens.',
  );
}

/** Import brand values from a bounded local JSON profile or design-token export. */
export function importBrandFromFile(
  fileInput: string,
  options: BrandImportOptions = {},
): BrandImportResult {
  const path = resolve(fileInput);
  if (!existsSync(path)) throw new BrandImportError('Brand file not found.');
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new BrandImportError('Brand file could not be read.');
  }
  const maxFileBytes = options.maxFileBytes ?? BRAND_IMPORT_LIMITS.fileBytes;
  if (size > maxFileBytes) {
    throw new BrandImportError(`Brand file is larger than ${maxFileBytes} bytes.`);
  }
  let parsed: unknown;
  try {
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(text);
  } catch {
    throw new BrandImportError('Brand file is not valid JSON.');
  }
  const extracted = extractBrandFromJson(parsed);
  const warnings = [...extracted.warnings];
  const brand =
    options.overrides === undefined
      ? extracted.brand
      : applyBrandOverrides(extracted.brand, options.overrides);
  const rights = rightsFromInput(
    {
      rightsHolder: options.rightsHolder ?? options.overrides?.rightsHolder,
      rightsConfirmed: options.rightsConfirmed ?? options.overrides?.rightsConfirmed,
    },
    extracted.rights,
  );
  rightsWarnings(warnings, rights);
  return { brand, rights, warnings, source: { kind: 'file', label: basename(path) } };
}

/** Import a brand from a URL, a JSON file or explicit manual values. */
export async function importBrand(
  source: string,
  options: BrandImportOptions = {},
): Promise<BrandImportResult> {
  if (source === 'manual') {
    if (
      options.overrides === undefined &&
      options.rightsHolder === undefined &&
      options.rightsConfirmed === undefined
    ) {
      throw new BrandImportError('Manual import needs brand values.');
    }
    const input: BrandImportInput = {
      ...(options.overrides ?? {}),
      ...(options.rightsHolder === undefined ? {} : { rightsHolder: options.rightsHolder }),
      ...(options.rightsConfirmed === undefined
        ? {}
        : { rightsConfirmed: options.rightsConfirmed }),
    };
    return brandFromManual(input, options);
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(source)) {
    return importBrandFromUrl(source, options);
  }
  return importBrandFromFile(source, options);
}

/** Return a validated copy of a project with the imported brand saved in it. */
export function mergeBrandIntoProject(projectInput: JourneyProject, brand: Brand): JourneyProject {
  const project = projectSchema.parse(projectInput);
  const merged: JourneyProject = {
    ...project,
    presentation: {
      ...project.presentation,
      brand: brandSchema.parse(brand),
    },
  };
  return projectSchema.parse(merged);
}
