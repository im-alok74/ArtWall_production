import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getPayableOffer } from "@/features/offers/pay";
import { requireBuyerPage } from "@/features/orders/authorize";
import { loadCart } from "@/features/orders/cart";
import { CheckoutForm } from "@/features/orders/components/checkout-form";
import { PAYMENT_HOLD_COPY } from "@/features/orders/payment-hold-copy";
import { formatINR } from "@/features/physical-wall/money";
import { loadTrustDimensionLevels } from "@/features/policy/trust";
import { TrustPanel } from "@/features/policy/trust-panel";
import { walletFor } from "@/features/rang/data";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** The artwork page's trust panel for one line, collapsed. Read uncached: this is the point of purchase. */
async function LineTrust({ artworkId, title }: { artworkId: string; title: string }) {
  const levels = await loadTrustDimensionLevels(artworkId);
  return (
    <details className="mt-3 text-sm">
      <summary className="wrap-anywhere cursor-pointer underline">Trust &amp; provenance: {title}</summary>
      <TrustPanel levels={levels} />
    </details>
  );
}

export default async function CheckoutPage({ searchParams }: { searchParams: Promise<{ only?: string | string[]; offer?: string | string[] }> }) {
  const { only: raw, offer: rawOffer } = await searchParams;
  const offerId = typeof rawOffer === "string" && rawOffer ? rawOffer : null;
  if (offerId) {
    const buyer = await requireBuyerPage(`/checkout?offer=${encodeURIComponent(offerId)}`);
    const offer = await getPayableOffer(buyer.id, offerId);
    if (!offer) redirect("/offers");
    return (
      <div className="mx-auto max-w-3xl px-6 py-12">
        <h1 className="font-heading text-display">Checkout</h1>
        <section className="border-hairline mt-6 rounded-md border p-4 text-sm" aria-label="Order summary">
          <p className="flex justify-between py-0.5">
            <span>{offer.title} (agreed price)</span>
            <span>{formatINR(offer.amountPaise)}</span>
          </p>
          <p className="text-ink-muted mt-2 flex justify-between">
            <span>Shipping</span>
            <span>{formatINR(offer.shippingPaise)}</span>
          </p>
          <p className="mt-2 flex justify-between text-base font-medium">
            <span>Total</span>
            <span>{formatINR(offer.amountPaise + offer.shippingPaise)}</span>
          </p>
          <p className="text-ink-muted mt-2 text-xs">Pay by {offer.payUntil.toLocaleString("en-IN")}. {PAYMENT_HOLD_COPY.offerCheckout}</p>
        </section>
        <LineTrust artworkId={offer.artworkId} title={offer.title} />
        <CheckoutForm prefillName={buyer.name} prefillEmail={buyer.email} offerId={offerId} />
      </div>
    );
  }
  // "Buy now" checks out one line; the rest of the cart stays put.
  const only = typeof raw === "string" && raw ? raw : null;
  const buyer = await requireBuyerPage(only ? `/checkout?only=${encodeURIComponent(only)}` : "/checkout");
  const [cart, wallet] = await Promise.all([loadCart(buyer.id, only), walletFor(buyer.id)]);
  if (cart.lines.length === 0 || cart.hasIssues || cart.overLimit) redirect("/cart");

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="font-heading text-display">Checkout</h1>
      <section className="border-hairline mt-6 rounded-md border p-4 text-sm" aria-label="Order summary">
        {cart.lines.map((l) => (
          <p key={l.artworkId} className="flex justify-between py-0.5">
            <span>{l.title}</span>
            <span>{l.pricePaise ? formatINR(l.pricePaise) : ""}</span>
          </p>
        ))}
        <p className="text-ink-muted mt-2 flex justify-between">
          <span>
            Shipping ({cart.groups.length} {cart.groups.length === 1 ? "artist" : "artists"})
          </span>
          <span>{formatINR(cart.totals.shippingPaise)}</span>
        </p>
        <p className="mt-2 flex justify-between text-base font-medium">
          <span>Total</span>
          <span>{formatINR(cart.totals.totalPaise)}</span>
        </p>
        {cart.groups.length > 1 && (
          <p className="text-ink-muted mt-3 text-xs">
            You&rsquo;re buying from {cart.groups.length} artists with one payment. Each artist accepts, ships and is paid separately, so a problem with one never affects the others.
          </p>
        )}
        <p className="text-ink-muted mt-2 text-xs">
          {PAYMENT_HOLD_COPY.cartCheckout}{" "}
          <Link href="/cart" className="underline">
            {only ? "View your whole cart" : "Edit cart"}
          </Link>
        </p>
      </section>
      {cart.lines.map((l) => (
        <LineTrust key={l.artworkId} artworkId={l.artworkId} title={l.title} />
      ))}
      <CheckoutForm
        prefillName={buyer.name}
        prefillEmail={buyer.email}
        onlyArtworkId={only}
        rangBalancePaise={wallet.balancePaise}
        totalPaise={cart.totals.totalPaise}
      />
    </div>
  );
}
