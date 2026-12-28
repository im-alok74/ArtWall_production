import {
  previewClauses,
  type BookingTerms,
} from "@/features/physical-wall/agreement";

/**
 * Step 5 of the booking flow: the exhibition agreement, read before paying.
 *
 * Nothing is signed here. This step used to say "I sign it electronically"
 * while only setting a checkbox in the browser, and then the artist was asked
 * to sign again with a typed name after payment, which is the only signature
 * that is ever stored. Now the wording matches what happens: the artist
 * confirms they have read the terms, and signs once, after payment (F20).
 *
 * The clauses come from `previewClauses`, the same builder as the signed
 * text, and the sale figures come from the commission policy and the works'
 * own royalties (Bible §A15, §A2), so this preview cannot quote a different
 * commission from the one the agreement will carry.
 */
export function AgreementStep({
  terms,
  agreed,
  onAgreedChange,
  headingRef,
}: {
  terms: BookingTerms;
  agreed: boolean;
  onAgreedChange: (agreed: boolean) => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  return (
    <section>
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-section focus:outline-none"
      >
        The exhibition agreement
      </h2>
      <p className="text-ink-muted mt-2 text-sm leading-6">
        Generated from this booking. Read it now. You sign it once, after
        payment, from your booking page, and these are the terms you will be
        asked to sign, including the refund terms.
      </p>

      <div className="border-hairline bg-band mt-6 max-h-72 overflow-y-auto rounded-md border p-5 text-sm leading-7">
        <p className="text-ink font-medium">ARTWALL LABS · EXHIBITION AGREEMENT</p>
        {previewClauses(terms).map((clause) => (
          <p key={clause.heading} className="text-ink-muted mt-3">
            <strong className="text-ink">{clause.heading}</strong> {clause.body}
          </p>
        ))}
      </div>

      <label className="mt-5 flex cursor-pointer gap-3 text-sm leading-6">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(event) => onAgreedChange(event.target.checked)}
          className="mt-1 size-4 shrink-0"
        />
        <span>I have read the agreement and will sign it after payment.</span>
      </label>
    </section>
  );
}
