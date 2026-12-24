"use client";

import { useState } from "react";

import {
  BULK_TIERS,
  isTagProduct,
  MAX_QUOTE_QUANTITY,
  quoteTags,
  TAG_PRODUCT_IDS,
  TAG_PRODUCTS,
  type TagProduct,
} from "@/features/art-tags/pricing";
import { formatBps, formatINR } from "@/features/physical-wall/money";

/**
 * A price quote for tag hardware (Bible §9, §13). Arithmetic only: nothing is
 * ordered or paid here, and nothing is sent to the server.
 */
export function TagQuotePanel() {
  const [product, setProduct] = useState<TagProduct>("art_tag");
  const [quantityText, setQuantityText] = useState("10");

  const quantity = Number(quantityText);
  const valid = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= MAX_QUOTE_QUANTITY;
  const quote = valid ? quoteTags(product, quantity) : null;
  const nextTier = [...BULK_TIERS].reverse().find((tier) => valid && quantity < tier.minQuantity);

  return (
    <section aria-labelledby="tag-quote" className="studio-card flex flex-col gap-4 p-5">
      <div>
        <h2 id="tag-quote" className="text-studio-ink text-base font-medium">
          Price a tag order
        </h2>
        <p className="text-studio-muted mt-1 text-sm">
          Bulk pricing: 10 or more of one product is 10% off, 50 or more is 20% off. Ordering tags from ArtWall opens later; this is a quote only.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-studio-muted text-xs">Product</span>
          <select
            value={product}
            onChange={(e) => {
              if (isTagProduct(e.target.value)) setProduct(e.target.value);
            }}
            className="studio-input"
          >
            {TAG_PRODUCT_IDS.map((id) => (
              <option key={id} value={id}>
                {TAG_PRODUCTS[id].label} ({formatINR(TAG_PRODUCTS[id].unitPaise)} each)
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-studio-muted text-xs">Quantity</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_QUOTE_QUANTITY}
            step={1}
            value={quantityText}
            onChange={(e) => setQuantityText(e.target.value)}
            className="studio-input"
          />
        </label>
      </div>

      {quote ? (
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm" aria-live="polite">
          <dt className="text-studio-muted">
            {quote.quantity} × {formatINR(quote.unitPaise)}
          </dt>
          <dd className="text-studio-ink text-right tabular-nums">{formatINR(quote.subtotalPaise)}</dd>
          {quote.discountBps > 0 && (
            <>
              <dt className="text-studio-muted">Bulk discount ({formatBps(quote.discountBps)})</dt>
              <dd className="text-right text-green-700 tabular-nums">−{formatINR(quote.discountPaise)}</dd>
            </>
          )}
          <dt className="text-studio-ink font-medium">Total</dt>
          <dd className="text-studio-ink text-right font-medium tabular-nums">{formatINR(quote.totalPaise)}</dd>
          <dt className="text-studio-muted col-span-2 text-xs">Plus GST at the applicable rate, shown on the invoice.</dt>
        </dl>
      ) : (
        <p className="text-studio-muted text-sm">Enter a whole number from 1 to {MAX_QUOTE_QUANTITY.toLocaleString("en-IN")}.</p>
      )}

      {quote && nextTier && (
        <p className="text-studio-muted text-xs">
          Order {nextTier.minQuantity - quote.quantity} more for {formatBps(nextTier.discountBps)} off.
        </p>
      )}
    </section>
  );
}
