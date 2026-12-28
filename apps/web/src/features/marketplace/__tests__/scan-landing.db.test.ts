import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

import { makeArtwork, makeBooking, makeProfile, makeSlots, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";

// Client components with nothing to say about the scan panel.
vi.mock("@/components/media/cloudinary-image", () => ({ CloudinaryImage: () => null }));
vi.mock("@/features/physical-wall/components/artwork-actions", () => ({ ArtworkActions: () => null }));
// An async server component (reads the CSP nonce); renderToStaticMarkup cannot await it.
vi.mock("@/components/seo/json-ld", () => ({ JsonLd: () => null }));

import WallArtworkPage from "@/app/physical-wall/a/[id]/page";
import TagPage from "@/app/tag/[uid]/page";
import { loadScanLanding } from "@/features/marketplace/load-scan-landing";
import { askingPriceLabel } from "@/features/marketplace/price-label";
import { getPublicArtwork } from "@/features/physical-wall/data/wall";
import { signQrToken } from "@/lib/blockchain/qr-signing";

afterAll(purgeTestData);

/**
 * Bible rule 37: a scan of a public, listed work leads to /artwork/<id>, the
 * one page with price, Buy now, offers and provenance. FE-2.11: a scan of a
 * private work shows nothing more than an unbound tag does.
 */

const PRICE = 250_000;

async function listedWork(opts: { verified?: boolean; published?: boolean; isPublic?: boolean } = {}) {
  const owner = await makeUser();
  await makeProfile(owner.id, { published: opts.published ?? true });
  if (opts.verified ?? true) await verifyIdentity(owner.id);
  return makeArtwork(owner.id, { pricePaise: PRICE, isPublic: opts.isPublic ?? true });
}

/** A signed QR art tag, bound to `artworkId`, or provisioned and unbound. */
async function qrTag(artworkId: string | null) {
  const tagId = tid("tag");
  const token = signQrToken(tagId, artworkId ?? "");
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, binding_status, bound_at)
     values ($1, 'qr', $2, $3, $4, case when $3::text is null then null else now() end)`,
    [tagId, token, artworkId, artworkId ? "bound" : "provisioned"]
  );
  return { tagId, token };
}

const renderTag = async (uid: string) =>
  renderToStaticMarkup(await TagPage({ params: Promise.resolve({ uid }), searchParams: Promise.resolve({}) }));

const renderWall = async (id: string) =>
  renderToStaticMarkup(await WallArtworkPage({ params: Promise.resolve({ id }) } as never));

describe("loadScanLanding", () => {
  it("links a public listed work to its artwork page, with the page's price and the verified tag", async () => {
    const art = await listedWork();
    const { tagId } = await qrTag(art);
    const landing = await loadScanLanding(art, tagId);
    expect(landing).toEqual({
      href: `/artwork/${art}`,
      cta: "View and buy",
      priceLabel: askingPriceLabel(PRICE),
      provenance: "QR tag verified · Not yet recorded on-chain",
    });
  });

  it("is null for a private, unpublished-artist or staff-blocked work (no artwork page exists)", async () => {
    expect(await loadScanLanding(await listedWork({ isPublic: false }))).toBeNull();
    expect(await loadScanLanding(await listedWork({ published: false }))).toBeNull();
    const blocked = await listedWork();
    await q(`insert into artwork_blocks (id, artwork_id, reason) values ($1, $2, 'test block')`, [tid("blk"), blocked]);
    expect(await loadScanLanding(blocked)).toBeNull();
  });

  it("still links a public work that cannot be bought now, without saying buy", async () => {
    const unverifiedSeller = await listedWork({ verified: false });
    const landing = await loadScanLanding(unverifiedSeller);
    expect(landing?.href).toBe(`/artwork/${unverifiedSeller}`);
    expect(landing?.cta).toBe("View this work");
  });
});

describe("/tag/[uid] scan page", () => {
  it("a verified QR scan of a public listed work links to /artwork/<id> with the price", async () => {
    const art = await listedWork();
    const { token } = await qrTag(art);
    const html = await renderTag(token);
    expect(html).toContain(`href="/artwork/${art}"`);
    expect(html).toContain("View and buy");
    expect(html).toContain(askingPriceLabel(PRICE)!);
    expect(html).toContain("QR tag verified");
  });

  it("a tag bound to a private work renders exactly like an unbound tag: no link, no hint (FE-2.11)", async () => {
    const privateWork = await listedWork({ isPublic: false });
    const bound = await qrTag(privateWork);
    const unbound = await qrTag(null);

    const privateHtml = await renderTag(bound.token);
    const unboundHtml = await renderTag(unbound.token);
    expect(privateHtml).toBe(unboundHtml);
    expect(privateHtml).not.toContain("/artwork/");
    expect(privateHtml).not.toContain(privateWork);
    expect(privateHtml).not.toContain("scan-buy-panel");
  });

  it("an unknown tag calls notFound() (a real 404, not a page)", async () => {
    await expect(renderTag("no-such-tag-uid")).rejects.toThrow("notFound");
  });
});

describe("/physical-wall/a/[id] wall QR page", () => {
  /** A paid booking with `art` on its slot; `verified` records the go-live check-in. */
  async function hang(art: string, slotState: "live" | "ended", verified = true) {
    const [slot] = await makeSlots(1);
    const [{ userId }] = await q<{ userId: string }>(`select "userId" from artworks where id = $1`, [art]);
    const bk = await makeBooking(userId, [slot], { status: "paid" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art]);
    if (verified) {
      await q(
        `insert into pw_checkins (id, booking_id, slot_id, checklist, status, verified_at) values ($1, $2, $3, '[]'::jsonb, 'verified', now())`,
        [tid("chk"), bk, slot]
      );
    }
    await q(`update pw_slots set state = $2 where id = $1`, [slot, slotState]);
  }

  it("links a public listed work to /artwork/<id>, and a never-hung work is not called archived", async () => {
    const art = await listedWork();
    expect((await getPublicArtwork(art))?.wasHung).toBe(false);
    const html = await renderWall(art);
    expect(html).toContain(`href="/artwork/${art}"`);
    expect(html).toContain("View and buy");
    expect(html).toContain(askingPriceLabel(PRICE)!);
    expect(html).toContain("Not on a wall right now");
    expect(html).not.toContain("No longer on the wall");
    expect(html).not.toContain("Archived");
    expect(html).not.toContain("come down from the wall");
  });

  it("keeps the archived wording for a work that really hung and came down", async () => {
    const art = await listedWork();
    await hang(art, "ended");
    expect((await getPublicArtwork(art))?.wasHung).toBe(true);
    const html = await renderWall(art);
    expect(html).toContain("No longer on the wall");
    expect(html).toContain("Archived");
    expect(html).toContain("come down from the wall");
    expect(html).toContain(`href="/artwork/${art}"`);
  });

  it("names the slot of a hanging work", async () => {
    const art = await listedWork();
    await hang(art, "live");
    const html = await renderWall(art);
    expect(html).toContain("On the wall · slot T0");
  });

  it("an unpaid booking on a slot that is live for someone else is not this work hanging", async () => {
    const art = await listedWork();
    const [slot] = await makeSlots(1);
    const [{ userId }] = await q<{ userId: string }>(`select "userId" from artworks where id = $1`, [art]);
    const bk = await makeBooking(userId, [slot], { status: "expired" });
    await q(`update pw_booking_slots set artwork_id = $2 where booking_id = $1`, [bk, art]);
    await q(`update pw_slots set state = 'live' where id = $1`, [slot]);
    const work = await getPublicArtwork(art);
    expect(work?.slotLabel).toBe("");
    expect(work?.wasHung).toBe(false);
  });

  it("a private work's wall page is a 404, with no link", async () => {
    const art = await listedWork({ isPublic: false });
    await expect(renderWall(art)).rejects.toThrow("notFound");
  });
});
