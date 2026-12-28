/**
 * The PolicyEngine (BE-3.01, BE-3.02, BE-3.04, BE-3.05).
 *
 * The single backend gate for every eligibility decision — "can this artwork
 * be published / exhibited / sold / listed / minted, right now, by this
 * actor". Every server action and API route that performs a gated operation
 * must call one of these functions and reject on `allow: false` (BE-3.03).
 *
 * Deliberately pure — no database, no session, no `server-only`. That is what
 * makes the Master Eligibility Matrix (BE-3.02) testable cell-by-cell without
 * a connection, and it is what the other three Phase 3 tracks build against:
 * a gate function is a pure `(inputs) => Decision`, so callers just need to
 * assemble `EligibilityInputs` from whatever they already have in hand.
 *
 * Inputs come from the five independent trust dimensions (Bible section 3-11,
 * DB-3.01) — never from one collapsed "status" column. DB-3.01 (the Database
 * Phase 3 track) is expected to land the canonical loader that reads these
 * five dimensions out of Postgres; until then, callers assemble
 * `TrustDimensions` from whatever columns already exist (see
 * docs/architecture/policy-engine.md for today's best-effort mapping). The shape of
 * `TrustDimensions` is the contract — populating it correctly is a separate,
 * follow-on concern from gating on it correctly.
 */

/**
 * BC-3.08: blockchain provenance level, computed from actual on-chain
 * state (src/features/policy/levels.ts's computeProvenanceLevel) —
 *   P0 none            — no COA, no mint commitment
 *   P1 coa_issued       — a COA exists (off-chain certificate)
 *   P2 commitment_pending — a mint_commitments row exists but isn't on-chain yet
 *   P3 anchored         — the commitment's merkle root is confirmed on-chain
 *   P4 minted           — a full certificate NFT is minted and confirmed
 */
export type ProvenanceLevel = "P0" | "P1" | "P2" | "P3" | "P4";

/**
 * BC-3.12: physical binding level, computed from the cryptographic tag
 * verification state (levels.ts's computeBindingLevel) —
 *   B0 unbound    — no tag bound to this artwork
 *   B1 provisioned — a tag is bound, but no crypto-verified scan has ever
 *                    succeeded for it (just-installed, not yet confirmed live)
 *   B2 bound       — ownership-verified binding recorded in provenance
 *   B3 verified    — at least one real SUN (NFC) or signed-QR scan has
 *                    verified cryptographically against this tag
 */
export type BindingLevel = "B0" | "B1" | "B2" | "B3";

/** The five independent trust dimensions (Bible section 3-11). */
export interface TrustDimensions {
  /** Artist identity verified (DigiLocker / manual review). */
  identityVerified: boolean;
  /** The physical object is cryptographically bound to this artwork record
   *  (NFC/QR tag bound, B-level per Bible section 14). Derived from
   *  `bindingLevel >= B2`; kept for callers that only need a boolean. */
  physicalBindingVerified: boolean;
  /** Blockchain provenance anchored: a mint or a merkle-root commitment is
   *  confirmed on-chain for this artwork. Derived from
   *  `provenanceLevel >= P3`; kept for callers that only need a boolean. */
  blockchainAnchored: boolean;
  /** A Certificate of Authenticity has been issued (COA level >= 1). */
  coaIssued: boolean;
  /** Curator or platform review has approved the artwork for public listing. */
  curationApproved: boolean;
  /** BC-3.08: the granular on-chain provenance level. Optional so existing
   *  callers assembling only the boolean dimensions keep compiling — a gate
   *  that needs granularity (canExhibit) falls back to the boolean when this
   *  is absent, same effective behavior as before BC-3.08/3.12 landed. */
  provenanceLevel?: ProvenanceLevel;
  /** BC-3.12: the granular physical binding level. Same optionality reasoning. */
  bindingLevel?: BindingLevel;
}

export type ReasonCode =
  | "IDENTITY_NOT_VERIFIED"
  | "PHYSICAL_BINDING_NOT_VERIFIED"
  | "BLOCKCHAIN_NOT_ANCHORED"
  | "COA_NOT_ISSUED"
  | "CURATION_NOT_APPROVED"
  | "ARTWORK_NOT_PUBLISHED"
  | "ALREADY_LISTED"
  | "ALREADY_MINTED"
  | "ARTWORK_BLOCKED"
  | "NOT_AVAILABLE"
  | "NO_PRICE"
  | "NOT_OWNER"
  | "OWN_ARTWORK"
  | "OPEN_ORDER"
  | "BINDING_SCAN_NOT_VERIFIED"
  | "CHAIN_NOT_VERIFIED"
  | "ARTWORK_MISMATCH"
  | "SLOT_MISMATCH"
  | "INSTALLATION_EVIDENCE_MISSING"
  | "SLOT_NOT_ELIGIBLE"
  | "SAMPLE_ACCOUNT";

export interface Decision {
  allow: boolean;
  reasons: ReasonCode[];
}

function decide(reasons: ReasonCode[]): Decision {
  return { allow: reasons.length === 0, reasons };
}

/** Extra, operation-specific facts a gate needs beyond the trust dimensions. */
export interface PublishFacts {
  hasTitle: boolean;
  hasImage: boolean;
}
export interface ExhibitFacts {
  trust: TrustDimensions;
  /** A live staff block on the artwork. */
  artworkBlocked: boolean;
}
export interface SecondarySellFacts {
  trust: TrustDimensions;
  isPublished: boolean;
  /** A live staff block on the artwork. */
  artworkBlocked: boolean;
}
export interface ListFacts {
  trust: TrustDimensions;
  isPublished: boolean;
  alreadyListed: boolean;
  /** A live staff block on the artwork. */
  artworkBlocked: boolean;
}
export interface MintFacts {
  trust: TrustDimensions;
  alreadyMinted: boolean;
}

/** BE-3.01: an artwork is publishable once it has the minimum content. */
export function canPublishArtwork(facts: PublishFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (!facts.hasTitle || !facts.hasImage) reasons.push("ARTWORK_NOT_PUBLISHED");
  return decide(reasons);
}

const PROVENANCE_RANK: Record<ProvenanceLevel, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
const BINDING_RANK: Record<BindingLevel, number> = { B0: 0, B1: 1, B2: 2, B3: 3 };

/**
 * BE-3.04/BC-3.15: the exhibition hard gate. An artwork is exhibitable only
 * when the artist is identity verified AND physical binding is verified AND
 * blockchain provenance is anchored — a literal AND, no dimension stands in
 * for another. COA and curation are not part of this specific gate; they gate
 * other operations.
 *
 * BC-3.15: when the caller supplies the granular `provenanceLevel`/
 * `bindingLevel` (BC-3.08/3.12's real on-chain/crypto-verification state),
 * this gate requires `provenanceLevel >= P3` (anchored on-chain, not merely
 * a pending commitment) and `bindingLevel >= B2` (an ownership-verified
 * binding, not just a tag installed with no confirmed scan) — strictly
 * stronger than the plain booleans, which only ask "does a row exist".
 * Falls back to the booleans when a caller hasn't wired the granular
 * loader yet, so this stays backward compatible rather than breaking every
 * existing caller in one commit.
 */
export function canExhibit(facts: ExhibitFacts): Decision {
  const reasons: ReasonCode[] = [];
  const { trust } = facts;

  const bindingOk = trust.bindingLevel
    ? BINDING_RANK[trust.bindingLevel] >= BINDING_RANK.B2
    : trust.physicalBindingVerified;
  const provenanceOk = trust.provenanceLevel
    ? PROVENANCE_RANK[trust.provenanceLevel] >= PROVENANCE_RANK.P3
    : trust.blockchainAnchored;

  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (!bindingOk) reasons.push("PHYSICAL_BINDING_NOT_VERIFIED");
  if (!provenanceOk) reasons.push("BLOCKCHAIN_NOT_ANCHORED");
  return decide(reasons);
}

/** Blockchain provenance approved: the granular level when known, else the boolean. */
function provenanceApproved(trust: TrustDimensions): boolean {
  return trust.provenanceLevel
    ? PROVENANCE_RANK[trust.provenanceLevel] >= PROVENANCE_RANK.P3
    : trust.blockchainAnchored;
}

/**
 * Secondary sale (Bible §2 matrix, rules 10 and 27; §6: a COA-0 work is not
 * secondary-eligible "until provenance met"). The deciding dimension is
 * blockchain provenance, not the COA: the matrix allows secondary for "Any"
 * COA once provenance is approved, and refuses it for a holographic COA with
 * no blockchain record (rule 7: holographic COA is not blockchain provenance).
 */
export function canSecondarySell(facts: SecondarySellFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.isPublished) reasons.push("ARTWORK_NOT_PUBLISHED");
  if (!facts.trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (!provenanceApproved(facts.trust)) reasons.push("BLOCKCHAIN_NOT_ANCHORED");
  return decide(reasons);
}

/** Facts for a primary (first-hand) sale. */
export interface PrimarySellFacts {
  trust: TrustDimensions;
  isPublished: boolean;
  artworkBlocked: boolean;
  /** artworks.status: only "available" can be sold. */
  availability: string;
  /** A price on request (null) cannot go through checkout. */
  hasPrice: boolean;
  /**
   * The work belongs to a showcase sample account
   * (features/marketplace/sample-accounts.ts). Nobody real stands behind it,
   * so it is never sold, whatever its other facts say.
   */
  sampleAccount?: boolean;
}

/**
 * Primary sale (Bible §2 matrix; rules 5, 25, 26). An identity-verified
 * artist can sell first-hand with no COA, no blockchain and no exhibition;
 * an unverified artist cannot (the matrix's first row).
 */
export function canPrimarySell(facts: PrimarySellFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.sampleAccount) reasons.push("SAMPLE_ACCOUNT");
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.isPublished) reasons.push("ARTWORK_NOT_PUBLISHED");
  if (!facts.trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (facts.availability !== "available") reasons.push("NOT_AVAILABLE");
  if (!facts.hasPrice) reasons.push("NO_PRICE");
  return decide(reasons);
}

/** Facts for binding a QR/NFC tag to an artwork. */
export interface BindFacts {
  artworkBlocked: boolean;
  /** The actor owns the artwork record (or is staff acting for the owner). */
  actorIsOwner: boolean;
}

/**
 * Physical binding (rules 2, 12, 13, 15). Binding needs neither exhibition
 * nor blockchain, and a replacement tag on an already bound work is allowed:
 * it becomes a new immutable event (rule 15), so an existing binding is not a
 * reason to refuse.
 */
export function canBind(facts: BindFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.actorIsOwner) reasons.push("NOT_OWNER");
  return decide(reasons);
}

/** Facts for whether a resale can pay an ArtWall royalty. */
export interface RoyaltyFacts {
  trust: TrustDimensions;
  artworkBlocked: boolean;
}

/**
 * Royalty eligibility (rule 28; §6 royalty_eligible=false until provenance
 * met; rule 10: blockchain approval unlocks the royalty infrastructure).
 */
export function canReceiveRoyalty(facts: RoyaltyFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (!provenanceApproved(facts.trust)) reasons.push("BLOCKCHAIN_NOT_ANCHORED");
  return decide(reasons);
}

/** Facts for moving ownership of a work (and its certificate) to someone else. */
export interface TransferFacts {
  artworkBlocked: boolean;
  /** The actor is the current owner of record. */
  actorIsOwner: boolean;
  /** An unfinished order holds the work; ownership moves through that order. */
  hasOpenOrder: boolean;
}

/** Ownership transfer (rule 30: ownership history is append-only; only the owner moves it). */
export function canTransferOwnership(facts: TransferFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.actorIsOwner) reasons.push("NOT_OWNER");
  if (facts.hasOpenOrder) reasons.push("OPEN_ORDER");
  return decide(reasons);
}

/** Facts for opening an offer thread (§17 Part 1). */
export interface OfferFacts {
  artworkBlocked: boolean;
  isPublished: boolean;
  availability: string;
  /** The person making the offer already owns the work. */
  offerorIsOwner: boolean;
  /** A showcase sample work: no real seller can answer an offer. */
  sampleAccount?: boolean;
}

/**
 * Making an offer. The amount rules (50% floor, two counters, 7/14/30-day
 * validity) live in features/offers/rules.ts; this gate is whether the work
 * can take an offer at all.
 */
export function canCreateOffer(facts: OfferFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.sampleAccount) reasons.push("SAMPLE_ACCOUNT");
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.isPublished) reasons.push("ARTWORK_NOT_PUBLISHED");
  if (facts.availability !== "available") reasons.push("NOT_AVAILABLE");
  if (facts.offerorIsOwner) reasons.push("OWN_ARTWORK");
  return decide(reasons);
}

/** Facts checked on site, at installation, before a show goes live. */
export interface ActivationFacts {
  exhibit: ExhibitFacts;
  /** A tag scan at the wall verified against this artwork's binding just now. */
  bindingScanVerified: boolean;
  /** The artwork's on-chain record was read and matched just now. */
  chainVerified: boolean;
  /** The work on the wall is the work the exhibition names. */
  artworkMatches: boolean;
  /** It is on the slot the exhibition was scheduled for. */
  slotMatches: boolean;
  /** Installation photos / checklist were recorded. */
  installationEvidence: boolean;
  /** The slot is active and not decommissioned (§2 VENUE_SLOT_ELIGIBLE, invariant 15). */
  slotEligible: boolean;
}

/**
 * Exhibition activation (§29, §86, rule 24): every eligibility gate of
 * canExhibit, plus the physical checks done at the wall. All must pass.
 */
export function canActivateExhibition(facts: ActivationFacts): Decision {
  const reasons = [...canExhibit(facts.exhibit).reasons];
  if (!facts.slotEligible) reasons.push("SLOT_NOT_ELIGIBLE");
  if (!facts.bindingScanVerified) reasons.push("BINDING_SCAN_NOT_VERIFIED");
  if (!facts.chainVerified) reasons.push("CHAIN_NOT_VERIFIED");
  if (!facts.artworkMatches) reasons.push("ARTWORK_MISMATCH");
  if (!facts.slotMatches) reasons.push("SLOT_MISMATCH");
  if (!facts.installationEvidence) reasons.push("INSTALLATION_EVIDENCE_MISSING");
  return decide(reasons);
}

/** BE-3.02: marketplace listing requires publish + identity + curation sign-off. */
export function canList(facts: ListFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (facts.artworkBlocked) reasons.push("ARTWORK_BLOCKED");
  if (!facts.isPublished) reasons.push("ARTWORK_NOT_PUBLISHED");
  if (!facts.trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (!facts.trust.curationApproved) reasons.push("CURATION_NOT_APPROVED");
  if (facts.alreadyListed) reasons.push("ALREADY_LISTED");
  return decide(reasons);
}

/** BE-3.02: minting requires identity + COA, and is one-shot per artwork/edition. */
export function canMint(facts: MintFacts): Decision {
  const reasons: ReasonCode[] = [];
  if (!facts.trust.identityVerified) reasons.push("IDENTITY_NOT_VERIFIED");
  if (!facts.trust.coaIssued) reasons.push("COA_NOT_ISSUED");
  if (facts.alreadyMinted) reasons.push("ALREADY_MINTED");
  return decide(reasons);
}
