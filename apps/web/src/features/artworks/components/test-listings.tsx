"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { listTestListings, setTestListing, type TestListing } from "@/features/artworks/actions/test-listing";
import { IDLE, type ActionState, type Result } from "@/features/physical-wall/action-state";
import { Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";
import { formatINR } from "@/features/physical-wall/money";

const toState = (r: Result<unknown>, done: string): ActionState =>
  r.ok ? { status: "ok", message: done } : { status: "error", message: r.error };

/** Finance and super admins: flag a work as a ₹1 test listing (0139), and take the flag off again. */
export function TestListings() {
  const [items, setItems] = useState<TestListing[]>([]);
  const [artworkId, setArtworkId] = useState("");
  const [price, setPrice] = useState("1");
  const [reason, setReason] = useState("");
  const [offWhy, setOffWhy] = useState<Record<string, string>>({});
  const [state, setState] = useState<ActionState>(IDLE);

  const refresh = () => listTestListings().then(setItems);

  useEffect(() => {
    let live = true;
    listTestListings().then((data) => {
      if (live) setItems(data);
    });
    return () => {
      live = false;
    };
  }, []);

  async function turnOn() {
    const result = await setTestListing({ artworkId, on: true, price, reason });
    setState(toState(result, "Saved as a test listing."));
    if (!result.ok) return;
    setArtworkId("");
    setReason("");
    await refresh();
  }

  async function turnOff(id: string) {
    const result = await setTestListing({ artworkId: id, on: false, reason: offWhy[id] ?? "" });
    setState(toState(result, "Test listing turned off."));
    if (result.ok) await refresh();
  }

  return (
    <section aria-labelledby="test-listings" className="flex flex-col gap-4">
      <div>
        <h2 id="test-listings" className="font-heading text-section">
          Test listings
        </h2>
        <p className="text-ink-muted mt-1 max-w-2xl text-sm leading-6">
          A test listing can be priced from ₹1 and is charged no shipping at checkout, so the team can run a real purchase end to end.
          It is hidden from discovery, search, the homepage, profiles, collections and the sitemap; only its own page link works.
          Turning it off puts the ₹500 floor back, and a price under ₹500 becomes price on request.
        </p>
      </div>

      <form action={turnOn} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <Field label="Artwork id" htmlFor="test-artwork-id" hint="The last part of the artwork's page address.">
          <input id="test-artwork-id" className={inputClass} value={artworkId} onChange={(e) => setArtworkId(e.target.value)} required maxLength={64} />
        </Field>
        <Field label="Price (₹)" htmlFor="test-price" hint="From ₹1. Leave blank to keep the current price.">
          <input id="test-price" className={inputClass} type="number" min={1} step="any" value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label="Reason" htmlFor="test-reason" hint="Kept in the audit log.">
          <input id="test-reason" className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={500} />
        </Field>
        <div>
          <SubmitButton disabled={!artworkId.trim() || reason.trim().length < 5}>Make test listing</SubmitButton>
        </div>
        <FormStatus state={state} />
      </form>

      {items.length === 0 ? (
        <p className="text-ink-muted text-sm">No work is a test listing.</p>
      ) : (
        <ul className="flex max-w-xl flex-col gap-3">
          {items.map((item) => (
            <li key={item.artworkId} className="border-hairline flex flex-wrap items-start justify-between gap-3 rounded-md border p-4">
              <div className="min-w-0 flex-1">
                <Link href={`/artwork/${item.artworkId}`} className="text-ink text-sm font-medium break-words underline">
                  {item.title}
                </Link>
                <p className="text-ink-muted mt-1 text-xs break-all">{item.artworkId}</p>
                <p className="text-ink-muted mt-1 text-xs break-words">
                  {item.artistName ?? "Unknown artist"} · {item.pricePaise != null ? formatINR(item.pricePaise) : "No price"} · {item.status}
                  {!item.isPublic && " · private"}
                  {item.setAt && ` · since ${new Date(item.setAt).toLocaleDateString("en-IN", { dateStyle: "medium" })}`}
                </p>
              </div>
              <form action={() => turnOff(item.artworkId)} className="flex flex-col gap-2">
                <input aria-label="Reason for turning the test listing off" placeholder="Reason" className={inputClass} minLength={5} maxLength={500} value={offWhy[item.artworkId] ?? ""} onChange={(e) => setOffWhy({ ...offWhy, [item.artworkId]: e.target.value })} />
                <SubmitButton variant="quiet">Turn off</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
