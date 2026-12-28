import {
  canExhibit,
  canPrimarySell,
  canReceiveRoyalty,
  canSecondarySell,
  type Decision,
  type TrustDimensions,
} from "@/features/policy/engine";
import { REASON_COPY } from "@/features/policy/reason-codes";

/**
 * The Artwork Control Center (Bible Part 2 §19): one screen per artwork that
 * shows every state domain on its own (§18: never one "status"), each with
 * the action that moves it. Documentation, Blockchain, Physical identity,
 * Marketplace, Secondary, Royalty and Exhibition are independent (rules 1-3,
 * 11, 12, 16): a work can be listed with no COA, bound with no exhibition,
 * on-chain with no binding.
 *
 * Pure: the page loads the facts and this decides what each panel says, so
 * the wording and the gates are unit-tested without a database.
 */

export interface ControlCenterFacts {
  artworkId: string;
  lifecycleStatus: string;
  isPublic: boolean;
  /** artworks.status: available | reserved | sold. */
  availability: string;
  pricePaise: number | null;
  exhibitionStatus: string;
  artworkBlocked: boolean;
  trust: TrustDimensions;
  /** Graded levels from loadTrustDimensionLevels. */
  coaTier: number;
  coaLevel: number;
  provenanceLevel: number;
  /** The registry entry is confirmed on chain (display only, P-levels unchanged). */
  chainRegistered: boolean;
  bindingLevel: number;
  certificationPath: string;
  royaltyBps: number | null;
}

export interface ControlAction {
  label: string;
  href: string;
}

export interface ControlPanel {
  key: "documentation" | "blockchain" | "physical" | "marketplace" | "secondary" | "royalty" | "exhibition";
  title: string;
  /** One short line: the state of this domain alone. */
  state: string;
  /** Green dot when this domain is in a good state for what it is for. */
  ok: boolean;
  /** Why the domain's gate says no, in plain words. Empty when it says yes. */
  blockers: string[];
  actions: ControlAction[];
}

const COA_TIER = ["No COA (a valid state)", "Standard holographic COA", "Premium holographic COA", "Institutional COA"];
const COA_RECORD = ["no certificate issued", "certificate issued", "metadata pinned", "minted on-chain"];
const PROVENANCE = [
  "P0: nothing recorded",
  "P1: certificate on record",
  "P2: mint commitment opened",
  "P3: anchored on-chain",
  "P4: minted on-chain",
];
const BINDING = ["B0: no tag bound", "B1: tag bound, not yet verified", "B2: verified binding", "B3: verified binding with a real tap"];
const PATH: Record<string, string> = {
  lazy: "lazy mint (free, on first trigger)",
  polygon: "on-chain certificate",
  base_nft: "Base NFT (tradeable)",
};
const EXHIBITION: Record<string, string> = {
  not_exhibited: "Not on an exhibition (optional)",
  scheduled: "Scheduled on an exhibition",
  on_display: "On display now",
  returned: "Returned from an exhibition",
};
const AVAILABILITY: Record<string, string> = { available: "Available", reserved: "Reserved", sold: "Sold" };

function reasonsOf(decision: Decision): string[] {
  return decision.reasons.map((code) => REASON_COPY[code]);
}

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

export function buildControlCenter(f: ControlCenterFacts): ControlPanel[] {
  const isPublished = f.lifecycleStatus === "published" && f.isPublic;
  const archived = f.lifecycleStatus === "archived";
  const edit = { label: "Edit details and price", href: `/studio/artworks/${f.artworkId}/edit` };

  const primary = canPrimarySell({
    trust: f.trust,
    isPublished,
    artworkBlocked: f.artworkBlocked,
    availability: f.availability,
    hasPrice: f.pricePaise != null,
  });
  const secondary = canSecondarySell({ trust: f.trust, isPublished, artworkBlocked: f.artworkBlocked });
  const royalty = canReceiveRoyalty({ trust: f.trust, artworkBlocked: f.artworkBlocked });
  const exhibit = canExhibit({ trust: f.trust, artworkBlocked: f.artworkBlocked });

  const coaTier = COA_TIER[f.coaTier] ?? COA_TIER[0];
  const coaRecord = COA_RECORD[f.coaLevel] ?? COA_RECORD[0];
  const listing = archived
    ? "Archived: off the site and the marketplace"
    : `${AVAILABILITY[f.availability] ?? f.availability} · ${f.pricePaise != null ? rupees(f.pricePaise) : "price on request"} · ${isPublished ? "public" : "private draft"}`;

  return [
    {
      key: "documentation",
      title: "Documentation",
      state: `${coaTier}, ${coaRecord}`,
      ok: f.coaLevel >= 1,
      // No COA blocks nothing (rules 4, 5): there are no blockers here.
      blockers: [],
      actions: [{ label: "Manage COA", href: "/studio/certificates" }],
    },
    {
      key: "blockchain",
      title: "Blockchain provenance",
      // A lazy registration has no mint commitment, so it is on chain at P0: say so rather than "nothing recorded" alone.
      state: [PROVENANCE[f.provenanceLevel] ?? PROVENANCE[0], ...(f.chainRegistered ? ["Registered on-chain"] : []), PATH[f.certificationPath] ?? f.certificationPath].join(" · "),
      ok: f.provenanceLevel >= 3,
      blockers: [],
      actions: [
        { label: "Manage provenance", href: "/studio/provenance" },
        { label: "Mint NFT", href: "/studio/certificates" },
      ],
    },
    {
      key: "physical",
      title: "Physical identity",
      state: BINDING[f.bindingLevel] ?? BINDING[0],
      ok: f.bindingLevel >= 2,
      blockers: f.artworkBlocked ? [REASON_COPY.ARTWORK_BLOCKED] : [],
      actions: [{ label: "Manage binding", href: "/studio/tags" }],
    },
    {
      key: "marketplace",
      title: "Marketplace (primary sale)",
      state: listing,
      ok: primary.allow,
      blockers: archived ? [] : reasonsOf(primary),
      actions: archived ? [] : [{ label: isPublished ? "Edit listing" : "List", href: edit.href }],
    },
    {
      key: "secondary",
      title: "Secondary market",
      state: secondary.allow ? "Eligible for resale" : "Not eligible for resale yet",
      ok: secondary.allow,
      blockers: reasonsOf(secondary),
      actions: [],
    },
    {
      key: "royalty",
      title: "Royalty",
      state: `${f.royaltyBps != null ? `${f.royaltyBps / 100}%` : "Platform default"} on resale · ${royalty.allow ? "eligible" : "not eligible yet"}`,
      ok: royalty.allow,
      blockers: reasonsOf(royalty),
      actions: [{ label: "Change royalty", href: edit.href }],
    },
    {
      key: "exhibition",
      title: "Exhibition",
      state: EXHIBITION[f.exhibitionStatus] ?? f.exhibitionStatus,
      ok: exhibit.allow,
      blockers: reasonsOf(exhibit),
      actions: exhibit.allow && !archived ? [{ label: "Add to exhibition", href: "/studio/exhibitions" }] : [],
    },
  ];
}
