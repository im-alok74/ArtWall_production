# Locked product rules traceability

Maps each of the 48 locked product rules (Bible section 166, rules 1–48) to the
code and test that enforces it. Rule text is not reproduced; each row names the
topic in our own words.

Status key:
- **enforced**: a code path or database constraint blocks the violation, and a test or trigger covers it.
- **partial**: some enforcement exists, but a required input, caller, or test is missing.
- **missing**: no enforcing check found in this pass.

Paths are relative to the repo root. Every path below was confirmed to exist with
Glob or Grep. Statuses come from reading the code; no tests were run for this doc.
Last refreshed 2026-12-10 (plan item 1.1e). Earlier tracker citations are
superseded by this table.

## Summary

| Status | Count |
|---|---|
| enforced | 11 |
| partial | 30 |
| missing | 7 |
| **Total** | **48** |

## Artwork (rules 1–8)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 1 | Registering an artwork does not need an exhibition | partial | `apps/web/src/app/actions/artworks.ts`, `apps/web/src/features/policy/engine.ts` (`canPublishArtwork` checks only title and image) | `apps/web/src/app/actions/__tests__/artworks-publish-gate.db.test.ts` |
| 2 | Registering an artwork does not need a physical binding | partial | `apps/web/src/features/policy/engine.ts` (no binding input in `canPublishArtwork`) | `apps/web/src/app/actions/__tests__/artworks-publish-gate.db.test.ts` |
| 3 | Registering an artwork does not need blockchain | partial | `apps/web/src/features/policy/engine.ts` (no chain input in `canPublishArtwork`) | `apps/web/src/app/actions/__tests__/artworks-publish-gate.db.test.ts` |
| 4 | "No certificate" is a valid documentation state, not a certificate tier | partial | `apps/web/src/features/policy/engine.ts` (publish gate does not require a certificate); `apps/web/src/features/policy/trust.ts` | `apps/web/src/features/policy/__tests__/trust.db.test.ts` |
| 5 | Artwork with no certificate can be primary-listed if otherwise eligible | partial | `apps/web/src/features/policy/engine.ts` (`canList` does not require a certificate); no primary-listing flow found | `apps/web/src/features/policy/__tests__/engine.test.ts` |
| 6 | Holographic certificate is physical documentation only | missing | none; no holographic certificate type in the schema | none |
| 7 | Holographic certificate does not imply blockchain provenance | missing | none; no holographic certificate type | none |
| 8 | Artist verification is independent of artwork documentation | partial | `apps/web/src/features/policy/trust.ts` (identity and documentation are separate dimensions) | `apps/web/src/features/policy/__tests__/trust.db.test.ts`, `apps/web/src/features/policy/__tests__/trust-levels.db.test.ts` |

Also see `apps/web/src/features/artworks/__tests__/state-machine.test.ts`, which
tests the simple status guard. It does not cover the orthogonal state domains
described in the Bible.

## Blockchain (rules 9–11)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 9 | Blockchain provenance is its own trust layer | partial | `apps/web/src/features/policy/trust.ts`, `apps/web/src/features/policy/levels.ts` (`computeProvenanceLevel`) | `apps/web/src/features/policy/__tests__/trust-levels.db.test.ts` |
| 10 | Blockchain approval unlocks secondary and royalty rights, subject to ownership rules | partial | `apps/web/src/features/policy/engine.ts` (`canSecondarySell` checks publish, identity and certificate, but not provenance); no caller found | `apps/web/src/features/policy/__tests__/engine.test.ts` |
| 11 | Blockchain does not require an exhibition | partial | `apps/web/src/features/policy/engine.ts` (`canMint` has no exhibition input) | `apps/web/src/app/api/blockchain/__tests__/mint-voucher-policy-gate.db.test.ts` |

## Binding (rules 12–15)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 12 | Binding is independent of exhibition | partial | `apps/web/src/features/physical-wall/state-machine.ts`, `apps/web/src/features/policy/levels.ts` (`computeBindingLevel`) | `apps/web/src/features/physical-wall/__tests__/state-machine.test.ts`, `apps/web/src/features/physical-wall/__tests__/install.db.test.ts` |
| 13 | QR and NFC binding can exist with no exhibition | partial | `apps/web/src/features/physical-wall/qr.ts`, `apps/web/src/lib/blockchain/ntag424.ts`, `apps/web/src/lib/blockchain/qr-signing.ts` | `apps/web/src/features/physical-wall/__tests__/qr.test.ts`, `apps/web/src/lib/blockchain/__tests__/ntag424.test.ts`, `apps/web/src/lib/blockchain/__tests__/qr-signing.test.ts` |
| 14 | Binding status is tracked on its own | partial | `apps/web/src/features/policy/levels.ts` (binding level B0–B3) | `apps/web/src/features/policy/__tests__/trust-levels.db.test.ts` |
| 15 | Replacing a tag creates a new immutable event | missing | none; revocation exists in the art-tags feature, but no replacement event table was found | none |

## Exhibition (rules 16–24)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 16 | Exhibition is always optional | partial | `apps/web/src/features/exhibitions/actions.ts` (exhibition gated by policy; no path requires one) | `apps/web/src/features/exhibitions/__tests__/exhibition-policy-gate.db.test.ts` |
| 17 | Exhibition requires active physical binding | enforced | `apps/web/src/features/policy/engine.ts` (`canExhibit`, binding ≥ B2); called from `apps/web/src/features/exhibitions/actions.ts` | `apps/web/src/features/policy/__tests__/engine.test.ts`, `apps/web/src/features/exhibitions/__tests__/exhibition-policy-gate.db.test.ts` |
| 18 | Exhibition requires blockchain approval | enforced | `apps/web/src/features/policy/engine.ts` (`canExhibit`, provenance ≥ P3); called from `apps/web/src/features/exhibitions/actions.ts` | `apps/web/src/features/policy/__tests__/engine.test.ts`, `apps/web/src/features/exhibitions/__tests__/exhibition-policy-gate.db.test.ts` |
| 19 | Exhibition requires all fraud and policy gates to pass | partial | `apps/web/src/features/policy/engine.ts` (`canExhibit` has no blocked-artwork or fraud input) | `apps/web/src/features/policy/__tests__/engine.test.ts` |
| 20 | A wall slot may exist with no exhibition | partial | `apps/web/src/features/physical-wall/schema.ts` (slot model) | `apps/web/src/features/physical-wall/__tests__/slot-artworks.db.test.ts` |
| 21 | A wall slot may exist with no artwork | partial | `apps/web/src/features/physical-wall/schema.ts` (no artwork column on slots) | `apps/web/src/features/physical-wall/__tests__/slot-artworks.db.test.ts` |
| 22 | Permanent slot QR identifies the slot | partial | `apps/web/src/features/physical-wall/qr.ts`, `packages/db/migrations/0071_pw_qr_slot_subject.sql` | `apps/web/src/features/physical-wall/__tests__/qr.test.ts` |
| 23 | Artwork-to-slot mapping goes through exhibition or placement records | enforced | `packages/db/migrations/0079_exhibition_kind_and_slot.sql` (`exhibitions.wall_slot_id`); slots carry no artwork column | `apps/web/src/lib/db/__tests__/invariants.db.test.ts` |
| 24 | Exhibition activation requires physical verification | partial | `apps/web/src/features/exhibitions/lifecycle.ts` (lifecycle states); the physical-check gate was not confirmed | `apps/web/src/features/exhibitions/__tests__/lifecycle.test.ts` |

## Commerce (rules 25–30)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 25 | Primary sales do not need an exhibition | partial | `apps/web/src/features/orders/escrow.ts`, `apps/web/src/features/orders/data.ts` (no exhibition check on the primary path) | `apps/web/src/features/orders/__tests__/checkout.db.test.ts` |
| 26 | Primary sales do not inherently need blockchain | partial | same as 25; no chain check on the primary path | `apps/web/src/features/orders/__tests__/checkout.db.test.ts` |
| 27 | Secondary sales need the required provenance and ownership conditions | partial | `apps/web/src/features/policy/engine.ts` (`canSecondarySell`); no provenance input and no caller | `apps/web/src/features/policy/__tests__/engine.test.ts` |
| 28 | Royalties require royalty eligibility | partial | `apps/web/src/features/policy/commission.ts` (commission policy versions); royalty eligibility not gated | `apps/web/src/features/policy/__tests__/commission.db.test.ts`, `apps/web/src/features/policy/__tests__/commission-policy-versions.db.test.ts` |
| 29 | Price history is immutable | enforced | `packages/db/migrations/0028_db2_append_only.sql` (`artwork_price_history` written by trigger on `artworks`) | `apps/web/src/lib/db/__tests__/invariants.db.test.ts` |
| 30 | Ownership history is immutable | enforced | `packages/db/migrations/0028_db2_append_only.sql` (`artwork_ownership_history` written by trigger) | `apps/web/src/lib/db/__tests__/invariants.db.test.ts` |

## WallOS (rules 31–35)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 31 | Venue hierarchy order (venue → building → floor → zone → wall → slot) | enforced | `apps/web/src/features/wallos/actions.ts` (parent-child checks); FKs in `packages/db/migrations/0050_db3_wallos_hierarchy.sql` | `apps/web/src/features/wallos/__tests__/wallos.db.test.ts` |
| 32 | A wall is physical inventory | partial | `apps/web/src/features/wallos/actions.ts`, `apps/web/src/features/physical-wall/schema.ts` | `apps/web/src/features/wallos/__tests__/wallos.db.test.ts` |
| 33 | A slot is commercial inventory | partial | `apps/web/src/features/wallos/actions.ts`, `apps/web/src/features/physical-wall/schema.ts` | `apps/web/src/features/wallos/__tests__/wallos.db.test.ts` |
| 34 | Wall manager is distinct from venue owner | enforced | `packages/db/migrations/0081_wall_manager_and_consultant.sql` (`venue_role_assignments`); `apps/web/src/features/physical-wall/authorize.ts` | `apps/web/src/features/wallos/__tests__/wall-manager.db.test.ts`, `apps/web/src/features/physical-wall/__tests__/venue-roles.db.test.ts` |
| 35 | Wall consultant is distinct from wall manager | partial | `packages/db/migrations/0081_wall_manager_and_consultant.sql`; role comparison in `apps/web/src/features/physical-wall/authorize.ts` | `apps/web/src/features/wallos/__tests__/wall-manager.db.test.ts` (consultant-vs-manager check not confirmed) |

## Community (rules 36–40)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 36 | Every major public entity is shareable | partial | venue and slot public pages not built; share coverage for other entities not confirmed | none |
| 37 | Physical scans create discovery opportunities | missing | none found | none |
| 38 | Community actions are abuse-controlled | partial | `apps/web/src/features/policy/rate-limit.ts` (rate limits on mint, list, secondary sell); no report or block flow | `apps/web/src/lib/__tests__/rate-limit.db.test.ts`, `apps/web/src/features/policy/__tests__/rate-limit.test.ts` |
| 39 | Verified reviews require a verified purchase | enforced | `apps/web/src/features/reviews/actions.ts` | `apps/web/src/features/reviews/__tests__/reviews.db.test.ts` |
| 40 | Private information never appears in public share cards | missing | none verified in this pass; earlier public-page masking fixes are not re-checked here | none |

## Security (rules 41–48)

| Rule | Topic | Status | Enforcing file(s) | Test file(s) |
|---|---|---|---|---|
| 41 | Central policy engine controls eligibility | partial | `apps/web/src/features/policy/engine.ts`; called from `apps/web/src/app/actions/artworks.ts`, `apps/web/src/features/exhibitions/actions.ts`, `apps/web/src/app/api/blockchain/certificates/[id]/mint-voucher/route.ts`; other gated paths not all routed through it | `apps/web/src/app/api/blockchain/__tests__/mint-voucher-policy-gate.db.test.ts`, `apps/web/src/features/policy/__tests__/engine.test.ts` |
| 42 | Backend authorization is mandatory | enforced | `apps/web/src/features/physical-wall/authorize.ts` (`hasRole`, `requireAdminRole`) | `apps/web/src/test/idor-suite.db.test.ts`, `apps/web/src/features/physical-wall/__tests__/security.test.ts` |
| 43 | Provenance is append-only | enforced | `packages/db/migrations/0028_db2_append_only.sql` (`provenance_events_append_only` trigger, no update or truncate) | `apps/web/src/lib/db/__tests__/invariants.db.test.ts` |
| 44 | Payment webhooks are signed and idempotent | enforced | `apps/web/src/app/api/physical-wall/razorpay/webhook/route.ts` (signature check, replay window) | `apps/web/src/features/physical-wall/__tests__/webhook-route.test.ts` |
| 45 | Demand is fraud-resistant | partial | `apps/web/src/features/demand/aggregate.ts`, `apps/web/src/features/demand/signals.ts`; no visitor-hash, dedupe or rate defence | `apps/web/src/features/demand/__tests__/aggregate.db.test.ts` |
| 46 | NFC keys are protected by HSM architecture | missing | no HSM or KMS integration found; `apps/web/src/lib/blockchain/ntag424.ts` verifies tags but does not hold keys in an HSM | `apps/web/src/lib/blockchain/__tests__/ntag424.test.ts` (verification only) |
| 47 | Privileged operations need strong authentication and audit | partial | audit: `apps/web/src/features/physical-wall/audit.ts`; authorization: `apps/web/src/features/physical-wall/authorize.ts`; no second factor found | `apps/web/src/features/physical-wall/__tests__/audit-coverage.db.test.ts` |
| 48 | OWASP ASVS 5.0 is the security baseline | missing | none; no checklist or baseline mapping in the repo | none |

## Notes for follow-up

- Partial rows 1–5, 8–14, 16, 19–22, 24–28, 32–33, 35–36, 38, 41, 45 and 47 need
  caller or input work before they can be called enforced.
- Missing rows 6, 7, 15, 37, 40, 46 and 48 need new code, a data-model decision, or
  a policy decision.
- Row 40 is missing only because this pass did not confirm a masking check; it is
  not a claim that no masking exists.
