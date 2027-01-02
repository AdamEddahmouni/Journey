/**
 * Local brand profile for Studio.
 *
 * A profile keeps the current brand values (name, accent colour, typography,
 * text logo and embedded logo image) in browser-local storage so a user can
 * reuse them across projects. Stored data is untrusted input and is validated
 * before use. Validation checks the logo text and image asset, the rights
 * declaration and the accent contrast against the dark and light stage
 * backdrops. Nothing leaves the browser.
 */
import { BRAND_LOGO_POSITIONS, brandLogoSchema, brandSchema, type Brand } from '@journey/protocol';
import { z } from 'zod';

export const BRAND_PROFILE_CACHE_NAME = 'journey.brand.v1';
export const BRAND_FONTS = ['system', 'serif', 'mono'] as const;
export type BrandFont = (typeof BRAND_FONTS)[number];
export const LOGO_POSITIONS = BRAND_LOGO_POSITIONS;
export type LogoPosition = (typeof LOGO_POSITIONS)[number];

/** Stage backdrops used by the compositor for the two themes. */
export const STAGE_BACKDROPS = { dark: '#0f141b', light: '#ffffff' } as const;
/** WCAG 2.2 minimum contrast for large text and graphical objects. */
export const MIN_BRAND_CONTRAST = 3;

const hexColourSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex colour such as "#38bdf8"');

export const brandProfileSchema = z.object({
  schemaVersion: z.literal(1),
  name: z.string().trim().min(1).max(60).optional(),
  accent: hexColourSchema.transform((value) => value.toLowerCase()),
  font: z.enum(BRAND_FONTS),
  logo: brandLogoSchema.optional(),
  rights: z.object({
    confirmed: z.literal(true),
    holder: z.string().trim().min(1).max(80),
  }),
});
export type BrandProfile = z.infer<typeof brandProfileSchema>;

export interface BrandStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Browser local storage, or null when it is unavailable. Reading the
 * `localStorage` property itself can throw in privacy or sandboxed contexts.
 */
export function browserBrandStorage(
  source: { readonly localStorage?: BrandStorage | undefined } | undefined = typeof window ===
  'undefined'
    ? undefined
    : window,
): BrandStorage | null {
  try {
    return source?.localStorage ?? null;
  } catch {
    return null;
  }
}

export type BrandIssueCode =
  | 'invalid-accent'
  | 'invalid-name'
  | 'invalid-logo'
  | 'missing-rights-holder'
  | 'rights-not-confirmed'
  | 'low-contrast';

export interface BrandIssue {
  code: BrandIssueCode;
  severity: 'error' | 'warning';
  message: string;
  theme?: 'dark' | 'light' | undefined;
  ratio?: number | undefined;
}

export interface BrandProfileInput {
  name?: string | undefined;
  accent: string;
  font: BrandFont;
  logoText?: string | undefined;
  logoImage?: string | undefined;
  logoPosition?: LogoPosition | undefined;
  rightsHolder: string;
  rightsConfirmed: boolean;
}

export interface BrandContrast {
  theme: 'dark' | 'light';
  background: string;
  ratio: number;
  sufficient: boolean;
}

function parseHex(colour: string): [number, number, number] | null {
  const match = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(colour.trim());
  if (!match) return null;
  return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)];
}

function luminance([red, green, blue]: [number, number, number]): number {
  const channels = [red, green, blue].map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/** WCAG 2.2 contrast ratio between two six-digit hex colours, or null if invalid. */
export function contrastRatio(foreground: string, background: string): number | null {
  const foregroundRgb = parseHex(foreground);
  const backgroundRgb = parseHex(background);
  if (!foregroundRgb || !backgroundRgb) return null;
  const first = luminance(foregroundRgb);
  const second = luminance(backgroundRgb);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Contrast of an accent colour against both stage backdrops. */
export function brandContrast(accent: string): BrandContrast[] {
  if (!parseHex(accent)) return [];
  return (['dark', 'light'] as const).map((theme) => {
    const background = STAGE_BACKDROPS[theme];
    const ratio = contrastRatio(accent, background) ?? 0;
    return { theme, background, ratio, sufficient: ratio >= MIN_BRAND_CONTRAST };
  });
}

/** Contrast warnings for an accent colour; empty when it passes on both stages. */
export function contrastIssues(accent: string): BrandIssue[] {
  return brandContrast(accent)
    .filter((entry) => !entry.sufficient)
    .map((entry) => ({
      code: 'low-contrast' as const,
      severity: 'warning' as const,
      theme: entry.theme,
      ratio: entry.ratio,
      message: `Accent ${accent.toLowerCase()} has ${entry.ratio.toFixed(2)}:1 contrast on the ${entry.theme} stage; use at least ${MIN_BRAND_CONTRAST}:1.`,
    }));
}

/**
 * Validate the current editor values and build a profile. Errors block a
 * save; contrast warnings do not, because the user chooses the output theme.
 */
export function brandProfileFromInput(input: BrandProfileInput): {
  profile?: BrandProfile | undefined;
  issues: BrandIssue[];
} {
  const issues: BrandIssue[] = [];
  const accent = input.accent.trim().toLowerCase();
  const name = input.name?.trim();
  const rawLogoText = input.logoText;
  const logoText = rawLogoText?.trim() ?? '';
  const logoImage = input.logoImage === '' ? undefined : input.logoImage;
  const rightsHolder = input.rightsHolder.trim();

  if (!/^#[0-9a-f]{6}$/.test(accent)) {
    issues.push({
      code: 'invalid-accent',
      severity: 'error',
      message: 'Use a six-digit hex accent colour such as "#38bdf8".',
    });
  }
  if (name !== undefined && (name.length === 0 || name.length > 60)) {
    issues.push({
      code: 'invalid-name',
      severity: 'error',
      message: 'Brand name must be 1 to 60 characters when set.',
    });
  }
  if (rawLogoText !== undefined && rawLogoText.length > 0 && logoText.length === 0) {
    issues.push({
      code: 'invalid-logo',
      severity: 'error',
      message: 'Logo text cannot be blank.',
    });
  } else if (logoText.length > 40) {
    issues.push({
      code: 'invalid-logo',
      severity: 'error',
      message: 'Logo text must be 1 to 40 characters.',
    });
  } else if (
    [...logoText].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f;
    })
  ) {
    issues.push({
      code: 'invalid-logo',
      severity: 'error',
      message: 'Logo text cannot contain control characters.',
    });
  }
  if (!input.rightsConfirmed) {
    issues.push({
      code: 'rights-not-confirmed',
      severity: 'error',
      message: 'Confirm that you have the right to use this brand mark.',
    });
  }
  if (rightsHolder.length === 0 || rightsHolder.length > 80) {
    issues.push({
      code: 'missing-rights-holder',
      severity: 'error',
      message: 'Name the rights holder (1 to 80 characters).',
    });
  }
  if (issues.some((issue) => issue.severity === 'error')) return { issues };
  if (/^#[0-9a-f]{6}$/.test(accent)) issues.push(...contrastIssues(accent));

  const logo =
    logoText || logoImage
      ? {
          ...(logoText ? { text: logoText } : {}),
          ...(logoImage ? { image: logoImage } : {}),
          position: input.logoPosition ?? 'top-right',
        }
      : undefined;
  const parsed = brandProfileSchema.safeParse({
    schemaVersion: 1,
    ...(name ? { name } : {}),
    accent,
    font: input.font,
    ...(logo ? { logo } : {}),
    rights: { confirmed: true, holder: rightsHolder },
  });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path.join('.') ?? '';
    const code: BrandIssueCode = field.startsWith('rights')
      ? field.includes('holder')
        ? 'missing-rights-holder'
        : 'rights-not-confirmed'
      : field === 'accent'
        ? 'invalid-accent'
        : field === 'name'
          ? 'invalid-name'
          : 'invalid-logo';
    return {
      issues: [
        ...issues,
        {
          code,
          severity: 'error',
          message: first?.message ?? 'The brand profile is not valid.',
        },
      ],
    };
  }
  return { profile: parsed.data, issues };
}

/** Result of reading an untrusted brand JSON file in Studio. */
export interface BrandFileImport {
  brand: Brand;
  /** Present only when the file is a complete profile with confirmed rights. */
  profile?: BrandProfile | undefined;
  warnings: string[];
}

export type BrandFileImportResult =
  { ok: true; result: BrandFileImport } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse an untrusted JSON brand file for Studio import. Accepts a Journey
 * brand profile (`schemaVersion: 1` with rights) or a plain/wrapped brand
 * object. Nothing is saved here: the caller decides whether confirmed rights
 * allow saving a reusable browser profile.
 */
export function parseBrandImportJson(text: string): BrandFileImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: 'Brand file is not valid JSON.' };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'Brand file must contain a JSON object.' };
  }

  const looksLikeProfile = raw.schemaVersion !== undefined || raw.rights !== undefined;
  if (looksLikeProfile) {
    const parsed = brandProfileSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.length ? issue.path.join('.') : 'profile';
      return {
        ok: false,
        error: `Brand profile is invalid (${path}): ${issue?.message ?? 'check the values.'}`,
      };
    }
    const profile = parsed.data;
    return {
      ok: true,
      result: {
        brand: brandFromProfile(profile),
        profile,
        warnings: contrastIssues(profile.accent).map((issue) => issue.message),
      },
    };
  }

  const wrapped = isRecord(raw.brand) ? raw.brand : raw;
  const hasBrandValue =
    wrapped.name !== undefined ||
    wrapped.accent !== undefined ||
    wrapped.font !== undefined ||
    wrapped.logo !== undefined;
  if (!hasBrandValue) {
    return { ok: false, error: 'Brand file must contain a brand profile or brand values.' };
  }
  const candidate: Record<string, unknown> = { ...wrapped };
  if (typeof candidate.accent === 'string') {
    candidate.accent = candidate.accent.trim().toLowerCase();
  }
  const parsed = brandSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? issue.path.join('.') : 'brand';
    return {
      ok: false,
      error: `Brand values are invalid (${path}): ${issue?.message ?? 'check the values.'}`,
    };
  }
  const brand = parsed.data;
  return {
    ok: true,
    result: {
      brand,
      warnings: brand.accent ? contrastIssues(brand.accent).map((issue) => issue.message) : [],
    },
  };
}

/** The protocol brand value for a validated profile. */
export function brandFromProfile(profile: BrandProfile): Brand {
  return {
    ...(profile.name ? { name: profile.name } : {}),
    accent: profile.accent,
    font: profile.font,
    ...(profile.logo
      ? {
          logo: {
            ...(profile.logo.text ? { text: profile.logo.text } : {}),
            ...(profile.logo.image ? { image: profile.logo.image } : {}),
            ...(profile.logo.position ? { position: profile.logo.position } : {}),
          },
        }
      : {}),
  };
}

/** Load the saved profile, or null when storage is empty or the entry is invalid. */
export function loadBrandProfile(storage: BrandStorage | null): BrandProfile | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BRAND_PROFILE_CACHE_NAME);
    if (!raw) return null;
    const parsed = brandProfileSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Save a validated profile; returns false on an invalid profile or storage failure. */
export function saveBrandProfile(storage: BrandStorage | null, profile: BrandProfile): boolean {
  if (!storage) return false;
  const parsed = brandProfileSchema.safeParse(profile);
  if (!parsed.success) return false;
  try {
    storage.setItem(BRAND_PROFILE_CACHE_NAME, JSON.stringify(parsed.data));
    return true;
  } catch {
    return false;
  }
}

/** Remove the saved profile; storage failures are ignored. */
export function clearBrandProfile(storage: BrandStorage | null): void {
  try {
    storage?.removeItem(BRAND_PROFILE_CACHE_NAME);
  } catch {
    // A browser that blocks storage simply keeps nothing.
  }
}
