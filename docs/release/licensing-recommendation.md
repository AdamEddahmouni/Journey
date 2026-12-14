# License recommendation (draft for founder approval)

Status: **no license is selected.** The repository stays private until the founder
decides. This document prepares the decision; it does not make it.

## Candidates

| License    | Text (candidate material)                        | Patent grant              | Notice duties           | Friction                  |
| ---------- | ------------------------------------------------ | ------------------------- | ----------------------- | ------------------------- |
| Apache-2.0 | `docs/release/license-candidates/APACHE-2.0.txt` | Explicit, per contributor | NOTICE + change marking | Slightly higher for users |
| MIT        | `docs/release/license-candidates/MIT.txt`        | None explicit             | Copyright only          | Lowest                    |

## Recommendation

**Apache-2.0**, with MIT as the acceptable simpler alternative.

Reasons:

1. Journey is intended to have a separate commercial product. Apache-2.0's
   explicit patent grant protects both users and the founder in a way MIT does not.
2. The trademark section keeps the Journey name and mark out of derivative
   branding without needing a separate policy.
3. The NOTICE mechanism is already anticipated by `THIRD_PARTY_NOTICES.md`.

MIT is a reasonable choice if the priority is maximum adoption with the least
reading. Neither license restricts commercial use; choosing one does not prevent
a separate commercial product.

## What the founder must decide

1. Apache-2.0 or MIT.
2. The copyright holder line (`<copyright holder>` in the candidate texts).
3. Whether a CLA or DCO applies to future contributions (currently no external
   contributions are invited; CONTRIBUTING.md says so).

## Until then

- Do not add a `LICENSE` file that implies a decision.
- Do not publish, push to a public remote, or ship a package tarball publicly.
- The private packaging candidates are marked private for this reason.
