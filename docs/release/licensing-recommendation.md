# License recommendation (draft for founder approval)

Status: **decided 2026-12-15 - Apache-2.0.** Copyright holder: Adam Eddahmouni. No CLA or DCO.
The repository remains private until the remaining founder gates are approved.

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

## Decision (2026-12-15)

1. **Apache-2.0** - the recommended candidate.
2. Copyright holder: **Adam Eddahmouni**.
3. No CLA or DCO; contributions are accepted under Apache-2.0 section 5.

## Applied

- `LICENSE` (Apache-2.0 text) and `NOTICE` (copyright and third-party attribution) exist at the root.
- Every workspace package declares `"license": "Apache-2.0"`.
- README, CONTRIBUTING, GOVERNANCE and the release docs state the license.
- The private packaging script ships `LICENSE` and `NOTICE` with the CLI.

## Still open (not license-related)

- Repository visibility (private until the remaining founder gates are approved).
- Publication, tagging, deployment and announcement.
