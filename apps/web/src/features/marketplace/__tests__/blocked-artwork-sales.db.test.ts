import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }));
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  isRazorpayConfigured: () => true,
  createMarketplaceOrder: vi.fn(async () => ({ id: `order_${crypto.randomUUID().slice(0, 12)}` })),
}));

import { makeOffer } from "@/features/offers/actions";
import { addToCart } from "@/features/orders/actions/cart";
import { placeCheckout } from "@/features/orders/actions/checkout";
import { discoverArtworks, getArtworkDetail } from "@/features/marketplace/actions";
import { getPublicArtistProfile } from "@/lib/artist-profiles";
import { getPublicCollection } from "@/features/collections/actions";
import { blockArtwork, unblockArtwork } from "@/features/physical-wall/actions/artwork-block";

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

describe("a staff-blocked work is neither discovered nor sold", () => {
  it("is refused at cart, checkout and offers and hidden from discovery, until the block is lifted", async () => {
    const owner = await makeUser();
    await makeProfile(owner.id, { published: true });
    await verifyIdentity(owner.id);
    const art = await makeArtwork(owner.id, { pricePaise: 100_000 });
    const held = await makeArtwork(owner.id, { pricePaise: 100_000 });
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const buyer = await makeUser();
    const [{ handle }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [owner.id]);
    const slug = tid("col");
    const colId = tid("col");
    await q(`insert into collections (id, owner_id, type, title, visibility, slug) values ($1, $2, 'ARTIST', 'Series', 'public', $3)`, [colId, owner.id, slug]);
    await q(`insert into collection_artworks (collection_id, artwork_id, position) values ($1, $2, 0)`, [colId, art]);

    // The public collection carries no owner id.
    const publicCollection = await getPublicCollection(slug);
    expect(publicCollection).not.toBeNull();
    expect(publicCollection).not.toHaveProperty("ownerId");

    const visible = async (id: string) => (await discoverArtworks({ limit: 100 })).items.some((i) => i.id === id);
    expect(await visible(art)).toBe(true);

    // One work is already in the buyer's cart when the block lands.
    actAs(buyer);
    expect((await addToCart({ artworkId: held })).ok).toBe(true);

    actAs(admin);
    for (const id of [art, held]) { const b = await blockArtwork({ artworkId: id, reason: "reported as a copy", justification: "staff review of the report" }); expect(b.ok, JSON.stringify(b)).toBe(true); }

    expect(await visible(art)).toBe(false);
    expect(await getArtworkDetail(art)).toBeNull();
    expect((await getPublicArtistProfile(handle))?.artworks.map((a) => a.id)).not.toContain(art);
    expect((await getPublicCollection(slug))?.artworks.map((a) => a.artworkId)).not.toContain(art);

    actAs(buyer);
    expect((await addToCart({ artworkId: art })).ok).toBe(false);
    expect((await makeOffer({ artworkId: art, amountPaise: 60_000, validityDays: 7 })).ok).toBe(false);
    const placed = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(placed.ok).toBe(false);
    expect(await q(`select 1 from orders where buyer_id = $1`, [buyer.id])).toHaveLength(0);

    actAs(admin);
    expect((await unblockArtwork(art, "report withdrawn")).ok).toBe(true);
    expect(await visible(art)).toBe(true);
    expect(await getArtworkDetail(art)).not.toBeNull();
    expect((await getPublicArtistProfile(handle))?.artworks.map((a) => a.id)).toContain(art);
    expect((await getPublicCollection(slug))?.artworks.map((a) => a.artworkId)).toContain(art);
    actAs(buyer);
    expect((await addToCart({ artworkId: art })).ok).toBe(true);
  });
});
