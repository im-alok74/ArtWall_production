import type { TrustDimensionLevels } from "@/features/policy/trust";

/**
 * Copy for the trust panel's eligibility row.
 *
 * `transactionEligible` comes from artwork_transaction_eligibility, which since
 * 0118 follows canSecondarySell: published, artist identity verified and
 * provenance at P3 or above (Bible §2, rule 27). It says nothing about a
 * primary sale. Labelled "Transaction eligibility" with a bare "Not yet
 * eligible", it sat next to a working Buy now and read as "you can't buy
 * this". So the row names resale and says what is missing.
 */
export const RESALE_ELIGIBILITY_LABEL = "Resale eligibility";

export const RESALE_ELIGIBILITY_DETAIL =
  "About reselling this work later, not buying it now. Needs a published work, a verified artist and blockchain provenance at P3 or above.";

export const RESALE_ELIGIBILITY_VALUE = {
  eligible: "Open for resale",
  needsProvenance: "Resale needs blockchain provenance",
  notYet: "Not yet open for resale",
} as const;

/** P3: the mint commitment is confirmed on chain. The same bar 0118 uses. */
const RESALE_MIN_PROVENANCE_LEVEL = 3;

export function resaleEligibilityValue(
  levels: Pick<TrustDimensionLevels, "transactionEligible" | "provenanceLevel">
): string {
  if (levels.transactionEligible) return RESALE_ELIGIBILITY_VALUE.eligible;
  if (levels.provenanceLevel < RESALE_MIN_PROVENANCE_LEVEL) return RESALE_ELIGIBILITY_VALUE.needsProvenance;
  return RESALE_ELIGIBILITY_VALUE.notYet;
}
