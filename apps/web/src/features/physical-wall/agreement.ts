/**
 * The exhibition agreement (F20).
 *
 * Generated from the booking's own facts, then hashed. Storing the body **and**
 * its SHA-256 means a later dispute is settled by recomputation rather than by
 * asking anyone to trust our database: if the stored text hashes to the stored
 * hash, that is what was signed.
 *
 * `TERMS_VERSION` changes whenever the wording changes in a way that alters the
 * bargain. Old agreements keep their own version and their own text, so an
 * artist is never held to terms published after they signed.
 *
 * Pure and isomorphic: the same function renders the preview in the browser and
 * produces the text that gets hashed on the server, which is the only way to
 * guarantee the artist signed what we stored.
 *
 * No rate in here is a literal. The sale clause states what the open
 * `commission_policy_versions` row and each work's own royalty say (Bible
 * §A15, §91: splits live in versioned policy rows; §A2: royalties are the
 * artist's to set, 0 to 10%), so the agreement cannot promise a number that
 * checkout does not charge.
 */

import { formatBps } from "@/features/physical-wall/money";

// 2026-12-b: the sale clause reads the commission policy and the work's own
// royalty instead of fixed figures, and the booking step no longer signs.
export const TERMS_VERSION = "2026-12-b";

/** Artwall Labs' GSTIN, printed on every agreement and invoice. */
export const ARTWALL_GSTIN = "08ABFCA1595D1ZR";

/**
 * The rates a sale is priced at, read from policy rows (never constants):
 * the open `commission_policy_versions` row for the split, and the active
 * `mint_royalty` policy for a work that has no approved royalty of its own.
 */
export interface CommissionTerms {
  /** `commission_policy_versions.version` the figures below come from. */
  policyVersion: number;
  /** The platform's share of a primary sale. */
  platformBps: number;
  /** Curator plus venue share, taken only when a curator has picked the work. */
  curatorShareBps: number;
  /** The resale royalty a work carries until the artist sets its own. */
  defaultRoyaltyBps: number;
}

export interface SaleTerms extends CommissionTerms {
  /** The works on this booking and the royalty each one carries. */
  works: { title: string; royaltyBps: number }[];
}

/** Everything the clauses are built from, before and after the booking exists. */
export interface BookingTerms {
  venueName: string;
  slotLabels: string[];
  startDate: string;
  endDate: string;
  durationDays: number;
  /** Null only in the booking-step preview, before a quote has come back. */
  totalPaise: number | null;
  gstRatePct: number;
  refundPercentage: number | null;
  refundPolicyVersion: number | null;
  gstin: string;
  /** Null when no commission policy is in force: the agreement says so and cannot be signed. */
  sale: SaleTerms | null;
}

export interface AgreementFacts extends BookingTerms {
  bookingId: string;
  artistName: string;
  totalPaise: number;
}

interface Clause {
  heading: string;
  body: string;
}

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  })}`;
}

/** Clause 4, from the policy row and the works' own royalties. */
export function saleClause(sale: SaleTerms | null): Clause {
  const heading = "4. If it sells";
  if (sale === null) {
    return {
      heading,
      body: "No commission policy is in force right now, so the terms of a sale cannot be stated. Do not sign this until one is. Ask us first.",
    };
  }

  const commission = `Should a work sell through ArtWall, the platform commission is ${formatBps(sale.platformBps)} of the sale price (commission policy version ${sale.policyVersion}).`;
  const curator =
    sale.curatorShareBps > 0
      ? ` If a curator has picked the work, a further ${formatBps(sale.curatorShareBps)} goes to them.`
      : "";
  const royalty =
    sale.works.length === 0
      ? ` On any later resale through ArtWall of a royalty-eligible work, the royalty set on that work returns to you: ${formatBps(sale.defaultRoyaltyBps)} unless you set a different rate for that work.`
      : ` On any later resale through ArtWall of a royalty-eligible work, the royalty set on that work returns to you: ${sale.works
          .map((work) => `${work.title} ${formatBps(work.royaltyBps)}`)
          .join(", ")}.`;

  return { heading, body: `${commission}${curator}${royalty}` };
}

/** Clauses 1 to 6: the same in the booking-step preview and in the signed text. */
function bookingClauses(terms: BookingTerms): Clause[] {
  return [
    {
      heading: "1. What you are booking",
      body: `${terms.slotLabels.join(", ") || "—"} at ${terms.venueName}, for ${terms.durationDays} day${terms.durationDays === 1 ? "" : "s"} from ${terms.startDate} to ${terms.endDate}.`,
    },
    {
      heading: "2. What it costs",
      body: `${terms.totalPaise === null ? "—" : rupees(terms.totalPaise)}, inclusive of any add-ons and ${terms.gstRatePct}% GST, invoiced under GSTIN ${terms.gstin}. Nothing further is charged for the exhibition itself.`,
    },
    {
      heading: "3. Your copyright",
      body: "You keep every right in your work. By exhibiting you grant Artwall Labs a limited, non-exclusive licence to display the piece and to photograph it for marketing while this booking runs. That licence ends when the booking does. It is never an assignment, and we never claim authorship.",
    },
    saleClause(terms.sale),
    {
      heading: "5. Condition and insurance",
      body: "Our staff photograph the work when it arrives and again when it comes down, and those photographs are the record if anything is disputed. Insuring the physical piece remains yours — we do not insure it for you, and we say so plainly rather than leaving you to discover it.",
    },
    {
      heading: "6. Cancelling",
      body:
        terms.refundPercentage === null
          ? "No refund policy is currently published. Do not sign this until one is — ask us first."
          : `${terms.refundPercentage}% of the fee is refunded if you cancel, whenever you cancel. One rule, applied the same way to everyone${terms.refundPolicyVersion !== null ? ` (policy version ${terms.refundPolicyVersion})` : ""}. This is the version in force for this booking and later changes to it do not apply to you.`,
    },
  ];
}

/**
 * The agreement text, as plain paragraphs.
 *
 * Deliberately readable rather than lawyerly. An agreement an artist actually
 * reads is worth more than one that is airtight and skipped — and every clause
 * here restates a rule the system already enforces, so there is nothing in it
 * that the software does not do.
 */
export function agreementClauses(facts: AgreementFacts): Clause[] {
  return [
    ...bookingClauses(facts),
    {
      heading: "7. Signing",
      body: `Signed electronically by ${facts.artistName}. An electronic signature is valid under section 6 of the Information Technology Act, 2000. We store the exact text you agreed to along with a cryptographic hash of it, so what you signed can be proven later.`,
    },
  ];
}

/**
 * What the booking step shows before anything is held or paid. Nothing is
 * signed there: the one signature is the typed name on the booking page after
 * payment (`signAgreement`), so clause 7 says that instead of claiming one.
 */
export function previewClauses(terms: BookingTerms): Clause[] {
  return [
    ...bookingClauses(terms),
    {
      heading: "7. Signing",
      body: "You sign this agreement once, after payment, on your booking page, by typing the name on your account. Nothing is signed at this step.",
    },
  ];
}

/** The canonical text that gets hashed. Whitespace-stable, so the hash is too. */
export function agreementText(facts: AgreementFacts): string {
  const header = `ARTWALL LABS — EXHIBITION AGREEMENT\nTerms version: ${TERMS_VERSION}\nBooking: ${facts.bookingId}\nArtist: ${facts.artistName}`;

  const body = agreementClauses(facts)
    .map((clause) => `${clause.heading}\n${clause.body}`)
    .join("\n\n");

  return `${header}\n\n${body}\n`;
}
