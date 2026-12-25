/**
 * The artwork state machine, as four orthogonal domains (BE-3.07, Bible
 * section 17-19). `artworks.lifecycle_status`, `commerce_status`,
 * `exhibition_status` and `custody_status` (migration 0047) are independent
 * axes — an artwork can be `published` + `listed` + `on_display` +
 * `at_venue` all at once. Each domain has its own small transition graph and
 * its own assert function, same pattern as
 * src/features/physical-wall/state-machine.ts's slot lifecycle: pure, no
 * database, no session — every real write path goes through `assertX`
 * instead of writing the column directly, so an illegal move is a thrown
 * error, not a silently-accepted write.
 */

export const LIFECYCLE_STATES = ["draft", "published", "archived"] as const;
export type LifecycleStatus = (typeof LIFECYCLE_STATES)[number];
export const LIFECYCLE_TRANSITIONS: Record<LifecycleStatus, readonly LifecycleStatus[]> = {
  draft: ["published", "archived"],
  published: ["archived", "draft"],
  archived: ["draft"],
};

export const COMMERCE_STATES = ["unlisted", "listed", "sold", "withdrawn"] as const;
export type CommerceStatus = (typeof COMMERCE_STATES)[number];
export const COMMERCE_TRANSITIONS: Record<CommerceStatus, readonly CommerceStatus[]> = {
  // unlisted -> sold: the demand-triggered sale (Patent Cluster 2) sells a
  // work that was never listed, and nothing writes "listed" yet, so a work
  // bought through checkout is usually still "unlisted" when it sells.
  unlisted: ["listed", "sold"],
  listed: ["sold", "withdrawn"],
  // sold -> listed: a refund that unwinds the sale puts the work back on the
  // market at its price (features/orders/transitions.ts releaseArtworks).
  sold: ["listed"],
  withdrawn: ["unlisted"],
};

/** Where commerce_status goes when a refund unwinds a sale. */
export const COMMERCE_AFTER_UNWOUND_SALE: CommerceStatus = "listed";

/** The availability an artist sets by hand in the studio form (legacy `artworks.status`). */
export const ARTIST_AVAILABILITY = ["available", "reserved", "sold"] as const;
export type ArtistAvailability = (typeof ARTIST_AVAILABILITY)[number];

/**
 * Where commerce_status goes when the artist sets availability by hand
 * (Bible §18: commerce is its own domain, so it moves in the same write and
 * only along its own graph).
 *
 * - "sold" (sold offline) moves commerce to sold.
 * - "available" or "reserved" on a sold work unwinds the sale the same way a
 *   refund does (sold -> listed). A reservation is a hold, not a sale, so it
 *   never moves commerce on its own.
 * - "available" or "reserved" on a withdrawn work puts it back (withdrawn ->
 *   unlisted).
 *
 * Throws IllegalArtworkTransitionError when the graph does not allow the move,
 * for example marking a withdrawn work sold.
 */
export function commerceForAvailability(current: string, availability: ArtistAvailability): CommerceStatus {
  let next = current as CommerceStatus;
  if (availability === "sold") next = "sold";
  else if (current === "sold") next = COMMERCE_AFTER_UNWOUND_SALE;
  else if (current === "withdrawn") next = "unlisted";
  if (next !== current) assertArtworkTransition("commerce", current, next);
  return next;
}

export const EXHIBITION_STATES = ["not_exhibited", "scheduled", "on_display", "returned"] as const;
export type ExhibitionStatus = (typeof EXHIBITION_STATES)[number];
export const EXHIBITION_TRANSITIONS: Record<ExhibitionStatus, readonly ExhibitionStatus[]> = {
  // not_exhibited -> on_display direct: this codebase's exhibitions have no
  // separate "scheduled" step today (publishExhibition goes straight live),
  // so that transition is real; "scheduled" stays modelled for a future
  // slice that adds a lead time between curation and going live.
  not_exhibited: ["scheduled", "on_display"],
  scheduled: ["on_display", "not_exhibited"],
  on_display: ["returned"],
  returned: ["not_exhibited", "scheduled"],
};

export const CUSTODY_STATES = ["with_artist", "in_transit", "at_venue", "returned_to_artist"] as const;
export type CustodyStatus = (typeof CUSTODY_STATES)[number];
export const CUSTODY_TRANSITIONS: Record<CustodyStatus, readonly CustodyStatus[]> = {
  with_artist: ["in_transit"],
  in_transit: ["at_venue", "returned_to_artist"],
  at_venue: ["in_transit"],
  returned_to_artist: ["with_artist"],
};

export type ArtworkDomain = "lifecycle" | "commerce" | "exhibition" | "custody";

const DOMAIN_TRANSITIONS: Record<ArtworkDomain, Record<string, readonly string[]>> = {
  lifecycle: LIFECYCLE_TRANSITIONS,
  commerce: COMMERCE_TRANSITIONS,
  exhibition: EXHIBITION_TRANSITIONS,
  custody: CUSTODY_TRANSITIONS,
};

export class IllegalArtworkTransitionError extends Error {
  readonly status = 409;
  constructor(
    readonly domain: ArtworkDomain,
    readonly from: string,
    readonly to: string
  ) {
    super(`An artwork's ${domain} status cannot move from ${from} to ${to}.`);
    this.name = "IllegalArtworkTransitionError";
  }
}

export function canTransitionArtwork(domain: ArtworkDomain, from: string, to: string): boolean {
  return (DOMAIN_TRANSITIONS[domain][from] ?? []).includes(to);
}

/** Every state this domain may move to `to` from. */
export function commerceStatesInto(to: CommerceStatus): CommerceStatus[] {
  return COMMERCE_STATES.filter((from) => canTransitionArtwork("commerce", from, to));
}

/** Guard a domain state change, or throw. Same no-op-is-fine convention as
 *  the slot machine: moving to the state already in place is left to the
 *  caller to decide whether that's worth a no-op short-circuit. */
export function assertArtworkTransition(domain: ArtworkDomain, from: string, to: string): void {
  if (!canTransitionArtwork(domain, from, to)) {
    throw new IllegalArtworkTransitionError(domain, from, to);
  }
}
