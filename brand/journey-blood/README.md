# Journey × Blood campaign collection

This is the dedicated crossover artwork intake, catalog, and distribution plan. It supplements the [Journey brand identity](../brand.md); it does not replace the product mark, default palette, README artwork, production interface, or release qualification.

**Status: draft / original files pending.** All twelve supplied concepts were reviewed from their previews. The [asset manifest](assets.json) records the original filenames and sizes returned by the attachment service, intended repository paths, accessible descriptions, placements, and verification state. No original image bytes are claimed to be present until the manifest records a verified import. No public release is announced by this collection.

## Collection

| ID      | Artwork                   | Intended repository path                           | Recommended placement                             |
| ------- | ------------------------- | -------------------------------------------------- | ------------------------------------------------- |
| jx-b-01 | Hero wordmark — liquid    | `originals/cinematic/liquid-wordmark.webp`         | Trailer title / cinematic title card              |
| jx-b-02 | Cursor in liquid          | `originals/cinematic/liquid-cursor.webp`           | Teaser still / engineering crossover              |
| jx-b-03 | Journey mascot — liquid   | `originals/community/liquid-mascot.webp`           | Community and character-led posts                 |
| jx-b-04 | Signal through liquid     | `originals/cinematic/liquid-crossing.webp`         | Crossover explainer / transition                  |
| jx-b-05 | Luminous crossover lockup | `originals/identity/luminous-lockup.webp`          | Release header / trailer end card                 |
| jx-b-06 | Split typography poster   | `originals/editorial/split-typography.webp`        | Launch announcement alternate                     |
| jx-b-07 | Fractured monolith        | `originals/cinematic/fractured-monolith.webp`      | Countdown teaser / transition                     |
| jx-b-08 | Cursor evolution          | `originals/cinematic/cursor-evolution.webp`        | Engine crossover explainer                        |
| jx-b-09 | Make it move              | `originals/editorial/make-it-move.webp`            | Primary social announcement                       |
| jx-b-10 | Crossover ring lockup     | `originals/identity/crossover-ring.webp`           | Launch poster / end title                         |
| jx-b-11 | Two engines, one Journey  | `originals/editorial/two-engines-one-journey.webp` | Technical reveal headline — requires claim review |
| jx-b-12 | Stacked brand lockup      | `originals/editorial/stacked-brand-lockup.webp`    | Announcement alternate / editorial banner         |

The `originals/` directory is created by the intake command when the exact original WebP files become available. The catalog intentionally has no dead image links or substitute artwork.

## Creative direction

- **Identity:** retain Journey's established cyan dotted trajectory and cursor, pairing it with the crossover's saturated red and high-contrast black/ivory editorial treatment.
- **Cinematic:** glossy, translucent red liquid, controlled reflections and dark negative space. Motion should have a clear path and endpoint. Use the liquid only as an abstract graphic material; do not imply actual violence.
- **Editorial:** large condensed display typography, intentional black/red splits, ivory titles, and cyan trail accents. Preserve legibility and the source composition.
- **Community:** the cursor character is a campaign mascot, not a replacement product logo.
- **Palette proposal:** Journey Signal `#65D6E8` (the existing canonical brand color), campaign red `#E71923`, near-black `#090909`, and warm ivory `#F3EDE1`. The campaign-specific values are design recommendations, not measured samples or changes to the core product identity.
- **Copy:** “Make it move.” is a candidate creative tagline. “Two engines. One Journey.” is artwork copy, not a verified technical claim; review the actual integration, architecture and supported feature matrix before public use.

## Distribution plan

| Surface                          | Target canvas | Preferred artwork                       | Treatment                                                       |
| -------------------------------- | ------------- | --------------------------------------- | --------------------------------------------------------------- |
| GitHub repository social preview | 1280 × 640    | Luminous lockup / split typography      | Recompose to 2:1; keep text in a safe center region             |
| GitHub release / release notes   | 1600 × 900    | Make it move / luminous lockup          | Preserve the native 16:9 composition                            |
| X and LinkedIn announcement      | 1600 × 900    | Make it move / split typography         | Preserve title, cursor and tagline; mobile readability check    |
| Square social                    | 1080 × 1080   | Liquid cursor / mascot / crossover ring | Recompose, not a blind central crop                             |
| Vertical social                  | 1080 × 1920   | Fractured monolith / liquid cursor      | Recompose the object and type for portrait; avoid text clipping |
| Trailer title                    | 1920 × 1080   | Liquid wordmark / luminous lockup       | Hold for reading, then transition to real product footage       |

These are proposed delivery sizes and creative choices. They are not exports already generated or platform-required dimensions. Do not stretch or destructively crop the original graphics. Keep each derivative in a separate `exports/<surface>/` directory and record its source ID, output dimensions, edit method, and checksum.

## Original intake and validation

Use the original twelve WebP files, unmodified, with their supplied numeric filenames. The intake tool uses only Node's built-in modules, checks each expected filename and byte count, verifies a WebP header and 16:9 dimensions, calculates SHA-256, and writes the descriptive assets to their intended paths. It refuses partial imports, files that do not match the expected metadata, and conflicting destination bytes.

```sh
node brand/journey-blood/intake.mjs import /path/to/original-artwork
node brand/journey-blood/intake.mjs check
```

The structural checks are not a full WebP decode or visual review. Run the intake regression tests with `node --test brand/journey-blood/intake.test.mjs`. The default check reports pending intake without pretending artwork exists. For the release gate use:

```sh
node brand/journey-blood/intake.mjs check --require-complete
```

Keep any revised source or alternative format separate; don't overwrite a verified original under the same ID. After originals are received, add a review of real pixels at full resolution and mobile size; record source rights and any third-party attribution required. The manifest is not a license grant.

## Release gate

- [ ] Exact originals imported, content validated, and all 12 SHA-256 digests recorded.
- [ ] Pixel inspection and crop-safe channel variants reviewed.
- [ ] Artwork origin, permissions, and permissible usage confirmed by the project maintainer.
- [ ] Technical crossover wording checked against the qualified integration and release notes; do not advertise unverified capabilities.
- [ ] Maintainer approves publication and final placement. Only then change main README or repository social preview, publish a release, or use externally shared announcement assets.

No code, runtime behavior, product branding defaults, release version or repository settings are changed by this draft.
