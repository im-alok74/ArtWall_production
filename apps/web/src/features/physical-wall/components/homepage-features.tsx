"use client";

import { useEffect, useState } from "react";

import { IDLE, type ActionState, type Result } from "@/features/physical-wall/action-state";
import {
  featureOnHomepage,
  listHomepageFeatures,
  unfeatureFromHomepage,
  type HomepageFeature,
} from "@/features/physical-wall/actions/homepage-features";
import { Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";

const toState = (r: Result<unknown>, done: string): ActionState =>
  r.ok ? { status: "ok", message: done } : { status: "error", message: r.error };

/** Content admins: pick the works shown behind the homepage hero. */
export function HomepageFeatures() {
  const [items, setItems] = useState<HomepageFeature[]>([]);
  const [artworkId, setArtworkId] = useState("");
  const [justification, setJustification] = useState("");
  const [removeWhy, setRemoveWhy] = useState<Record<string, string>>({});
  const [state, setState] = useState<ActionState>(IDLE);

  const refresh = () => listHomepageFeatures().then(setItems);

  useEffect(() => {
    let live = true;
    listHomepageFeatures().then((data) => {
      if (live) setItems(data);
    });
    return () => {
      live = false;
    };
  }, []);

  async function feature() {
    const result = await featureOnHomepage({ artworkId, justification });
    setState(toState(result, "Artwork featured on the homepage."));
    if (!result.ok) return;
    setArtworkId("");
    setJustification("");
    await refresh();
  }

  async function unfeature(id: string) {
    const result = await unfeatureFromHomepage(id, removeWhy[id] ?? "");
    setState(toState(result, "Removed from the homepage."));
    if (result.ok) await refresh();
  }

  return (
    <section aria-labelledby="homepage-features" className="flex flex-col gap-4">
      <div>
        <h2 id="homepage-features" className="font-heading text-section">
          Homepage hero
        </h2>
        <p className="text-ink-muted mt-1 text-sm leading-6">
          The works shown behind the homepage hero, most recent pick first. Only a public, published, available work with an image, by a verified artist, can be featured, and a pick that later stops meeting that is hidden on its own. With no showable pick, the hero uses recent works by verified artists instead.
        </p>
      </div>

      <form action={feature} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <Field label="Artwork id" htmlFor="feature-artwork-id" hint="The last part of the artwork's page address.">
          <input id="feature-artwork-id" className={inputClass} value={artworkId} onChange={(e) => setArtworkId(e.target.value)} required maxLength={64} />
        </Field>
        <Field label="Justification" htmlFor="feature-justification" hint="Why you are picking it. Kept in the audit log.">
          <input id="feature-justification" className={inputClass} value={justification} onChange={(e) => setJustification(e.target.value)} required minLength={5} maxLength={500} />
        </Field>
        <SubmitButton>Feature on homepage</SubmitButton>
        <FormStatus state={state} />
      </form>

      {items.length === 0 ? (
        <p className="text-ink-muted text-sm">Nothing is featured. The hero shows recent works by verified artists.</p>
      ) : (
        <ul className="flex max-w-xl flex-col gap-3">
          {items.map((item) => (
            <li key={item.artworkId} className="border-hairline flex flex-wrap items-start justify-between gap-3 rounded-md border p-4">
              <div className="min-w-0 flex-1">
                <p className="text-ink text-sm font-medium break-words">{item.title}</p>
                <p className="text-ink-muted mt-1 text-xs break-all">{item.artworkId}</p>
                <p className="text-ink-muted mt-1 text-xs break-words">
                  {item.hiddenBecause ? `Hidden: ${item.hiddenBecause}` : "Showing"} · featured{" "}
                  {new Date(item.featuredAt).toLocaleDateString("en-IN", { dateStyle: "medium" })}
                </p>
              </div>
              <form action={() => unfeature(item.artworkId)} className="flex flex-col gap-2">
                <input aria-label="Justification for removing the pick" placeholder="Justification" className={inputClass} minLength={5} maxLength={500} value={removeWhy[item.artworkId] ?? ""} onChange={(e) => setRemoveWhy({ ...removeWhy, [item.artworkId]: e.target.value })} />
                <SubmitButton variant="quiet">Remove</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
