import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  isRazorpayConfigured: () => true,
  createMarketplaceOrder: vi.fn(async () => ({ id: `order_${crypto.randomUUID().slice(0, 12)}` })),
}));

import sitemap, { generateSitemaps } from "@/app/sitemap";
import { updateArtwork } from "@/app/actions/artworks";
import { listTestListings, setTestListing } from "@/features/artworks/actions/test-listing";
import { getPublicCollection } from "@/features/collections/actions";
import { runDemandAggregation } from "@/features/demand/aggregate";
import { countListedToday, loadNewlyListed, loadTrending } from "@/features/home/marketplace-data";
import { discoverArtworks, getArtworkDetail } from "@/features/marketplace/actions";
import { relatedArtworks } from "@/features/marketplace/related";
import { addToCart } from "@/features/orders/actions/cart";
import { placeCheckout } from "@/features/orders/actions/checkout";
import { loadCart } from "@/features/orders/cart";
import { getPublicArtistProfile } from "@/lib/artist-profiles";

/**
 * 0139: the admin-only test listing. Who may set it, what the artist's own
 * edit path may and may not do with it, where the work disappears from, and
 * that checkout charges ₹1 with no shipping for it.
 */

afterAll(purgeTestData);
beforeAll(async () => {
  if ((await q(`select 1 from commission_policy_versions where effective_to is null`)).length === 0) {
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 500, 8100, 1000, 0, 400)`,
      [tid("cpv")]
    );
  }
});

const address = { name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", city: "Jaipur", state: "Rajasthan", pincode: "302001" };
const reason = "end to end purchase check";

async function seller() {
  const user = await makeUser();
  await makeProfile(user.id, { published: true });
  await verifyIdentity(user.id);
  return user;
}

/** A public, priced work with an image (the artist's edit path runs the publish gate on a public work). */
async function work(owner: TestUser, opts: { title?: string; category?: string; pricePaise?: number } = {}) {
  const id = await makeArtwork(owner.id, { title: opts.title, category: opts.category ?? null, pricePaise: opts.pricePaise ?? 100_000 });
  await q(`update artworks set "imageUrl" = 'https://example.com/w.jpg' where id = $1`, [id]);
  return id;
}

async function financeAdmin() {
  const admin = await makeUser("admin");
  await grantTestAdminRole(admin.id, "finance_admin");
  return admin;
}

/** Flag as a finance admin; `price` null keeps the work's current price. */
async function flag(artworkId: string, price: string | null = "1") {
  actAs(await financeAdmin());
  const r = await setTestListing({ artworkId, on: true, price: price ?? undefined, reason });
  if (!r.ok) throw new Error(`setTestListing failed: ${r.error}`);
  return r.data;
}

const row = async (id: string) =>
  (
    await q<{ is_test_listing: boolean; price_paise: number | null; test_listing_set_at: Date | null }>(
      `select is_test_listing, price_paise, test_listing_set_at from artworks where id = $1`,
      [id]
    )
  )[0];

const flatShipping = async () =>
  (await q<{ flat_shipping_paise: number }>(`select flat_shipping_paise from marketplace_settings where id = 1`))[0].flat_shipping_paise;

describe("who can set a test listing", () => {
  it("a finance admin can flag a work and price it at ₹1, audited with reason and before/after", async () => {
    const artist = await seller();
    const art = await work(artist, { pricePaise: 80_000 });
    expect((await row(art)).is_test_listing).toBe(false);

    const admin = await financeAdmin();
    actAs(admin);
    const r = await setTestListing({ artworkId: art, on: true, price: "1", reason });
    expect(r).toEqual({ ok: true, data: { isTestListing: true, pricePaise: 100 } });
    const saved = await row(art);
    expect(saved).toMatchObject({ is_test_listing: true, price_paise: 100 });
    expect(saved.test_listing_set_at).not.toBeNull();

    const audit = await q<{ actor_id: string; before: unknown; after: unknown; justification: string }>(
      `select actor_id, before, after, justification from pw_audit_log where action = 'artwork.test_listing.on' and subject_id = $1`,
      [art]
    );
    expect(audit).toEqual([
      {
        actor_id: admin.id,
        before: { isTestListing: false, pricePaise: 80_000 },
        after: { isTestListing: true, pricePaise: 100, reason },
        justification: reason,
      },
    ]);
    expect((await listTestListings()).map((t) => t.artworkId)).toContain(art);
  });

  it("the artist, a plain admin and a content admin cannot set it, and nothing is written", async () => {
    const artist = await seller();
    const art = await work(artist);
    const plainAdmin = await makeUser("admin");
    const contentAdmin = await makeUser("admin");
    await grantTestAdminRole(contentAdmin.id, "content_admin");
    for (const who of [artist, plainAdmin, contentAdmin]) {
      actAs(who);
      const r = await setTestListing({ artworkId: art, on: true, price: "1", reason });
      expect(r.ok, who.name).toBe(false);
      expect(await listTestListings()).toEqual([]);
    }
    expect(await row(art)).toMatchObject({ is_test_listing: false, price_paise: 100_000 });
    expect(await q(`select 1 from pw_audit_log where subject_id = $1 and action like 'artwork.test_listing%'`, [art])).toEqual([]);
  });

  it("needs a reason; a super admin can turn it off, which puts the ₹500 floor back", async () => {
    const artist = await seller();
    const art = await work(artist);
    actAs(await financeAdmin());
    expect((await setTestListing({ artworkId: art, on: true, price: "1", reason: "abc" })).ok).toBe(false);
    expect((await row(art)).is_test_listing).toBe(false);
    await flag(art);

    const sup = await makeUser("admin");
    await grantTestAdminRole(sup.id, "super_admin");
    actAs(sup);
    // Turning off with a below-floor price given is refused; with none, the ₹1 price is cleared.
    expect((await setTestListing({ artworkId: art, on: false, price: "1", reason })).ok).toBe(false);
    const off = await setTestListing({ artworkId: art, on: false, reason });
    expect(off).toEqual({ ok: true, data: { isTestListing: false, pricePaise: null } });
    expect(await row(art)).toMatchObject({ is_test_listing: false, price_paise: null, test_listing_set_at: null });
    const audit = await q<{ before: unknown; after: unknown }>(
      `select before, after from pw_audit_log where action = 'artwork.test_listing.off' and subject_id = $1`,
      [art]
    );
    expect(audit).toEqual([{ before: { isTestListing: true, pricePaise: 100 }, after: { isTestListing: false, pricePaise: null, reason } }]);
    expect((await setTestListing({ artworkId: art, on: false, reason })).ok).toBe(false);
  });
});

describe("the artist's own edit path", () => {
  const edit = (price: string, extra: Record<string, unknown> = {}) => ({ title: "Kept", status: "available", isPublic: true, price, ...extra });

  it("still refuses ₹1 on an unflagged work, and cannot set the flag itself", async () => {
    const artist = await seller();
    const art = await work(artist);
    actAs(artist);
    const refused = await updateArtwork(art, edit("1"));
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("₹500") });
    // An extra field in the form data is stripped, not written.
    const sneaky = await updateArtwork(art, edit("1", { isTestListing: true, is_test_listing: true }));
    expect(sneaky.ok).toBe(false);
    expect((await updateArtwork(art, edit("600", { isTestListing: true }))).ok).toBe(true);
    expect(await row(art)).toMatchObject({ is_test_listing: false, price_paise: 60_000 });
  });

  it("may price a flagged work from ₹1, and editing it never clears the flag", async () => {
    const artist = await seller();
    const art = await work(artist);
    await flag(art, null);
    expect((await row(art)).price_paise).toBe(100_000);

    actAs(artist);
    const saved = await updateArtwork(art, edit("2", { isTestListing: false }));
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    expect(await row(art)).toMatchObject({ is_test_listing: true, price_paise: 200 });
    expect((await updateArtwork(art, edit("5000001"))).ok).toBe(false);
  });
});

describe("where a test listing is shown", () => {
  it("is absent from discover, search, home, related, profile, collections and sitemap, and present at its own page", async () => {
    const artist = await seller();
    const word = `tl${Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 8)}`;
    const category = tid("cat");
    const flagged = await work(artist, { title: `${word} flagged`, category });
    const normal = await work(artist, { title: `${word} normal`, category });
    await flag(flagged);
    actAs(null);

    const ids = (items: { id: string }[]) => items.map((i) => i.id);
    const discovered = ids((await discoverArtworks({ sort: "recent", limit: 96 })).items);
    expect(discovered).toContain(normal);
    expect(discovered).not.toContain(flagged);
    const searched = ids((await discoverArtworks({ q: word })).items);
    expect(searched).toEqual([normal]);
    expect(ids((await discoverArtworks({ category })).items)).toEqual([normal]);

    const newly = ids(await loadNewlyListed(50));
    expect(newly).toContain(normal);
    expect(newly).not.toContain(flagged);
    const before = await countListedToday();
    await q(`update artworks set is_test_listing = false where id = $1`, [flagged]);
    expect(await countListedToday()).toBe(before + 1);
    await q(`update artworks set is_test_listing = true where id = $1`, [flagged]);

    // Demand: no score is computed for it, and a stale one never reaches a rail.
    await q(`insert into demand_signals (artwork_id, signal_type, weight, value) values ($1, 'view', 1, 1), ($2, 'view', 1, 1)`, [flagged, normal]);
    await runDemandAggregation();
    expect(await q(`select 1 from demand_aggregates where artwork_id = $1`, [flagged])).toEqual([]);
    expect(await q(`select 1 from demand_aggregates where artwork_id = $1`, [normal])).toHaveLength(1);
    await q(
      `insert into demand_aggregates (artwork_id, score) values ($1, 2000000000), ($2, 2000000000)
       on conflict (artwork_id) do update set score = excluded.score`,
      [flagged, normal]
    );
    const trending = ids(await loadTrending(50));
    expect(trending).toContain(normal);
    expect(trending).not.toContain(flagged);

    const other = await work(artist, { category });
    expect(ids(await relatedArtworks(other))).toEqual([normal]);

    const profile = await getPublicArtistProfile(artist.id.replace(/_/g, "-"));
    expect(profile?.artworks.map((a) => a.id)).toEqual(expect.arrayContaining([normal]));
    expect(profile?.artworks.map((a) => a.id)).not.toContain(flagged);

    const slug = tid("col");
    await q(`insert into collections (id, owner_id, title, visibility, slug) values ($1, $2, 'Set', 'public', $1)`, [slug, artist.id]);
    await q(`insert into collection_artworks (collection_id, artwork_id, "position") values ($1, $2, 0), ($1, $3, 1)`, [slug, flagged, normal]);
    expect((await getPublicCollection(slug))?.artworks.map((a) => a.artworkId)).toEqual([normal]);

    const chunks = await generateSitemaps();
    const urls = (await Promise.all(chunks.slice(1).map((c) => sitemap({ id: Promise.resolve(String(c.id)) })))).flat().map((e) => e.url);
    expect(urls.some((u) => u.endsWith(`/artwork/${normal}`))).toBe(true);
    expect(urls.some((u) => u.endsWith(`/artwork/${flagged}`))).toBe(false);

    const detail = await getArtworkDetail(flagged);
    expect(detail).toMatchObject({ id: flagged, isTestListing: true, pricePaise: 100 });
    expect(await getArtworkDetail(normal)).toMatchObject({ isTestListing: false });
  });
});

describe("checkout for a test listing", () => {
  it("charges ₹1 with no shipping, in the cart and at checkout", async () => {
    const artist = await seller();
    const art = await work(artist);
    await flag(art);
    const buyer = await makeUser();
    actAs(buyer);
    expect((await addToCart({ artworkId: art })).ok).toBe(true);
    const cart = await loadCart(buyer.id);
    expect(cart.hasIssues).toBe(false);
    expect(cart.totals).toMatchObject({ subtotalPaise: 100, shippingPaise: 0, totalPaise: 100 });

    const placed = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    if (!placed.ok) return;
    expect(placed.data.amountPaise).toBe(100);
    expect(
      await q(`select subtotal_paise, shipping_paise, total_paise from orders where id = $1`, [placed.data.orderId])
    ).toEqual([{ subtotal_paise: 100, shipping_paise: 0, total_paise: 100 }]);
  });

  it("keeps shipping for a normal work in the same seller's parcel, and for another seller", async () => {
    const shipping = await flatShipping();
    expect(shipping).toBeGreaterThan(0);
    const artist = await seller();
    const flagged = await work(artist);
    const normal = await work(artist, { pricePaise: 60_000 });
    const otherArtist = await seller();
    const otherNormal = await work(otherArtist, { pricePaise: 70_000 });
    await flag(flagged);

    const buyer = await makeUser();
    actAs(buyer);
    for (const id of [flagged, normal, otherNormal]) expect((await addToCart({ artworkId: id })).ok).toBe(true);
    const cart = await loadCart(buyer.id);
    const bySeller = Object.fromEntries(cart.groups.map((g) => [g.sellerId, g]));
    expect(bySeller[artist.id]).toMatchObject({ subtotalPaise: 60_100, shippingPaise: shipping });
    expect(bySeller[otherArtist.id]).toMatchObject({ subtotalPaise: 70_000, shippingPaise: shipping });
    expect(cart.totals).toMatchObject({ subtotalPaise: 130_100, shippingPaise: 2 * shipping, totalPaise: 130_100 + 2 * shipping });

    const placed = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    if (!placed.ok) return;
    expect(placed.data.amountPaise).toBe(cart.totals.totalPaise);
    const subOrders = await q<{ seller_id: string; shipping_paise: number }>(
      `select seller_id, shipping_paise from seller_orders where order_id = $1`,
      [placed.data.orderId]
    );
    expect(Object.fromEntries(subOrders.map((s) => [s.seller_id, s.shipping_paise]))).toEqual({ [artist.id]: shipping, [otherArtist.id]: shipping });
  });
});
