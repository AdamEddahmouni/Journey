import {
  BRAND_LOGO_IMAGE_LIMITS,
  detectBrandLogoImageMimeType,
  PRESENTATION_TEMPLATES,
  validateBrandLogoImage,
  type JourneyProject,
  type PresentationElement,
} from '@journey/protocol';
import { useRef, useState } from 'react';
import type { LogoPosition } from '../lib/brand-profile.js';
import { BrandProfileControls } from './BrandProfileControls.js';

// min-w-0 lets a field shrink inside a flex row instead of forcing the page wide.
const fieldClass =
  'min-h-8 min-w-0 rounded-md border border-line-strong bg-input px-2 py-1 text-sm text-ink placeholder:text-muted focus:border-line-focus focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-line-strong px-1.5 py-0.5 text-xs text-secondary hover:border-line-hover hover:text-ink disabled:opacity-40';

let elementCounter = 0;
function newElementId(kind: string): string {
  elementCounter += 1;
  return `el-${kind}-${Date.now().toString(36)}-${elementCounter.toString(36)}`;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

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
  // Captions have their own dedicated list editor; keeping them out of the
  // generic rows avoids two editors for the same element.
  const overlays = elements.filter((element) => element.kind !== 'caption');
  const brand = presentation.brand;
  const brandRef = useRef(brand);
  brandRef.current = brand;
  const [template, setTemplate] = useState(PRESENTATION_TEMPLATES[0]?.id ?? '');
  const [newKind, setNewKind] = useState<PresentationElement['kind']>('chapter');
  const [logoImageMessage, setLogoImageMessage] = useState('');
  const selectedTemplate = PRESENTATION_TEMPLATES.find((entry) => entry.id === template);
  const remainingSlots = Math.max(0, 40 - elements.length);
  const templateCount = selectedTemplate?.build(title, compositionMs).length ?? 0;
  const canApplyTemplate =
    selectedTemplate !== undefined && templateCount > 0 && templateCount <= remainingSlots;

  const setElements = (next: PresentationElement[]) =>
    onChange({ elements: next.length === 0 ? undefined : next.slice(0, 40) });

  const update = (id: string, patch: Record<string, unknown>) =>
    setElements(
      elements.map((element) =>
        element.id === id ? ({ ...element, ...patch } as PresentationElement) : element,
      ),
    );

  const add = () => {
    if (elements.length >= 40) return;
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
    if (!selectedTemplate || !canApplyTemplate) return;
    const existing = new Set(elements.map((element) => element.id));
    const generated = selectedTemplate
      .build(title, compositionMs)
      .map((element) =>
        existing.has(element.id) ? { ...element, id: newElementId(element.kind) } : element,
      );
    setElements([...elements, ...generated]);
  };

  const setBrand = (patch: Partial<NonNullable<JourneyProject['presentation']['brand']>>) =>
    onChange({ brand: { ...brandRef.current, ...patch } });

  const updateLogo = (patch: {
    text?: string | undefined;
    image?: string | undefined;
    position?: LogoPosition | undefined;
  }) => {
    const currentLogo = brandRef.current?.logo;
    const text = 'text' in patch ? patch.text : currentLogo?.text;
    const image = 'image' in patch ? patch.image : currentLogo?.image;
    const position = patch.position ?? currentLogo?.position;
    if (!text && !image) {
      setBrand({ logo: undefined });
      return;
    }
    setBrand({
      logo: {
        ...(text ? { text } : {}),
        ...(image ? { image } : {}),
        ...(position ? { position } : {}),
      },
    });
  };

  const addLogoImage = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setLogoImageMessage('');
    const maxKiB = Math.round(BRAND_LOGO_IMAGE_LIMITS.maxBytes / 1024);
    if (file.size > BRAND_LOGO_IMAGE_LIMITS.maxBytes) {
      setLogoImageMessage(`Logo image is larger than ${maxKiB} KiB.`);
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const mimeType = detectBrandLogoImageMimeType(new Uint8Array(buffer));
      if (!mimeType) {
        setLogoImageMessage('Choose a PNG, JPEG or WebP image.');
        return;
      }
      // Use the detected type, not the browser's possibly empty file.type, so
      // the data URL always names the real asset format.
      const blob = new Blob([buffer], { type: mimeType });
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
        reader.readAsDataURL(blob);
      });
      const validation = validateBrandLogoImage(dataUrl);
      if (!validation.ok) {
        setLogoImageMessage(validation.error);
        return;
      }
      updateLogo({ image: dataUrl });
      setLogoImageMessage(`Added ${validation.image.width}x${validation.image.height} logo image.`);
    } catch {
      setLogoImageMessage('The logo image could not be read.');
    }
  };

  return (
    <div className="grid min-w-0 gap-3 rounded-md border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">
          Presentation elements ({overlays.length})
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="New element kind"
            className={fieldClass}
            value={newKind}
            onChange={(event) => setNewKind(event.target.value as PresentationElement['kind'])}
          >
            {Object.entries(KIND_LABELS)
              .filter(([kind]) => kind !== 'caption')
              .map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
          </select>
          <button
            type="button"
            className={smallButtonClass}
            onClick={add}
            disabled={elements.length >= 40}
          >
            Add element
          </button>
        </div>
      </div>

      {overlays.length === 0 ? (
        <p className="text-xs text-muted">
          No overlays yet. Add one, or apply a template below. Captions are edited in the caption
          list.
        </p>
      ) : (
        <ul className="grid gap-2">
          {overlays.map((element, index) => {
            // Fields are chosen by kind, not by which optional key happens to
            // exist: a title can always gain a subtitle and a step its text.
            const hasSubtitle =
              element.kind === 'title' || element.kind === 'end' || element.kind === 'lower-third';
            const region =
              element.kind === 'callout' || element.kind === 'highlight'
                ? element.region
                : undefined;
            return (
              <li key={element.id} className="grid gap-2 rounded border border-line bg-sunken p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-24 text-xs font-medium text-secondary">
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
                    <label className="flex items-center gap-1 text-xs text-muted">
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

                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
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
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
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
        <button
          type="button"
          className={smallButtonClass}
          onClick={applyTemplate}
          disabled={!canApplyTemplate}
          title={
            canApplyTemplate
              ? undefined
              : `This template needs ${templateCount} element slots; ${remainingSlots} ${remainingSlots === 1 ? 'remains' : 'remain'}.`
          }
        >
          Apply template
        </button>
        <span className="text-xs text-muted">
          {PRESENTATION_TEMPLATES.find((entry) => entry.id === template)?.description}
        </span>
      </div>

      <div className="grid gap-2 border-t border-line pt-2 sm:grid-cols-2 xl:grid-cols-4">
        <label className="grid gap-1 text-xs text-muted">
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
        <label className="grid gap-1 text-xs text-muted">
          Accent colour
          <input
            aria-label="Brand accent colour"
            type="color"
            className="h-8 w-full rounded border border-line-strong bg-input"
            value={brand?.accent ?? '#38bdf8'}
            onChange={(event) => setBrand({ accent: event.target.value })}
          />
        </label>
        <label className="grid gap-1 text-xs text-muted">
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
        <label className="grid gap-1 text-xs text-muted">
          Logo text
          <input
            aria-label="Logo text"
            className={fieldClass}
            placeholder="None"
            value={brand?.logo?.text ?? ''}
            onChange={(event) =>
              updateLogo({ text: event.target.value === '' ? undefined : event.target.value })
            }
          />
        </label>
        <label className="grid gap-1 text-xs text-muted">
          Logo position
          <select
            aria-label="Logo position"
            className={fieldClass}
            // Position belongs to a logo that exists: without text or image there
            // is nothing to place, and choosing one must not invent a mark.
            disabled={!brand?.logo?.text && !brand?.logo?.image}
            value={brand?.logo?.position ?? 'top-right'}
            onChange={(event) => updateLogo({ position: event.target.value as LogoPosition })}
          >
            <option value="top-left">top-left</option>
            <option value="top-right">top-right</option>
            <option value="bottom-left">bottom-left</option>
            <option value="bottom-right">bottom-right</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted sm:col-span-2">
          Logo image (PNG, JPEG or WebP; up to {Math.round(BRAND_LOGO_IMAGE_LIMITS.maxBytes / 1024)}{' '}
          KiB, {BRAND_LOGO_IMAGE_LIMITS.maxDimension} px per side and{' '}
          {BRAND_LOGO_IMAGE_LIMITS.maxPixels.toLocaleString('en-US')} pixels)
          <input
            aria-label="Logo image"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="w-full min-w-0 max-w-full text-xs text-secondary file:mr-2 file:rounded file:border file:border-line-strong file:bg-input file:px-2 file:py-1 file:text-xs file:text-strong"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void addLogoImage(file);
            }}
          />
        </label>
        {brand?.logo?.image && (
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <img
              alt="Brand logo preview"
              src={brand.logo.image}
              className="h-10 max-w-40 rounded border border-line-strong bg-input object-contain p-1"
            />
            <button
              type="button"
              className={smallButtonClass}
              onClick={() => {
                updateLogo({ image: undefined });
                setLogoImageMessage('Removed logo image.');
              }}
            >
              Remove logo image
            </button>
          </div>
        )}
        {logoImageMessage && (
          <p role="status" className="text-xs text-muted sm:col-span-2">
            {logoImageMessage}
          </p>
        )}
      </div>
      <BrandProfileControls brand={brand} onApply={(next) => onChange({ brand: next })} />
      <p className="text-xs text-muted">
        Elements are drawn over the stage in layer order and fade in and out. A highlight or callout
        region is in the application viewport's pixels at that moment.
      </p>
    </div>
  );
}
