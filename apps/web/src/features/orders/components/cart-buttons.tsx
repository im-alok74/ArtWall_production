"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { signInRedirectPath } from "@/lib/sign-in-redirect";
import { addCollectionToCart, addToCart, removeFromCart, removeUnavailableFromCart } from "@/features/orders/actions/cart";

/** Shared: run a cart action, show its message, refresh the page. */
function useCartAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const run = (fn: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, then?: () => void, okText?: (d: unknown) => string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setMessage({ text: r.error, error: true });
        return;
      }
      setMessage(okText ? { text: okText(r.data), error: false } : null);
      if (then) then();
      else router.refresh();
    });
  return { pending, message, run };
}

function Message({ message }: { message: { text: string; error: boolean } | null }) {
  const pathname = usePathname();
  if (!message) return null;
  return (
    <p role={message.error ? "alert" : "status"} className={`mt-2 text-sm ${message.error ? "text-destructive" : "text-ink-muted"}`}>
      {message.text}
      {message.error && message.text.startsWith("Sign in") && (
        <>
          {" "}
          <Link href={signInRedirectPath(pathname)} className="underline">
            Sign in
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * "Add to cart" and "Buy now" (buy-now checks out this one line only).
 *
 * `compact` is the artwork-card version: the same two actions as small text
 * buttons, matching the signed-out card's "Buy" link, so a signed-in grid
 * does not turn into a column of black buttons. The artwork page uses the
 * full version, where Buy now is the one filled button.
 */
export function AddToCartButtons({ artworkId, compact = false }: { artworkId: string; compact?: boolean }) {
  const router = useRouter();
  const { pending, message, run } = useCartAction();
  const buyNow = () =>
    run(() => addToCart({ artworkId }), () => router.push(`/checkout?only=${encodeURIComponent(artworkId)}`));
  const add = () => run(() => addToCart({ artworkId }), undefined, () => "Added to your cart.");

  if (compact) {
    const text =
      "inline-flex min-h-11 items-center font-medium tracking-wider uppercase underline-offset-4 hover:underline disabled:opacity-50";
    return (
      <div data-testid="add-to-cart">
        <div className="flex items-center gap-4">
          <button type="button" disabled={pending} className={text} onClick={buyNow}>
            Buy
          </button>
          <button type="button" disabled={pending} className={`${text} text-muted-foreground`} onClick={add}>
            Add to cart
          </button>
        </div>
        <Message message={message} />
      </div>
    );
  }

  return (
    <div className="mt-4" data-testid="add-to-cart">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={pending} className="studio-button w-full sm:w-auto" onClick={buyNow}>
          Buy now
        </button>
        <button
          type="button"
          disabled={pending}
          className="studio-button studio-button-secondary flex-1 sm:flex-none"
          onClick={add}
        >
          Add to cart
        </button>
        <Link href="/cart" className="text-ink-muted px-2 text-sm underline">
          View cart
        </Link>
      </div>
      <Message message={message} />
    </div>
  );
}

export function AddCollectionToCartButton({ collectionId }: { collectionId: string }) {
  const { pending, message, run } = useCartAction();
  return (
    <div className="mt-6">
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() =>
          run(
            () => addCollectionToCart({ collectionId }),
            undefined,
            (d) => {
              const r = d as { added: number; alreadyInCart: number; skipped: unknown[] };
              return `Added ${r.added} to your cart${r.alreadyInCart ? `, ${r.alreadyInCart} already there` : ""}${r.skipped.length ? `, ${r.skipped.length} not available` : ""}.`;
            }
          )
        }
      >
        Add all available works to cart
      </button>
      <Link href="/cart" className="text-ink-muted ml-3 text-sm underline">
        View cart
      </Link>
      <Message message={message} />
    </div>
  );
}

export function RemoveFromCartButton({ artworkId }: { artworkId: string }) {
  const { pending, message, run } = useCartAction();
  return (
    <>
      <button type="button" disabled={pending} className="text-ink-muted text-sm underline" onClick={() => run(() => removeFromCart({ artworkId }))}>
        Remove
      </button>
      <Message message={message} />
    </>
  );
}

export function RemoveUnavailableButton() {
  const { pending, message, run } = useCartAction();
  return (
    <div>
      <button type="button" disabled={pending} className="studio-button" onClick={() => run(() => removeUnavailableFromCart({}))}>
        Remove unavailable items
      </button>
      <Message message={message} />
    </div>
  );
}
