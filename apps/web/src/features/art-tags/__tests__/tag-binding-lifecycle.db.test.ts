import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { bindTagToArtwork, createTag, unbindTag } from "@/features/art-tags/actions";
import type { Result } from "@/features/physical-wall/action-state";

/**
 * Bible rules 15 and 43: binding and unbinding a tag are both events in the artwork's
 * append-only provenance, and an unbound tag row no longer reads as bound. Rule 30: once a
 * work is sold, its tag is the owner's business, not the artist's.
 */

afterAll(purgeTestData);
beforeEach(() => actAs(null));

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const qrTag = (artworkId?: string) => createTag({ tagType: "qr", tagUid: tid("qr"), artworkId });

const events = (artworkId: string) =>
  q<{ event_type: string; actor_id: string; tag_id: string }>(
    `select event_type, actor_id, metadata->>'tagId' as tag_id from provenance_events
      where artwork_id = $1 order by occurred_at, created_at, id`,
    [artworkId],
  );

const tagRow = (tagId: string) =>
  q<{ artwork_id: string | null; bound_at: Date | null; binding_status: string; binding_level: number }>(
    `select artwork_id, bound_at, binding_status, binding_level from art_tags where id = $1`,
    [tagId],
  ).then((r) => r[0]);

/** A paid platform sale of `artworkId` to `buyer`, delivered: raw rows, as reviews.db.test does. */
async function sell(artworkId: string, sellerId: string, buyer: TestUser) {
  const orderId = tid("ord");
  const sellerOrderId = tid("sord");
  const policy = (await q<{ id: string }>(`select id from commission_policy_versions limit 1`))[0];
  await q(
    `insert into orders (id, order_number, buyer_id, buyer_email, buyer_phone, status, subtotal_paise,
                         shipping_paise, total_paise, shipping_address, expires_at, paid_at)
     values ($1, $1, $2, $3, '9999999999', 'paid', 100000, 0, 100000, '{}', now() + interval '1 day', now())`,
    [orderId, buyer.id, buyer.email],
  );
  await q(
    `insert into seller_orders (id, order_id, seller_id, status, subtotal_paise, shipping_paise, total_paise,
                                platform_fee_paise, seller_net_paise, commission_policy_version_id)
     values ($1, $2, $3, 'delivered', 100000, 0, 100000, 10000, 90000, $4)`,
    [sellerOrderId, orderId, sellerId, policy.id],
  );
  await q(
    `insert into order_items (id, order_id, seller_order_id, artwork_id, seller_id, title_snapshot,
                              unit_price_paise, platform_fee_paise, seller_net_paise)
     values ($1, $2, $3, $4, $5, 'Work', 100000, 10000, 90000)`,
    [tid("oit"), orderId, sellerOrderId, artworkId, sellerId],
  );
  await q(`update artworks set status = 'sold' where id = $1`, [artworkId]);
}

describe("tag binding lifecycle", () => {
  it("unbind sets the tag back to provisioned and writes an 'unbound' provenance event", async () => {
    const artist = await makeUser();
    const art = await makeArtwork(artist.id);
    actAs(artist);
    const tag = data(await qrTag(art));
    expect(await tagRow(tag)).toMatchObject({ artwork_id: art, binding_status: "bound", binding_level: 1 });

    data(await unbindTag(tag));

    expect(await tagRow(tag)).toEqual({ artwork_id: null, bound_at: null, binding_status: "provisioned", binding_level: 0 });
    expect(await events(art)).toEqual([
      { event_type: "bound", actor_id: artist.id, tag_id: tag },
      { event_type: "unbound", actor_id: artist.id, tag_id: tag },
    ]);
  });

  it("createTag onto a work records the binding in provenance; a loose tag records nothing", async () => {
    const artist = await makeUser();
    const art = await makeArtwork(artist.id);
    actAs(artist);
    const loose = data(await qrTag());
    expect(await events(art)).toEqual([]);
    expect((await tagRow(loose)).binding_status).toBe("provisioned");

    const tag = data(await qrTag(art));
    expect(await events(art)).toEqual([{ event_type: "bound", actor_id: artist.id, tag_id: tag }]);
  });

  it("moving a tag to another work records the unbind on the work it left", async () => {
    const artist = await makeUser();
    const [first, second] = [await makeArtwork(artist.id), await makeArtwork(artist.id)];
    actAs(artist);
    const tag = data(await qrTag(first));

    data(await bindTagToArtwork(tag, second));

    expect((await events(first)).map((e) => e.event_type)).toEqual(["bound", "unbound"]);
    expect((await events(second)).map((e) => e.event_type)).toEqual(["bound"]);
  });

  it("once a work is sold the artist can no longer change its tag; the buyer and an admin can", async () => {
    const artist = await makeUser();
    const buyer = await makeUser();
    const admin = await makeUser("admin");
    const art = await makeArtwork(artist.id);
    actAs(artist);
    const tag = data(await qrTag(art));
    const spare = data(await qrTag());
    await sell(art, artist.id, buyer);

    const sold = /sold\. Only its owner or an admin/;
    expect(await unbindTag(tag)).toMatchObject({ ok: false, error: expect.stringMatching(sold) });
    expect(await bindTagToArtwork(tag, art)).toMatchObject({ ok: false, error: expect.stringMatching(sold) });
    expect(await bindTagToArtwork(spare, art)).toMatchObject({ ok: false, error: expect.stringMatching(sold) });
    expect(await qrTag(art)).toMatchObject({ ok: false, error: expect.stringMatching(sold) });
    // Nor by moving the sold work's tag onto another of the artist's works.
    const other = await makeArtwork(artist.id);
    expect(await bindTagToArtwork(tag, other)).toMatchObject({ ok: false, error: expect.stringMatching(sold) });
    expect((await tagRow(tag)).artwork_id).toBe(art);

    // A stranger is told nothing about the work.
    actAs(await makeUser());
    expect(await unbindTag(tag)).toMatchObject({ ok: false, error: "Tag not found" });

    // The owner of record can take the old tag off and put their own on.
    actAs(buyer);
    data(await unbindTag(tag));
    const own = data(await qrTag(art));
    expect((await tagRow(own)).artwork_id).toBe(art);

    // An admin can change it too.
    actAs(admin);
    data(await unbindTag(own));
    expect((await tagRow(own)).binding_status).toBe("provisioned");

    expect((await events(art)).map((e) => [e.event_type, e.actor_id])).toEqual([
      ["bound", artist.id],
      ["unbound", buyer.id],
      ["bound", buyer.id],
      ["unbound", admin.id],
    ]);
  });

  it("an unsold work stays the artist's to tag, and other people's works stay hidden", async () => {
    const artist = await makeUser();
    const art = await makeArtwork(artist.id);
    actAs(await makeUser());
    expect(await qrTag(art)).toMatchObject({ ok: false, error: "Artwork not found" });
    actAs(artist);
    data(await qrTag(art));
  });
});
