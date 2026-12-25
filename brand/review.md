# Brand review package (v0.2.0)

<!-- docs-status:historical -->

> **Historical record.** This is the v0.2.0 brand review package. Its open decisions are not
> current status; see [brand.md](brand.md).

A concise summary for the founder. Everything here is local: nothing was published,
deployed or sent anywhere.

## What was produced

| Asset           | Source                           | Rendered output                              | Use                   |
| --------------- | -------------------------------- | -------------------------------------------- | --------------------- |
| Mark (tile)     | `brand/journey-mark.svg`         | `.github/assets/mark.png`, `favicon-128.png` | Avatar, favicon, docs |
| Lockup, dark    | `brand/journey-lockup.svg`       | -                                            | Dark headers          |
| Lockup, light   | `brand/journey-lockup-light.svg` | -                                            | Light backgrounds     |
| Mark, mono      | `brand/journey-mark-mono.svg`    | -                                            | One-colour stamps     |
| Social preview  | `brand/social-preview.html`      | `.github/assets/social-preview.png`          | Repository preview    |
| README hero     | `brand/readme-hero.html`         | `.github/assets/readme-hero.png`             | README                |
| Docs header     | `brand/docs-header.html`         | `.github/assets/docs-header.png`             | Documentation         |
| Release artwork | `brand/release-artwork.html`     | `.github/assets/release-artwork.png`         | Release notes         |
| Motion identity | `brand/motion-identity.md`       | -                                            | Design guidance       |

Regenerate the identity PNGs with:

```sh
node scripts/render-brand.mjs
```

## Direction

The existing identity was kept: dotted trail into a cursor, Ink and Signal,
technical editorial tone, no gradient decoration beyond the trail. New work
refines execution rather than replacing the mark:

- One saturated colour (Signal); everything else neutral so product screenshots
  carry the colour.
- System UI type only - no font is bundled, so there is no font licence to clear.
- Artwork is geometric SVG built from the mark's own language, not generated
  imagery.

## Rights and provenance

- All new SVG/HTML artwork was made in this repository from the existing mark geometry.
- No third-party icons, fonts, stock images or generated images are included.
- Product screenshots used on the site remain Journey's own imagery.

## Open founder decisions

1. Approve the refined direction, or name what should change (mark proportions,
   hero composition, release artwork).
2. Approve use of the mark as the repository avatar and the social preview image.
3. Final licence approval is separate (`docs/release/`), but release artwork
   should not be published before it.
