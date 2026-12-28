import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

// No payment may ever be opened for a sample: if checkout reached Razorpay,
// this throws and the test fails on the wrong message.
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  createMarketplaceOrder: vi.fn(async () => {
    throw new Error("checkout must not open a payment for a sample work");
  }),
}));

import { discoverArtworks, getArtworkDetail } from "@/features/marketplace/actions";
import { purchasability } from "@/features/marketplace/purchasable";
import { SAMPLE_ARTWORK_SQL, SAMPLE_EMAIL_DOMAIN, SAMPLE_WORK_MESSAGE } from "@/features/marketplace/sample-accounts";
import { makeOffer } from "@/features/offers/actions";
import { addToCart } from "@/features/orders/actions/cart";
import { placeCheckout } from "@/features/orders/actions/checkout";
import { loadCart } from "@/features/orders/cart";
import { loadTrustDimensionLevels, loadTrustDimensions } from "@/features/policy/trust";
import { getPublicArtistProfile, getPublishedArtistProfiles } from "@/lib/artist-profiles";

/**
 * Showcase sample artists (features/marketplace/sample-accounts.ts), end to
 * end. The seed used to write them as identity verified with priced,
 * available works, so the scene below does exactly that, the worst case, and
 * checks that nothing public treats them as real: no purchase path takes
 * them, no page calls them verified, and listings mark them.
 */

afterAll(purgeTestData);
beforeEach(() => actAs(null));

const address = { name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", city: "Jaipur", state: "Rajasthan", pincode: "302001" };

/** A sample artist as the old seed wrote one: verified, approved, published, priced. */
async function sampleScene() {
  const artist = await makeUser();
  await q(
    `update "user" set email = $2, artist_verification_status = 'approved' where id = $1`,
    [artist.id, `${artist.id}${SAMPLE_EMAIL_DOMAIN}`]
  );
  await verifyIdentity(artist.id);
  await makeProfile(artist.id, { published: true });
  const title = `Sampletitle${tid("w").replace(/[^a-z0-9]/gi, "")}`;
  const art = await makeArtwork(artist.id, { pricePaise: 500_000, title });
  const [{ handle }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [artist.id]);
  return { artist, art, handle, title };
}

describe("sample works cannot be bought", () => {
  it("addToCart refuses a sample work with the sample reason", async () => {
    const { art } = await sampleScene();
    const buyer = await makeUser();
    actAs(buyer);
    const result = await addToCart({ artworkId: art });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("not for sale") });
    expect(await q(`select 1 from cart_items where user_id = $1`, [buyer.id])).toEqual([]);
  });

  it("a sample already in a cart is flagged, and checkout refuses it and logs the gate", async () => {
    const { art } = await sampleScene();
    const buyer = await makeUser();
    // As if it went into the cart before the account was recognised as a sample.
    await q(`insert into cart_items (user_id, artwork_id) values ($1, $2)`, [buyer.id, art]);

    const cart = await loadCart(buyer.id);
    expect(cart.lines[0]).toMatchObject({ issue: "sample", issueMessage: SAMPLE_WORK_MESSAGE });
    expect(cart.hasIssues).toBe(true);
    expect(cart.totals.subtotalPaise).toBe(0);

    actAs(buyer);
    const checkout = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(checkout).toMatchObject({ ok: false, error: expect.stringContaining("not for sale") });
    expect((await q<{ status: string }>(`select status from artworks where id = $1`, [art]))[0].status).toBe("available");
    expect(
      await q(`select allowed, reasons from policy_decisions where gate = 'canPrimarySell' and subject_id = $1 order by decided_at desc limit 1`, [art])
    ).toEqual([{ allowed: false, reasons: ["SAMPLE_ACCOUNT"] }]);
  });

  it("makeOffer refuses a sample work", async () => {
    const { art } = await sampleScene();
    const buyer = await makeUser();
    actAs(buyer);
    const result = await makeOffer({ artworkId: art, amountPaise: 400_000, validityDays: 7 });
    expect(result).toMatchObject({ ok: false, error: SAMPLE_WORK_MESSAGE });
    expect(await q(`select 1 from artwork_offers where artwork_id = $1`, [art])).toEqual([]);
  });

  it("the artwork page's Buy Now rule refuses it", async () => {
    const { art } = await sampleScene();
    const detail = await getArtworkDetail(art);
    expect(detail?.sellerIsSample).toBe(true);
    expect(purchasability(detail!, null, true)).toMatchObject({ buyable: false, reason: "sample" });
  });

  it("a real verified artist's work is still buyable (control)", async () => {
    const artist = await makeUser();
    await verifyIdentity(artist.id);
    await makeProfile(artist.id, { published: true });
    const art = await makeArtwork(artist.id, { pricePaise: 500_000 });
    const detail = await getArtworkDetail(art);
    expect(detail?.sellerIsSample).toBe(false);
    expect(purchasability(detail!, null, true)).toEqual({ buyable: true });
  });
});

describe("a sample artist is never shown as identity verified", () => {
  it("the trust panel reads unverified, and no gate sees a verified identity", async () => {
    const { art } = await sampleScene();
    expect(await loadTrustDimensionLevels(art)).toMatchObject({
      artistVerificationStatus: "unverified",
      transactionEligible: false,
      isSample: true,
    });
    expect((await loadTrustDimensions(art)).identityVerified).toBe(false);
  });

  it("the public profile is marked as a sample and carries no verified identity", async () => {
    const { handle } = await sampleScene();
    const profile = await getPublicArtistProfile(handle);
    expect(profile?.isSample).toBe(true);
    expect(profile?.identity).toEqual({ identityVerified: false, artistVerificationStatus: "unverified" });
    // The email that marks it is read, never returned.
    expect(JSON.stringify(profile)).not.toContain(SAMPLE_EMAIL_DOMAIN);
  });

  it("a real verified artist still shows as verified (control)", async () => {
    const artist = await makeUser();
    await verifyIdentity(artist.id);
    await q(`update "user" set artist_verification_status = 'approved' where id = $1`, [artist.id]);
    await makeProfile(artist.id, { published: true });
    const art = await makeArtwork(artist.id);
    expect(await loadTrustDimensionLevels(art)).toMatchObject({ artistVerificationStatus: "approved", isSample: false });
    expect((await loadTrustDimensions(art)).identityVerified).toBe(true);
  });
});

describe("listings mark samples", () => {
  it("discover returns the sample work flagged as a sample", async () => {
    const { art, title } = await sampleScene();
    const page = await discoverArtworks({ q: title });
    expect(page.items.find((i) => i.id === art)).toMatchObject({ isSample: true });
  });

  it("the artist directory flags the sample artist", async () => {
    const { artist } = await sampleScene();
    const list = await getPublishedArtistProfiles();
    const row = list.find((p) => p.userId === artist.id);
    // The directory shows the newest 36; when this run's artist is among them it must be flagged.
    if (row) expect(row.isSample).toBe(true);
    for (const p of list) expect(typeof p.isSample).toBe("boolean");
  });
});

describe("SAMPLE_ARTWORK_SQL", () => {
  it("matches the show_ prefix literally, not as a LIKE wildcard", async () => {
    const rows = await q<{ id: string; s: boolean }>(
      `select a.id, ${SAMPLE_ARTWORK_SQL} as s
       from (values ('show_abc', 'nobody'), ('showXabc', 'nobody'), ('art_1', 'nobody')) as a(id, "userId")`
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.s]))).toEqual({ show_abc: true, showXabc: false, art_1: false });
  });
});
