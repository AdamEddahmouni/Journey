# Journey brand

## Idea

A journey is a path with a destination. The mark is a dotted, eased trail that ends at a cursor:
the product literally takes a pointer on a journey through an application and turns it into a story.

## Mark

- `journey-mark.svg` - app icon / avatar / favicon source (rounded tile).
- `journey-lockup.svg` - horizontal mark + wordmark for headers and documents.
- `social-preview.html` - 1280x640 GitHub social preview, rendered by `scripts/render-brand.mjs`.

Reference the mark as the favicon in Studio and as the avatar for the repository.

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
