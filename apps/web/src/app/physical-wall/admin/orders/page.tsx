import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { features } from "@/config/site";
import { AdminOrderActions, PayoutForm } from "@/features/orders/components/order-actions";
import { getAdminOverview } from "@/features/orders/data";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { formatINR } from "@/features/physical-wall/money";

export const metadata: Metadata = { title: "Marketplace orders", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Minimal Finance view of marketplace sales: seller sub-orders with escrow
 * state, refunds, and the manual payout queue (Finance pays out of band and
 * records the bank UTR). Read-heavy by design; the write actions are
 * audited and finance_admin-gated server-side (orders/actions/orders.ts).
 */
/** Staff wording for the seller sub-order states (the raw enum read as code). */
const SELLER_ORDER_STATUS: Record<string, string> = {
  pending_payment: "Awaiting payment",
  expired: "Expired",
  cancelled: "Cancelled",
  paid: "Paid, artist to accept",
  processing: "Preparing",
  shipped: "Shipped",
  delivered: "Delivered",
  completed: "Completed",
  refund_pending: "Refund pending",
  refunded: "Refunded",
};

const ESCROW_STATUS: Record<string, string> = {
  held: "Held",
  released: "Released",
  refunded: "Refunded",
};

export default async function MarketplaceOrdersAdminPage() {
  if (!features.marketplaceCheckout) notFound();
  await requireAnyAdminRolePage(["finance_admin", "operations_admin"], "/physical-wall/admin/orders");
  const { orders, payouts, totals } = await getAdminOverview();

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-display">Marketplace orders</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm leading-6">
          One row per seller sub-order. A buyer who bought from several artists has one row for each; refunds, shipping and release are per row.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ["Paid GMV", formatINR(totals.gmvPaise)],
          ["Held in escrow", formatINR(totals.heldPaise)],
          ["Payouts owed", formatINR(totals.owedPaise)],
          ["Stuck refunds", String(totals.stuckRefunds)],
        ].map(([label, value]) => (
          <div key={label} className="border-hairline rounded-md border p-4">
            <p className="text-label text-ink-muted tracking-wider uppercase">{label}</p>
            <p className="font-heading text-section mt-2 tabular-nums">{value}</p>
          </div>
        ))}
      </div>

      <section aria-label="Payouts">
        <h2 className="font-heading text-card">Payouts</h2>
        {payouts.length === 0 ? (
          <p className="text-ink-muted mt-2 text-sm">Nothing owed yet.</p>
        ) : (
          <div className="border-hairline mt-3 overflow-x-auto rounded-md border">
          <table className="w-full min-w-[44rem] text-left text-sm [&_td]:px-3 [&_th]:px-3">
            <thead className="text-ink-muted text-xs whitespace-nowrap uppercase">
              <tr>
                <th className="py-2">Order</th>
                <th>Payee</th>
                <th>Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id} className="border-hairline border-t">
                  <td className="py-2 whitespace-nowrap">{p.orderNumber}</td>
                  <td>
                    {p.payeeName} ({p.payeeKind}){!p.identityVerified && <span className="text-destructive"> · identity not verified</span>}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">{formatINR(p.amountPaise)}</td>
                  <td>{p.statusLabel}</td>
                  <td>{p.status === "owed" && <PayoutForm payoutId={p.id} identityVerified={p.identityVerified} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <section aria-label="Seller orders">
        <h2 className="font-heading text-card">Seller orders</h2>
        <div className="border-hairline mt-3 overflow-x-auto rounded-md border">
        <table className="w-full min-w-[56rem] text-left text-sm [&_td]:px-3 [&_th]:px-3">
          <thead className="text-ink-muted text-xs whitespace-nowrap uppercase">
            <tr>
              <th className="py-2">Order</th>
              <th>Artist</th>
              <th>Status</th>
              <th>Total</th>
              <th>Refunded</th>
              <th>Commission</th>
              <th>Escrow</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} className="border-hairline border-t align-top">
                <td className="py-2 whitespace-nowrap">{o.orderNumber}</td>
                <td>{o.sellerName}</td>
                <td className="whitespace-nowrap">{SELLER_ORDER_STATUS[o.status] ?? o.status}</td>
                <td className="whitespace-nowrap tabular-nums">{formatINR(o.totalPaise)}</td>
                <td className="whitespace-nowrap tabular-nums">{o.refundedPaise ? formatINR(o.refundedPaise) : "—"}</td>
                <td className="whitespace-nowrap tabular-nums">{formatINR(o.platformFeePaise)}</td>
                <td className="whitespace-nowrap">{o.holdStatus ? (ESCROW_STATUS[o.holdStatus] ?? o.holdStatus) : "—"}</td>
                <td>
                  <AdminOrderActions sellerOrderId={o.id} status={o.status} totalPaise={o.totalPaise} refundedPaise={o.refundedPaise} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>
    </div>
  );
}
