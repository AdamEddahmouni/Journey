# Journey brand

## Idea

A journey is a path with a destination. The mark is a dotted, eased trail that ends at a cursor:
the product literally takes a pointer on a journey through an application and turns it into a story.

## Sources

- `journey-mark.svg` - app icon / avatar / favicon source (rounded tile).
- `journey-lockup.svg` - horizontal mark + wordmark for dark headers and documents.
- `journey-lockup-light.svg` - the same lockup for light backgrounds (ink wordmark).
- `journey-mark-mono.svg` - one-colour trail-and-cursor stamp (`currentColor`).
- `social-preview.html` - 1280x640 GitHub social preview.
- `readme-hero.html` - 1280x420 README hero.
- `docs-header.html` - 1280x320 documentation header.
- `release-artwork.html` - 1600x900 release artwork.
- `social-cards.html`, `video-titles.html`, `architecture.html`, `differentiation.html` - supporting
  layouts for social cards, video titles and architecture or positioning visuals.
- `logo-motion.html` - motion study for the mark and lockup.
- `frames/` - product frames used by the HTML templates.
- `motion-identity.md` - how the brand moves (and what it must not do).
- `review.md` - historical v0.2.0 brand review package.
- `brand.md` - this guide.
- [Journey x Blood campaign collection](journey-blood/README.md) - separate draft crossover artwork intake.

`node scripts/render-brand.mjs` renders the identity assets into `.github/assets/`:
`social-preview.png`, `mark.png`, `favicon-128.png`, `readme-hero.png`, `docs-header.png` and
`release-artwork.png`. Other images under `.github/assets/` are product captures or animations
(`demo-frame.png`, `demo.gif`, `grafana-highlight.gif`, `studio.png`) and are not produced by that
script. The SVG/HTML files here are the originals and should be edited instead.

## Palette

| Token       | Hex       | Use                                        |
| ----------- | --------- | ------------------------------------------ |
| Ink         | `#070B10` | Primary background, dark stage             |
| Surface     | `#121B25` | Cards, panels, mark tile                   |
| Fog         | `#7C8794` | Secondary text                             |
| Paper       | `#F3F5F7` | Primary text, cursor                       |
| Signal      | `#65D6E8` | Accent: trail, highlights, progress, focus |
| Signal deep | `#2B7F92` | Gradient start, hover states               |

Signal is the only saturated color. Everything else is neutral so the product's own
screenshots provide the color.

## Typography

System UI stack: `'Segoe UI', ui-sans-serif, system-ui, sans-serif`. Tight tracking on the
wordmark (−4 at 120 px), normal tracking for body text. No custom font dependency.

## Voice

Direct, technical, calm. Describe what the product does, not how revolutionary it is. Prefer
concrete numbers and verbs. Avoid exclamation marks.

## Usage

- Clear space around the mark: at least half the tile's corner radius.
- Minimum mark size: 20 px.
- Do not recolor the tile, stretch the mark, or place the cursor outside the tile.
- On dark backgrounds use the mark as-is; the tile carries its own background.
