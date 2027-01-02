import { describe, expect, it } from 'vitest';
import {
  BRAND_PROFILE_CACHE_NAME,
  brandContrast,
  brandFromProfile,
  browserBrandStorage,
  brandProfileFromInput,
  clearBrandProfile,
  contrastIssues,
  contrastRatio,
  loadBrandProfile,
  parseBrandImportJson,
  saveBrandProfile,
  type BrandProfileInput,
  type BrandStorage,
} from './brand-profile.js';

const PNG_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC';

const validInput: BrandProfileInput = {
  name: 'Atlas',
  accent: '#38BDF8',
  font: 'serif',
  logoText: 'Atlas',
  logoPosition: 'bottom-left',
  rightsHolder: 'Atlas Studio',
  rightsConfirmed: true,
};

class MemoryStorage implements BrandStorage {
  values = new Map<string, string>();
  failWrites = false;

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe('brand profile validation', () => {
  it('computes WCAG contrast ratios and warns on low accent contrast', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('not-a-colour', '#ffffff')).toBeNull();
    expect(brandContrast('nope')).toEqual([]);

    const darkFailure = brandContrast('#111111');
    expect(darkFailure.find((entry) => entry.theme === 'dark')?.sufficient).toBe(false);
    expect(darkFailure.find((entry) => entry.theme === 'light')?.sufficient).toBe(true);
    const warnings = contrastIssues('#111111');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ code: 'low-contrast', severity: 'warning', theme: 'dark' });
    expect(warnings[0]?.message).toContain('at least 3:1');
    expect(contrastIssues('#777777')).toEqual([]);
  });

  it('builds a normalized profile and keeps contrast warnings non-blocking', () => {
    const result = brandProfileFromInput({ ...validInput, accent: '#FF8800' });
    expect(result.issues.some((issue) => issue.severity === 'error')).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'low-contrast')).toBe(true);
    expect(result.profile).toEqual({
      schemaVersion: 1,
      name: 'Atlas',
      accent: '#ff8800',
      font: 'serif',
      logo: { text: 'Atlas', position: 'bottom-left' },
      rights: { confirmed: true, holder: 'Atlas Studio' },
    });
    expect(result.profile && brandFromProfile(result.profile)).toEqual({
      name: 'Atlas',
      accent: '#ff8800',
      font: 'serif',
      logo: { text: 'Atlas', position: 'bottom-left' },
    });
  });

  it('rejects an invalid accent, logo or rights declaration without a profile', () => {
    const badAccent = brandProfileFromInput({ ...validInput, accent: 'blue' });
    expect(badAccent.profile).toBeUndefined();
    expect(badAccent.issues.map((issue) => issue.code)).toContain('invalid-accent');

    const badLogo = brandProfileFromInput({ ...validInput, logoText: 'x'.repeat(41) });
    expect(badLogo.profile).toBeUndefined();
    expect(badLogo.issues.map((issue) => issue.code)).toContain('invalid-logo');

    const controlLogo = brandProfileFromInput({ ...validInput, logoText: 'Atlas\nMark' });
    expect(controlLogo.profile).toBeUndefined();
    expect(controlLogo.issues.map((issue) => issue.code)).toContain('invalid-logo');

    const noRights = brandProfileFromInput({ ...validInput, rightsConfirmed: false });
    expect(noRights.profile).toBeUndefined();
    expect(noRights.issues.map((issue) => issue.code)).toContain('rights-not-confirmed');

    const noHolder = brandProfileFromInput({ ...validInput, rightsHolder: '  ' });
    expect(noHolder.profile).toBeUndefined();
    expect(noHolder.issues.map((issue) => issue.code)).toContain('missing-rights-holder');

    const noLogo = brandProfileFromInput({ ...validInput, logoText: '' });
    expect(noLogo.profile?.logo).toBeUndefined();

    const blankLogo = brandProfileFromInput({ ...validInput, logoText: '   ' });
    expect(blankLogo.profile).toBeUndefined();
    expect(blankLogo.issues.map((issue) => issue.code)).toContain('invalid-logo');
  });

  it('stores an embedded logo image alone or with text', () => {
    const imageOnly = brandProfileFromInput({
      ...validInput,
      logoText: '',
      logoImage: PNG_URL,
      accent: '#777777',
    });
    expect(imageOnly.issues).toEqual([]);
    expect(imageOnly.profile?.logo).toEqual({ image: PNG_URL, position: 'bottom-left' });
    expect(imageOnly.profile && brandFromProfile(imageOnly.profile)).toEqual({
      name: 'Atlas',
      accent: '#777777',
      font: 'serif',
      logo: { image: PNG_URL, position: 'bottom-left' },
    });

    const both = brandProfileFromInput({ ...validInput, logoImage: PNG_URL });
    expect(both.profile?.logo).toEqual({
      text: 'Atlas',
      image: PNG_URL,
      position: 'bottom-left',
    });
  });

  it('rejects an invalid logo image asset', () => {
    for (const logoImage of [
      'https://example.test/logo.png',
      'data:image/svg+xml;base64,PHN2Zy8+',
      `data:image/jpeg;base64,${PNG_URL.split(',')[1]}`,
      'data:image/png;base64,AAAA',
    ]) {
      const result = brandProfileFromInput({ ...validInput, logoText: '', logoImage });
      expect(result.profile, logoImage).toBeUndefined();
      expect(
        result.issues.map((issue) => issue.code),
        logoImage,
      ).toContain('invalid-logo');
    }
  });
});

describe('brand file import', () => {
  it('imports a Journey brand profile with confirmed rights and contrast warnings', () => {
    const result = parseBrandImportJson(
      JSON.stringify({
        schemaVersion: 1,
        name: 'Atlas',
        accent: '#111111',
        font: 'serif',
        logo: { image: PNG_URL, position: 'bottom-left' },
        rights: { confirmed: true, holder: 'Atlas Studio' },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.profile).toEqual({
      schemaVersion: 1,
      name: 'Atlas',
      accent: '#111111',
      font: 'serif',
      logo: { image: PNG_URL, position: 'bottom-left' },
      rights: { confirmed: true, holder: 'Atlas Studio' },
    });
    expect(result.result.brand).toEqual({
      name: 'Atlas',
      accent: '#111111',
      font: 'serif',
      logo: { image: PNG_URL, position: 'bottom-left' },
    });
    expect(result.result.warnings).toHaveLength(1);
    expect(result.result.warnings[0]).toContain('contrast on the dark stage');
  });

  it('imports plain and wrapped brand objects without a saved profile', () => {
    const plain = parseBrandImportJson(
      JSON.stringify({ name: 'Plain', accent: '#777777', font: 'mono' }),
    );
    expect(plain).toEqual({
      ok: true,
      result: {
        brand: { name: 'Plain', accent: '#777777', font: 'mono' },
        warnings: [],
      },
    });
    const wrapped = parseBrandImportJson(
      JSON.stringify({ brand: { accent: '#111111', logo: { text: 'W' } } }),
    );
    expect(wrapped.ok).toBe(true);
    if (!wrapped.ok) return;
    expect(wrapped.result.brand).toEqual({ accent: '#111111', logo: { text: 'W' } });
    expect(wrapped.result.profile).toBeUndefined();
    expect(wrapped.result.warnings[0]).toContain('contrast on the dark stage');
  });

  it('rejects invalid JSON, empty files, invalid values and incomplete profiles', () => {
    for (const [text, pattern] of [
      ['{not json', /not valid JSON/],
      ['[]', /JSON object/],
      ['{}', /profile or brand values/],
      [JSON.stringify({ accent: 'blue' }), /Brand values are invalid \(accent\)/],
      [
        JSON.stringify({ logo: { image: 'https://example.test/logo.png' } }),
        /Brand values are invalid/,
      ],
      [JSON.stringify({ schemaVersion: 2, accent: '#123456' }), /Brand profile is invalid/],
      [
        JSON.stringify({
          schemaVersion: 1,
          accent: '#123456',
          font: 'system',
          rights: { confirmed: false, holder: 'Atlas' },
        }),
        /Brand profile is invalid/,
      ],
    ] as const) {
      const result = parseBrandImportJson(text);
      expect(result.ok, text).toBe(false);
      if (!result.ok) expect(result.error, text).toMatch(pattern);
    }
  });
});

describe('brand profile storage', () => {
  const { profile } = brandProfileFromInput(validInput);
  if (!profile) throw new Error('test fixture must build a valid profile');

  it('round-trips a validated profile and clears it', () => {
    const storage = new MemoryStorage();
    expect(loadBrandProfile(storage)).toBeNull();
    expect(saveBrandProfile(storage, profile)).toBe(true);
    expect(loadBrandProfile(storage)).toEqual(profile);
    expect(storage.getItem(BRAND_PROFILE_CACHE_NAME)).toContain('"schemaVersion":1');
    clearBrandProfile(storage);
    expect(loadBrandProfile(storage)).toBeNull();
  });

  it('rejects damaged stored entries instead of reconstructing them', () => {
    const storage = new MemoryStorage();
    storage.setItem(BRAND_PROFILE_CACHE_NAME, '{not json');
    expect(loadBrandProfile(storage)).toBeNull();
    storage.setItem(BRAND_PROFILE_CACHE_NAME, JSON.stringify({ ...profile, schemaVersion: 2 }));
    expect(loadBrandProfile(storage)).toBeNull();
    storage.setItem(
      BRAND_PROFILE_CACHE_NAME,
      JSON.stringify({ ...profile, rights: { confirmed: false, holder: 'Atlas' } }),
    );
    expect(loadBrandProfile(storage)).toBeNull();
    storage.setItem(BRAND_PROFILE_CACHE_NAME, JSON.stringify({ ...profile, accent: 'blue' }));
    expect(loadBrandProfile(storage)).toBeNull();
    storage.setItem(BRAND_PROFILE_CACHE_NAME, JSON.stringify({ ...profile, logo: { text: '' } }));
    expect(loadBrandProfile(storage)).toBeNull();
    storage.setItem(
      BRAND_PROFILE_CACHE_NAME,
      JSON.stringify({
        ...profile,
        logo: { image: 'https://example.test/logo.png', position: 'top-right' },
      }),
    );
    expect(loadBrandProfile(storage)).toBeNull();
  });

  it('round-trips a saved logo image profile', () => {
    const { profile: imageProfile } = brandProfileFromInput({
      ...validInput,
      logoText: '',
      logoImage: PNG_URL,
    });
    if (!imageProfile) throw new Error('test fixture must build a valid image profile');
    const storage = new MemoryStorage();
    expect(saveBrandProfile(storage, imageProfile)).toBe(true);
    expect(loadBrandProfile(storage)).toEqual(imageProfile);
    expect(storage.getItem(BRAND_PROFILE_CACHE_NAME)).toContain('data:image/png;base64,');
  });

  it('does not throw when storage is missing or blocked', () => {
    expect(loadBrandProfile(null)).toBeNull();
    expect(saveBrandProfile(null, profile)).toBe(false);
    expect(() => clearBrandProfile(null)).not.toThrow();
    const blocked = Object.defineProperty({}, 'localStorage', {
      get() {
        throw new Error('SecurityError');
      },
    });
    expect(browserBrandStorage(blocked)).toBeNull();
    expect(browserBrandStorage(undefined)).toBeNull();
    const memory = new MemoryStorage();
    expect(browserBrandStorage({ localStorage: memory })).toBe(memory);

    const storage = new MemoryStorage();
    storage.failWrites = true;
    expect(saveBrandProfile(storage, profile)).toBe(false);
    expect(
      saveBrandProfile(storage, { ...profile, accent: 'not-a-colour' } as typeof profile),
    ).toBe(false);
  });
});
