import {
  PRESENTATION_TEMPLATES,
  type JourneyProject,
  type PresentationElement,
} from '@journey/protocol';
import { useEffect, useState } from 'react';
import {
  brandFromProfile,
  brandProfileFromInput,
  clearBrandProfile,
  contrastIssues,
  loadBrandProfile,
  saveBrandProfile,
  type BrandProfile,
} from '../lib/brand-profile.js';

// min-w-0 lets a field shrink inside a flex row instead of forcing the page wide.
const fieldClass =
  'min-h-8 min-w-0 rounded-md border border-neutral-700 bg-neutral-950 px-2 py-1 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-neutral-700 px-1.5 py-0.5 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100 disabled:opacity-40';

let elementCounter = 0;
function newElementId(kind: string): string {
  elementCounter += 1;
  return `el-${kind}-${Date.now().toString(36)}-${elementCounter.toString(36)}`;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

const KIND_LABELS: Record<PresentationElement['kind'], string> = {
  title: 'Title card',
  end: 'End card',
  chapter: 'Chapter marker',
  caption: 'Caption',
  'lower-third': 'Lower third',
  callout: 'Callout',
  highlight: 'Highlight',
  step: 'Numbered step',
};

/** Kinds whose text is optional (a highlight can be bare). */
const OPTIONAL_TEXT: ReadonlyArray<PresentationElement['kind']> = ['highlight', 'step'];

/**
 * Structured presentation elements and brand configuration. Every change goes
 * through the project's own update path, so validation, persistence and
 * undo/redo are shared with the rest of the editor instead of reimplemented.
 */
export function PresentationElements({
  presentation,
  title,
  compositionMs,
  onChange,
}: {
  presentation: JourneyProject['presentation'];
  /** Project title, used by templates. */
  title: string;
  /** Approximate composition length, used to place template elements. */
  compositionMs: number;
  onChange: (patch: Partial<JourneyProject['presentation']>) => void;
}) {
  const elements = presentation.elements ?? [];
  const brand = presentation.brand;
  const [template, setTemplate] = useState(PRESENTATION_TEMPLATES[0]?.id ?? '');
  const [newKind, setNewKind] = useState<PresentationElement['kind']>('chapter');
  const [savedProfile, setSavedProfile] = useState<BrandProfile | null>(null);
  const [rightsHolder, setRightsHolder] = useState('');
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');

  const setElements = (next: PresentationElement[]) =>
    onChange({ elements: next.length === 0 ? undefined : next.slice(0, 40) });

  const update = (id: string, patch: Record<string, unknown>) =>
    setElements(
      elements.map((element) =>
        element.id === id ? ({ ...element, ...patch } as PresentationElement) : element,
      ),
    );

  const add = () => {
    const element = {
      id: newElementId(newKind),
      kind: newKind,
      ...(newKind === 'step' ? { index: 1 } : {}),
      ...(newKind === 'highlight' || newKind === 'callout'
        ? { region: { x: 100, y: 100, width: 400, height: 200 } }
        : {}),
      ...(OPTIONAL_TEXT.includes(newKind) ? {} : { text: KIND_LABELS[newKind] }),
    } as PresentationElement;
    setElements([...elements, element]);
  };

  const applyTemplate = () => {
    const chosen = PRESENTATION_TEMPLATES.find((entry) => entry.id === template);
    if (!chosen) return;
    const existing = new Set(elements.map((element) => element.id));
    const generated = chosen
      .build(title, compositionMs)
      .map((element) =>
        existing.has(element.id) ? { ...element, id: newElementId(element.kind) } : element,
      );
    setElements([...elements, ...generated]);
  };

  const setBrand = (patch: Partial<NonNullable<JourneyProject['presentation']['brand']>>) =>
    onChange({ brand: { ...brand, ...patch } });

  useEffect(() => {
    setSavedProfile(loadBrandProfile(browserStorage()));
  }, []);

  const currentContrast = brand?.accent ? contrastIssues(brand.accent) : [];

  const saveProfile = () => {
    const result = brandProfileFromInput({
      name: brand?.name,
      accent: brand?.accent ?? '#38bdf8',
      font: brand?.font ?? 'system',
      logoText: brand?.logo?.text,
      logoPosition: brand?.logo?.position ?? 'top-right',
      rightsHolder,
      rightsConfirmed,
    });
    if (!result.profile) {
      setProfileMessage(result.issues.map((issue) => issue.message).join(' '));
      return;
    }
    if (!saveBrandProfile(browserStorage(), result.profile)) {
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
    onChange({ brand: brandFromProfile(savedProfile) });
    setProfileMessage('Applied saved brand profile.');
  };

  const removeProfile = () => {
    clearBrandProfile(browserStorage());
    setSavedProfile(null);
    setProfileMessage('Removed saved brand profile.');
  };

  return (
    <div className="grid min-w-0 gap-3 rounded-md border border-neutral-800 bg-neutral-900/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-neutral-400">
          Presentation elements ({elements.length})
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="New element kind"
            className={fieldClass}
            value={newKind}
            onChange={(event) => setNewKind(event.target.value as PresentationElement['kind'])}
          >
            {Object.entries(KIND_LABELS).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          <button type="button" className={smallButtonClass} onClick={add}>
            Add element
          </button>
        </div>
      </div>

      {elements.length === 0 ? (
        <p className="text-xs text-neutral-400">
          No overlays yet. Add one, or apply a template below.
        </p>
      ) : (
        <ul className="grid gap-2">
          {elements.map((element, index) => {
            // Fields are chosen by kind, not by which optional key happens to
            // exist: a title can always gain a subtitle and a step its text.
            const hasSubtitle =
              element.kind === 'title' || element.kind === 'end' || element.kind === 'lower-third';
            const region =
              element.kind === 'callout' || element.kind === 'highlight'
                ? element.region
                : undefined;
            return (
              <li
                key={element.id}
                className="grid gap-2 rounded border border-neutral-800 bg-neutral-950/60 p-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-24 text-xs font-medium text-neutral-300">
                    {KIND_LABELS[element.kind]}
                  </span>
                  <input
                    aria-label={`Element ${index + 1} text`}
                    className={`${fieldClass} min-w-40 flex-1`}
                    placeholder="Text"
                    value={'text' in element ? (element.text ?? '') : ''}
                    onChange={(event) => update(element.id, { text: event.target.value })}
                  />
                  {hasSubtitle && (
                    <input
                      aria-label={`Element ${index + 1} subtitle`}
                      className={`${fieldClass} min-w-32 flex-1`}
                      placeholder="Subtitle"
                      value={'subtitle' in element ? (element.subtitle ?? '') : ''}
                      onChange={(event) =>
                        update(element.id, {
                          subtitle: event.target.value === '' ? undefined : event.target.value,
                        })
                      }
                    />
                  )}
                  {element.kind === 'step' && (
                    <label className="flex items-center gap-1 text-xs text-neutral-400">
                      Number
                      <input
                        aria-label={`Element ${index + 1} number`}
                        type="number"
                        min={1}
                        max={99}
                        className={`${fieldClass} w-20`}
                        value={element.index}
                        onChange={(event) =>
                          update(element.id, {
                            index: clamp(Number(event.target.value), 1, 99),
                          })
                        }
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove element ${index + 1}`}
                    className={smallButtonClass}
                    onClick={() => setElements(elements.filter((entry) => entry.id !== element.id))}
                  >
                    ✕
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                  <label className="flex items-center gap-1">
                    From (ms)
                    <input
                      aria-label={`Element ${index + 1} start`}
                      type="number"
                      min={0}
                      max={3_600_000}
                      step={100}
                      className={`${fieldClass} w-24`}
                      disabled={element.anchor === 'end'}
                      value={element.fromMs ?? 0}
                      onChange={(event) =>
                        update(element.id, {
                          fromMs: clamp(Number(event.target.value), 0, 3_600_000),
                        })
                      }
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    Hold (ms)
                    <input
                      aria-label={`Element ${index + 1} duration`}
                      type="number"
                      min={100}
                      max={120_000}
                      step={100}
                      className={`${fieldClass} w-24`}
                      placeholder="default"
                      value={element.durationMs ?? ''}
                      onChange={(event) =>
                        update(element.id, {
                          durationMs:
                            event.target.value === ''
                              ? undefined
                              : clamp(Number(event.target.value), 100, 120_000),
                        })
                      }
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    Anchor
                    <select
                      aria-label={`Element ${index + 1} anchor`}
                      className={fieldClass}
                      value={element.anchor ?? 'start'}
                      onChange={(event) =>
                        update(element.id, {
                          anchor: event.target.value === 'start' ? undefined : 'end',
                        })
                      }
                    >
                      <option value="start">start</option>
                      <option value="end">end</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1">
                    Layer
                    <input
                      aria-label={`Element ${index + 1} layer`}
                      type="number"
                      min={0}
                      max={20}
                      className={`${fieldClass} w-16`}
                      value={element.layer ?? 0}
                      onChange={(event) =>
                        update(element.id, { layer: clamp(Number(event.target.value), 0, 20) })
                      }
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    X
                    <input
                      aria-label={`Element ${index + 1} X`}
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      className={`${fieldClass} w-16`}
                      value={element.x ?? ''}
                      placeholder="auto"
                      onChange={(event) =>
                        update(element.id, {
                          x:
                            event.target.value === ''
                              ? undefined
                              : clamp(Number(event.target.value), 0, 1),
                        })
                      }
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    Y
                    <input
                      aria-label={`Element ${index + 1} Y`}
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      className={`${fieldClass} w-16`}
                      value={element.y ?? ''}
                      placeholder="auto"
                      onChange={(event) =>
                        update(element.id, {
                          y:
                            event.target.value === ''
                              ? undefined
                              : clamp(Number(event.target.value), 0, 1),
                        })
                      }
                    />
                  </label>
                </div>

                {region && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                    <span>Region (viewport px)</span>
                    {(['x', 'y', 'width', 'height'] as const).map((field) => (
                      <label key={field} className="flex items-center gap-1">
                        {field}
                        <input
                          aria-label={`Element ${index + 1} region ${field}`}
                          type="number"
                          min={field === 'width' || field === 'height' ? 1 : 0}
                          className={`${fieldClass} w-20`}
                          value={region[field]}
                          onChange={(event) =>
                            update(element.id, {
                              region: {
                                ...region,
                                [field]: clamp(
                                  Number(event.target.value),
                                  field === 'width' || field === 'height' ? 1 : 0,
                                  20_000,
                                ),
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Presentation template"
          className={`${fieldClass} w-full sm:w-auto`}
          value={template}
          onChange={(event) => setTemplate(event.target.value)}
        >
          {PRESENTATION_TEMPLATES.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
        <button type="button" className={smallButtonClass} onClick={applyTemplate}>
          Apply template
        </button>
        <span className="text-xs text-neutral-400">
          {PRESENTATION_TEMPLATES.find((entry) => entry.id === template)?.description}
        </span>
      </div>

      <div className="grid gap-2 border-t border-neutral-800 pt-2 sm:grid-cols-2 xl:grid-cols-4">
        <label className="grid gap-1 text-xs text-neutral-400">
          Brand name
          <input
            aria-label="Brand name"
            className={fieldClass}
            placeholder="Your product"
            value={brand?.name ?? ''}
            onChange={(event) =>
              setBrand({ name: event.target.value === '' ? undefined : event.target.value })
            }
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          Accent colour
          <input
            aria-label="Brand accent colour"
            type="color"
            className="h-8 w-full rounded border border-neutral-700 bg-neutral-950"
            value={brand?.accent ?? '#38bdf8'}
            onChange={(event) => setBrand({ accent: event.target.value })}
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          Typography
          <select
            aria-label="Brand font"
            className={fieldClass}
            value={brand?.font ?? 'system'}
            onChange={(event) =>
              setBrand({
                font:
                  event.target.value === 'system'
                    ? undefined
                    : (event.target.value as 'serif' | 'mono'),
              })
            }
          >
            <option value="system">System</option>
            <option value="serif">Serif</option>
            <option value="mono">Monospace</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          Logo text
          <input
            aria-label="Logo text"
            className={fieldClass}
            placeholder="None"
            value={brand?.logo?.text ?? ''}
            onChange={(event) =>
              setBrand({
                logo:
                  event.target.value === ''
                    ? undefined
                    : { text: event.target.value, position: brand?.logo?.position },
              })
            }
          />
        </label>
        <label className="grid gap-1 text-xs text-neutral-400">
          Logo position
          <select
            aria-label="Logo position"
            className={fieldClass}
            // Position belongs to a logo that exists: without logo text there
            // is nothing to place, and choosing one must not invent a mark.
            disabled={!brand?.logo?.text}
            value={brand?.logo?.position ?? 'top-right'}
            onChange={(event) => {
              const text = brand?.logo?.text;
              if (!text) return;
              setBrand({
                logo: {
                  text,
                  position: event.target.value as
                    'top-left' | 'top-right' | 'bottom-left' | 'bottom-right',
                },
              });
            }}
          >
            <option value="top-left">top-left</option>
            <option value="top-right">top-right</option>
            <option value="bottom-left">bottom-left</option>
            <option value="bottom-right">bottom-right</option>
          </select>
        </label>
      </div>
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
          Brand profiles stay in this browser. Logo marks are text in schema version 1; check your
          right to use the mark before saving. Accent contrast is checked against the dark and light
          stages at 3:1.
        </p>
      </div>
      <p className="text-xs text-neutral-400">
        Elements are drawn over the stage in layer order and fade in and out. A highlight or callout
        region is in the application viewport's pixels at that moment.
      </p>
    </div>
  );
}
