import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  isRazorpayConfigured: () => true,
  createMarketplaceOrder: vi.fn(async () => ({ id: `order_${crypto.randomUUID().slice(0, 12)}` })),
}));

import { archiveArtwork, createArtwork, deleteArtwork, updateArtwork } from "@/app/actions/artworks";
import { acceptOffer, declineOffer, makeOffer } from "@/features/offers/actions";
import { addToCart, removeUnavailableFromCart } from "@/features/orders/actions/cart";
import { placeCheckout, resumeCheckout } from "@/features/orders/actions/checkout";
import { loadCart } from "@/features/orders/cart";
import { createPendingOrder } from "@/features/orders/checkout";
import { pool } from "@/lib/db/index";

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

async function seller() {
  const user = await makeUser();
  await makeProfile(user.id, { published: true });
  await verifyIdentity(user.id);
  return { user, art: await makeArtwork(user.id, { pricePaise: 100_000 }) };
}

describe("buy now and an unfinished checkout", () => {
  it("checks out only that work, can be resumed, and keeps its own hold", async () => {
    const a = await seller();
    const b = await seller();
    const buyer = await makeUser();
    actAs(buyer);
    await addToCart({ artworkId: a.art });
    await addToCart({ artworkId: b.art });

    const placed = await placeCheckout({ address, idempotencyKey: tid("key"), onlyArtworkId: b.art });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    if (!placed.ok) return;
    const items = await q<{ artwork_id: string }>(`select artwork_id from order_items where order_id = $1`, [placed.data.orderId]);
    expect(items.map((i) => i.artwork_id)).toEqual([b.art]);

    const held = (await loadCart(buyer.id)).lines.find((l) => l.artworkId === b.art);
    expect(held?.heldByOrder).toBe(placed.data.orderNumber);
    const again = await addToCart({ artworkId: b.art });
    expect(again.ok === false && again.error).toMatch(/your own unfinished checkout/i);
    const removed = await removeUnavailableFromCart({});
    expect(removed.ok && removed.data.removed).toBe(0);

    const resumed = await resumeCheckout({ orderId: placed.data.orderId });
    expect(resumed.ok && resumed.data.providerOrderId).toBe(placed.data.providerOrderId);
    actAs(await makeUser());
    expect((await resumeCheckout({ orderId: placed.data.orderId })).ok).toBe(false);
  });
});

describe("offers", () => {
  it("are refused on an exhibited work, and a thread is answered once", async () => {
    const a = await seller();
    const buyer = await makeUser();
    await q(`update artworks set exhibition_status = 'on_display' where id = $1`, [a.art]);
    actAs(buyer);
    expect((await makeOffer({ artworkId: a.art, amountPaise: 60_000, validityDays: 7 })).ok).toBe(false);

    await q(`update artworks set exhibition_status = 'not_exhibited' where id = $1`, [a.art]);
    const opened = await makeOffer({ artworkId: a.art, amountPaise: 60_000, validityDays: 7 });
    if (!opened.ok) throw new Error(opened.error);
    actAs(a.user);
    const answers = await Promise.all([acceptOffer(opened.data.threadId), declineOffer(opened.data.threadId)]);
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("editing and deleting a work", () => {
  const input = { title: "Renamed", status: "available", isPublic: true, price: "2500" };

  it("lets only the owner edit, and keeps the existing image", async () => {
    const a = await seller();
    await q(`update artworks set "imageUrl" = 'https://example.com/old.jpg' where id = $1`, [a.art]);
    actAs(await makeUser());
    expect((await updateArtwork(a.art, input)).ok).toBe(false);
    actAs(a.user);
    const saved = await updateArtwork(a.art, input);
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    const [row] = await q<{ title: string; price_paise: number; imageUrl: string }>(`select title, price_paise, "imageUrl" from artworks where id = $1`, [a.art]);
    expect(row).toMatchObject({ title: "Renamed", price_paise: 250_000, imageUrl: "https://example.com/old.jpg" });
  });

  it("refuses a price outside ₹500 to ₹50,00,000 (Bible §A4)", async () => {
    const a = await seller();
    // A public work needs an image to pass the publish gate.
    await q(`update artworks set "imageUrl" = 'https://example.com/old.jpg' where id = $1`, [a.art]);
    actAs(a.user);
    for (const price of ["499", "5000001"]) {
      const result = await updateArtwork(a.art, { ...input, price });
      expect(result.ok, price).toBe(false);
    }
    expect((await updateArtwork(a.art, { ...input, price: "500" })).ok).toBe(true);
    expect((await updateArtwork(a.art, { ...input, price: "5000000" })).ok).toBe(true);
  });

  it("locks availability while an order holds it and refuses to delete it", async () => {
    const a = await seller();
    actAs(await makeUser());
    await addToCart({ artworkId: a.art });
    const placed = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    actAs(a.user);
    expect((await updateArtwork(a.art, input)).ok).toBe(false);
    expect((await deleteArtwork(a.art)).ok).toBe(false);
    expect(await q(`select 1 from artworks where id = $1`, [a.art])).toHaveLength(1);
  });

  it("deletes a work with no records", async () => {
    const a = await seller();
    actAs(a.user);
    const gone = await deleteArtwork(a.art);
    expect(gone.ok, JSON.stringify(gone)).toBe(true);
    expect(await q(`select 1 from artworks where id = $1`, [a.art])).toHaveLength(0);
  });
});

describe("commerce status follows a hand-set availability (Bible §18)", () => {
  const commerce = async (id: string) =>
    (await q<{ status: string; commerce_status: string }>(`select status, commerce_status from artworks where id = $1`, [id]))[0];
  const edit = (status: string) => ({ title: "Kept", status, isPublic: false });

  it("a work entered as already sold is sold in the commerce domain too", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("c")}`;
    const r = await createArtwork({ title, status: "sold", isPublic: false });
    expect(r, JSON.stringify(r)).toEqual({ ok: true });
    const [row] = await q<{ status: string; commerce_status: string }>(`select status, commerce_status from artworks where title = $1`, [title]);
    expect(row).toEqual({ status: "sold", commerce_status: "sold" });
  });

  it("moves with sold offline, back to available, and a reservation", async () => {
    const a = await seller();
    actAs(a.user);
    expect(await commerce(a.art)).toEqual({ status: "available", commerce_status: "unlisted" });

    expect((await updateArtwork(a.art, edit("sold"))).ok).toBe(true);
    expect(await commerce(a.art)).toEqual({ status: "sold", commerce_status: "sold" });

    // Undoing the offline sale unwinds commerce the same way a refund does.
    expect((await updateArtwork(a.art, edit("available"))).ok).toBe(true);
    expect(await commerce(a.art)).toEqual({ status: "available", commerce_status: "listed" });

    // A hold is not a sale: commerce stays put.
    expect((await updateArtwork(a.art, edit("reserved"))).ok).toBe(true);
    expect(await commerce(a.art)).toEqual({ status: "reserved", commerce_status: "listed" });

    // Editing other fields leaves commerce alone.
    expect((await updateArtwork(a.art, { ...edit("reserved"), title: "Renamed again" })).ok).toBe(true);
    expect(await commerce(a.art)).toEqual({ status: "reserved", commerce_status: "listed" });
  });

  it("refuses to mark a withdrawn work sold, and puts it back to unlisted when made available", async () => {
    const a = await seller();
    await q(`update artworks set status = 'reserved', commerce_status = 'withdrawn' where id = $1`, [a.art]);
    actAs(a.user);
    const refused = await updateArtwork(a.art, edit("sold"));
    expect(refused.ok).toBe(false);
    expect(await commerce(a.art)).toEqual({ status: "reserved", commerce_status: "withdrawn" });

    expect((await updateArtwork(a.art, edit("available"))).ok).toBe(true);
    expect(await commerce(a.art)).toEqual({ status: "available", commerce_status: "unlisted" });
  });

  it("cannot put a work sold through the platform back on sale", async () => {
    const a = await seller();
    actAs(await makeUser());
    await addToCart({ artworkId: a.art });
    const placed = await placeCheckout({ address, idempotencyKey: tid("key") });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    // What settlement leaves behind: the order line stays active and both domains say sold.
    await q(`update artworks set status = 'sold', commerce_status = 'sold' where id = $1`, [a.art]);
    actAs(a.user);
    expect((await updateArtwork(a.art, edit("available"))).ok).toBe(false);
    expect((await updateArtwork(a.art, edit("reserved"))).ok).toBe(false);
    expect(await commerce(a.art)).toEqual({ status: "sold", commerce_status: "sold" });
  });
});

describe("an availability edit racing a checkout", () => {
  const commerce = async (id: string) =>
    (await q<{ status: string; commerce_status: string }>(`select status, commerce_status from artworks where id = $1`, [id]))[0];

  /** Wait until some other session is queued behind a lock that `pid` holds. */
  async function blockedBy(pid: number) {
    for (let i = 0; i < 200; i++) {
      const waiting = await q(`select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))`, [pid]);
      if (waiting.length > 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("The edit never waited on the checkout's lock.");
  }

  it("waits for the checkout's row lock, then sees its hold and leaves the reservation alone", async () => {
    const a = await seller();
    const buyer = await makeUser();
    actAs(buyer);
    await addToCart({ artworkId: a.art });

    // A checkout still in flight: the work is locked and reserved, and its
    // order line is written but not committed, so a read outside the lock
    // would see neither.
    const checkout = await pool.connect();
    let pending: ReturnType<typeof updateArtwork> | undefined;
    try {
      await checkout.query("begin");
      await createPendingOrder(checkout, { id: buyer.id, email: buyer.email }, address as never, tid("key"));
      const [{ pid }] = (await checkout.query<{ pid: number }>(`select pg_backend_pid() as pid`)).rows;
      actAs(a.user);
      pending = updateArtwork(a.art, { title: "Kept", status: "sold", isPublic: false });
      await blockedBy(pid);
      await checkout.query("commit");
    } catch (error) {
      await checkout.query("rollback");
      throw error;
    } finally {
      checkout.release();
    }

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/order is holding this work/);
    expect(await commerce(a.art)).toEqual({ status: "reserved", commerce_status: "unlisted" });
    const [order] = await q<{ n: number }>(`select count(*)::int as n from order_items where artwork_id = $1 and active`, [a.art]);
    expect(order.n).toBe(1);
  });

  it("an archive waits for the checkout's row lock too, then refuses and leaves the work listed", async () => {
    const a = await seller();
    const buyer = await makeUser();
    actAs(buyer);
    await addToCart({ artworkId: a.art });

    const checkout = await pool.connect();
    let pending: ReturnType<typeof archiveArtwork> | undefined;
    try {
      await checkout.query("begin");
      await createPendingOrder(checkout, { id: buyer.id, email: buyer.email }, address as never, tid("key"));
      const [{ pid }] = (await checkout.query<{ pid: number }>(`select pg_backend_pid() as pid`)).rows;
      actAs(a.user);
      pending = archiveArtwork(a.art);
      await blockedBy(pid);
      await checkout.query("commit");
    } catch (error) {
      await checkout.query("rollback");
      throw error;
    } finally {
      checkout.release();
    }

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/order is holding this work/);
    const [row] = await q<{ lifecycle_status: string }>(`select lifecycle_status from artworks where id = $1`, [a.art]);
    expect(row.lifecycle_status).not.toBe("archived");
  });
});
