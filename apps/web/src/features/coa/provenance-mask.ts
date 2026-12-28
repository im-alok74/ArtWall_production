/**
 * §A13 privacy masking for the public provenance page, /provenance/[tokenId]
 * (Bible §8 `/provenance/:tokenId`, §16).
 *
 * Public viewers see what happened and roughly when, never who or for how
 * much:
 *   - the current owner is "Private Collection";
 *   - no sale prices, no buyer names, no transaction hashes, no wallets;
 *   - dates as year and month only.
 *
 * Event labels are free text (an artist can type "Sold to Ravi for ₹50,000"),
 * so the public line for each event comes from its type, never from the
 * stored label. An event type this list does not know gets a neutral line
 * rather than its label.
 */

export const PRIVATE_COLLECTION = "Private Collection";

const EVENT_TITLE: Record<string, string> = {
  created: "Registered on ArtWall",
  certified: "Certificate of authenticity issued",
  registration_requested: "On-chain registration requested",
  registered: "Registered on-chain",
  minted: "Certificate minted on-chain",
  bound: "Physical tag bound to the work",
  tag_revoked: "Physical tag revoked",
  tag_replaced: "Physical tag replaced (the old tag is retired)",
  exhibited: "Exhibited",
  sold: `Acquired by a ${PRIVATE_COLLECTION.toLowerCase()}`,
  settled: "Sale settled",
  transferred: `Ownership passed to a ${PRIVATE_COLLECTION.toLowerCase()}`,
  metadata_updated: "Record updated",
  status_changed: "Status updated",
  royalty_updated: "Royalty terms updated",
};

export interface TimelineEventInput {
  id: string;
  eventType: string;
  occurredAt: Date | string;
  anchored: boolean;
}

export interface MaskedProvenanceEvent {
  id: string;
  title: string;
  /** "2026-11", for sorting and machines. */
  yearMonth: string;
  /** "November 2026", for people. */
  when: string;
  /** Whether the event was recorded on-chain. The hash itself stays private. */
  onChain: boolean;
}

/** "2026-11-03T10:00:00Z" -> "2026-11". UTC, so the month does not shift with the server's zone. */
export function yearMonth(at: Date | string): string {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function monthYearLabel(at: Date | string): string {
  const d = new Date(at);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function maskProvenanceEvent(event: TimelineEventInput): MaskedProvenanceEvent {
  return {
    id: event.id,
    title: EVENT_TITLE[event.eventType] ?? "Provenance record",
    yearMonth: yearMonth(event.occurredAt),
    when: monthYearLabel(event.occurredAt),
    onChain: event.anchored,
  };
}

/** Public certificate states, as a visitor should read them. Anything else reads as unknown. */
export function publicCertificateStatus(status: string): string {
  if (status === "minted") return "Authentic · minted on-chain";
  if (status === "revoked") return "Revoked";
  return "Unknown";
}

/** A token id is a uint256 in decimal. Anything else is not worth a query. */
export function isTokenId(value: string): boolean {
  return /^\d{1,78}$/.test(value);
}
