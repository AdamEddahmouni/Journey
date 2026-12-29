import type { Brand } from '@journey/protocol';
import { useEffect, useState } from 'react';
import {
  brandFromProfile,
  brandProfileFromInput,
  browserBrandStorage,
  clearBrandProfile,
  contrastIssues,
  loadBrandProfile,
  saveBrandProfile,
  type BrandProfile,
} from '../lib/brand-profile.js';

const fieldClass =
  'min-h-8 min-w-0 rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-neutral-700 px-1.5 py-0.5 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100 disabled:opacity-40';

export interface BrandProfileControlsProps {
  brand: Brand | undefined;
  onApply: (brand: Brand) => void;
}

/** Local brand profile controls: rights declaration, contrast warnings, save, apply and remove. */
export function BrandProfileControls({ brand, onApply }: BrandProfileControlsProps) {
  const [savedProfile, setSavedProfile] = useState<BrandProfile | null>(null);
  const [rightsHolder, setRightsHolder] = useState('');
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');

  useEffect(() => {
    const saved = loadBrandProfile(browserBrandStorage());
    setSavedProfile(saved);
    if (saved) {
      setRightsHolder(saved.rights.holder);
      setRightsConfirmed(true);
    }
  }, []);

  const currentContrast = brand?.accent ? contrastIssues(brand.accent) : [];

  const saveProfile = () => {
    const result = brandProfileFromInput({
      name: brand?.name,
      accent: brand?.accent ?? '#38bdf8',
      font: brand?.font ?? 'system',
      logoText: brand?.logo?.text,
      logoImage: brand?.logo?.image,
      logoPosition: brand?.logo?.position ?? 'top-right',
      rightsHolder,
      rightsConfirmed,
    });
    if (!result.profile) {
      setProfileMessage(result.issues.map((issue) => issue.message).join(' '));
      return;
    }
    if (!saveBrandProfile(browserBrandStorage(), result.profile)) {
      setProfileMessage('Could not save the brand profile in this browser.');
      return;
    }
    setSavedProfile(result.profile);
    const warnings = result.issues.filter((issue) => issue.severity === 'warning');
    setProfileMessage(
      warnings.length === 0
        ? 'Saved brand profile.'
        : `Saved with warnings: ${warnings.map((issue) => issue.message).join(' ')}`,
    );
  };

  const applySavedProfile = () => {
    if (!savedProfile) return;
    onApply(brandFromProfile(savedProfile));
    setRightsHolder(savedProfile.rights.holder);
    setRightsConfirmed(true);
    setProfileMessage('Applied saved brand profile.');
  };

  const removeProfile = () => {
    clearBrandProfile(browserBrandStorage());
    setSavedProfile(null);
    setProfileMessage('Removed saved brand profile.');
  };

  return (
    <div className="grid gap-2 border-t border-neutral-800 pt-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs text-neutral-400">
          Rights holder
          <input
            aria-label="Brand rights holder"
            className={fieldClass}
            placeholder="Your company or name"
            value={rightsHolder}
            onChange={(event) => setRightsHolder(event.target.value)}
          />
        </label>
        <label className="flex items-start gap-2 text-xs text-neutral-400">
          <input
            aria-label="Confirm brand rights"
            type="checkbox"
            className="mt-0.5"
            checked={rightsConfirmed}
            onChange={(event) => setRightsConfirmed(event.target.checked)}
          />
          <span>I have the right to use this brand mark</span>
        </label>
      </div>
      {currentContrast.map((issue) => (
        <p key={issue.theme} role="status" className="text-xs text-amber-300">
          {issue.message}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={smallButtonClass} onClick={saveProfile}>
          Save brand profile
        </button>
        <button
          type="button"
          className={smallButtonClass}
          disabled={!savedProfile}
          onClick={applySavedProfile}
        >
          Apply saved brand
        </button>
        <button
          type="button"
          className={smallButtonClass}
          disabled={!savedProfile}
          onClick={removeProfile}
        >
          Remove saved brand
        </button>
        {profileMessage && (
          <span role="status" className="text-xs text-neutral-400">
            {profileMessage}
          </span>
        )}
      </div>
      <p className="text-xs text-neutral-400">
        Brand profiles stay in this browser, including any embedded logo image. Check your right to
        use the mark before saving. Accent contrast is checked against the dark and light stages at
        3:1.
      </p>
    </div>
  );
}
