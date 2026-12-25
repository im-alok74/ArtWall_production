import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { features } from "@/config/site";
import { listMyOfferThreads } from "@/features/offers/actions";
import { awaitingPayment, buyerOfferLabel, DASHBOARD_PREVIEW, openBuyerOffers } from "@/features/orders/buyer-dashboard";
import { getBuyerOrders, getOwnedWorks } from "@/features/orders/data";
import { formatINR } from "@/features/physical-wall/money";
import { listSavedArtworks } from "@/features/social/actions";
import { getSessionUser } from "@/lib/session";
import { signInRedirectPath } from "@/lib/sign-in-redirect";

export const metadata: Metadata = { title: "Your dashboard", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const ORDER_LABEL: Record<string, string> = { pending_payment: "Awaiting payment", paid: "Paid", expired: "Expired", cancelled: "Cancelled" };

/**
 * The buyer's home (Bible §8 buyer route /dashboard): one page that pulls
 * together what /orders, /collection, /wishlist and /offers already show,
 * each with a link to the full page. No new data: every list comes from the
 * loader that backs its own page, scoped to the signed-in user.
 *
 * Orders and owned works exist only with marketplace checkout on, so those
 * two sections follow the same flag their pages do.
 */
export default async function BuyerDashboardPage() {
  const user = await getSessionUser();
  if (!user) redirect(signInRedirectPath("/dashboard"));

  const checkout = features.marketplaceCheckout;
  const [orders, owned, saved, threads] = await Promise.all([
    checkout ? getBuyerOrders(user.id) : Promise.resolve([] as Awaited<ReturnType<typeof getBuyerOrders>>),
    checkout ? getOwnedWorks(user.id) : Promise.resolve([] as Awaited<ReturnType<typeof getOwnedWorks>>),
    listSavedArtworks(),
    listMyOfferThreads(),
  ]);
  const offers = openBuyerOffers(threads, new Date());
  const unpaid = awaitingPayment(orders);

  return (
    <div className="mx-auto max-w-5xl px-6 py-12">
      <p className="text-signal text-eyebrow">Buying on ArtWall</p>
      <h1 className="font-heading text-display mt-3">Your dashboard</h1>

      <dl className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          ...(checkout
            ? [
                { label: "Orders", value: orders.length, href: "/orders" },
                { label: "Works owned", value: owned.length, href: "/collection" },
              ]
            : []),
          { label: "Saved", value: saved.length, href: "/wishlist" },
          { label: "Open offers", value: offers.length, href: "/offers" },
        ].map((s) => (
          <Link key={s.href} href={s.href} className="border-hairline hover:bg-muted rounded-md border p-4">
            <dt className="text-ink-muted text-xs tracking-wider uppercase">{s.label}</dt>
            <dd className="font-heading mt-1 text-2xl">{s.value}</dd>
          </Link>
        ))}
      </dl>

      {unpaid.length > 0 && (
        <p className="border-hairline mt-6 rounded-md border p-4 text-sm">
          {unpaid.length === 1 ? "One order is" : `${unpaid.length} orders are`} waiting for payment.{" "}
          <Link href={`/orders/${unpaid[0].orderNumber}`} className="underline">
            Finish paying
          </Link>
        </p>
      )}

      {checkout && (
        <Section title="Recent orders" href="/orders" empty={orders.length === 0 ? "No orders yet." : null}>
          <ul className="border-hairline divide-y border-y">
            {orders.slice(0, DASHBOARD_PREVIEW).map((o) => (
              <li key={o.id} className="py-3">
                <Link href={`/orders/${o.orderNumber}`} className="flex items-baseline justify-between gap-4 hover:underline">
                  <span className="min-w-0">
                    <span className="font-medium">{o.orderNumber}</span>
                    <span className="text-ink-muted block truncate text-sm">{o.titles.join(", ")}</span>
                  </span>
                  <span className="text-right text-sm">
                    {formatINR(o.totalPaise)}
                    <span className="text-ink-muted block">{ORDER_LABEL[o.status] ?? o.status}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        title="Open offers"
        href="/offers"
        empty={offers.length === 0 ? "No open offers. Make one from any priced artwork." : null}
      >
        <ul className="border-hairline divide-y border-y">
          {offers.slice(0, DASHBOARD_PREVIEW).map((t) => {
            const live = t.messages[t.messages.length - 1];
            return (
              <li key={t.threadId} className="flex items-baseline justify-between gap-4 py-3 text-sm">
                <Link href={`/artwork/${t.artworkId}`} className="min-w-0 truncate font-medium hover:underline">
                  {t.artworkTitle}
                </Link>
                <span className="text-right">
                  {live ? formatINR(live.amountPaise) : null}
                  <span className="text-ink-muted block">{buyerOfferLabel(t)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </Section>

      {checkout && (
        <Section title="Your collection" href="/collection" empty={owned.length === 0 ? "Works you buy appear here." : null}>
          <Tiles
            items={owned.slice(0, DASHBOARD_PREVIEW).map((w) => ({
              key: w.itemId,
              title: w.title,
              imageUrl: w.imageUrl,
              sub: w.artistName,
              href: w.artworkId ? `/artwork/${w.artworkId}` : `/orders/${w.orderNumber}`,
            }))}
          />
        </Section>
      )}

      <Section title="Saved works" href="/wishlist" empty={saved.length === 0 ? "Nothing saved yet." : null}>
        <Tiles
          items={saved.slice(0, DASHBOARD_PREVIEW).map((s) => ({
            key: s.id,
            title: s.title,
            imageUrl: s.item?.imageUrl ?? null,
            sub: s.item?.artistName ?? "No longer available",
            href: s.item ? `/artwork/${s.id}` : "/wishlist",
          }))}
        />
      </Section>

      <p className="text-ink-muted mt-12 text-sm">
        <Link href="/discover" className="underline">
          Discover more artworks
        </Link>
      </p>
    </div>
  );
}

function Section({
  title,
  href,
  empty,
  children,
}: {
  title: string;
  href: string;
  empty: string | null;
  children: ReactNode;
}) {
  return (
    <section className="mt-12">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="font-heading text-card">{title}</h2>
        <Link href={href} className="text-sm underline">
          See all
        </Link>
      </div>
      <div className="mt-4">{empty ? <p className="text-ink-muted text-sm">{empty}</p> : children}</div>
    </section>
  );
}

function Tiles({ items }: { items: { key: string; title: string; imageUrl: string | null; sub: string | null; href: string }[] }) {
  return (
    <ul className="grid grid-cols-2 gap-6 sm:grid-cols-4">
      {items.map((w) => (
        <li key={w.key} className="wrap-anywhere">
          <Link href={w.href} className="group block">
            <div className="bg-band relative aspect-[4/3] overflow-hidden rounded-lg">
              {w.imageUrl ? (
                <Image src={w.imageUrl} alt={w.title} fill sizes="(min-width:640px) 25vw, 50vw" className="object-cover" />
              ) : (
                <div className="text-ink-muted flex h-full items-center justify-center text-xs">No image</div>
              )}
            </div>
            <h3 className="mt-2 text-sm font-medium group-hover:underline">{w.title}</h3>
            {w.sub && <p className="text-ink-muted text-xs">{w.sub}</p>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
