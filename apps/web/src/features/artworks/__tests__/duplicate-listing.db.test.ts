import { randomBytes } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { createArtwork, setArtworkPublic, updateArtwork } from "@/app/actions/artworks";

/**
 * Cloudinary's Admin API is the only source of a pHash the server trusts. The
 * suite has no real Cloudinary, so fetchImagePhash answers from this map,
 * keyed by public id; everything else in lib/cloudinary is the real code.
 */
const hashes = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/cloudinary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cloudinary")>();
  return { ...actual, fetchImagePhash: vi.fn(async (publicId: string) => hashes.get(publicId) ?? null) };
});


afterAll(purgeTestData);
afterEach(() => {
  delete process.env.PHASH_DUPLICATE_MAX_DISTANCE;
});

const randomHash = () => randomBytes(8).toString("hex");
/** Flip the lowest `bits` bits of a hash. */
const nearCopy = (hash: string, bits: number) =>
  (BigInt(`0x${hash}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, "0");

/** An uploaded image: a delivery URL in the artwork folder, with its hash on Cloudinary's side. */
function upload(hash: string | null) {
  const name = tid("img");
  if (hash) hashes.set(`artwall/artwork/${name}`, hash);
  return `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/v1/artwall/artwork/${name}.jpg`;
}

/** Another artist's public work whose image has `hash`. */
async function publishedOriginal(hash: string) {
  const other = await makeUser();
  const art = await makeArtwork(other.id, { isPublic: true });
  await q(`update artworks set image_phash = $2 where id = $1`, [art, hash]);
  return art;
}

const listing = (imageUrl: string, isPublic = true) => ({
  title: `betest ${tid("t")}`,
  imageUrl,
  isPublic,
  declarationAccepted: true,
});

async function openReports(artworkId: string) {
  return q<{ reason: string; reporter_user_id: string | null; note: string }>(
    `select reason, reporter_user_id, note from content_reports where subject_type = 'artwork' and subject_id = $1 and status = 'open'`,
    [artworkId]
  );
}

describe("duplicate image check at listing (Bible §112 L1)", () => {
  it("refuses to publish a near-copy of another artist's work, keeps it private and queues it once", async () => {
    const original = randomHash();
    const source = await publishedOriginal(original);
    const artist = await makeUser();
    actAs(artist);

    const imageUrl = upload(nearCopy(original, 2));
    const refused = await createArtwork(listing(imageUrl));
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/sent for review/) });

    const rows = await q<{ id: string; isPublic: boolean; lifecycle_status: string; image_phash: string }>(
      `select id, "isPublic", lifecycle_status, image_phash from artworks where "userId" = $1`,
      [artist.id]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isPublic: false, lifecycle_status: "draft", image_phash: nearCopy(original, 2) });
    const reports = await openReports(rows[0].id);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ reason: "stolen_copied", reporter_user_id: null });
    expect(reports[0].note).toContain(source);

    // Submitting the same upload again makes neither a second draft nor a second report.
    expect((await createArtwork(listing(imageUrl))).ok).toBe(false);
    expect(await q(`select 1 from artworks where "userId" = $1`, [artist.id])).toHaveLength(1);
    expect(await openReports(rows[0].id)).toHaveLength(1);

    // Nor can the draft be switched public afterwards.
    await expect(setArtworkPublic(rows[0].id, true, true)).rejects.toThrow(/sent for review/);
  });

  it("lets a clearly different image, an unhashed image and an artist's own copies through", async () => {
    const original = randomHash();
    await publishedOriginal(original);
    const artist = await makeUser();
    actAs(artist);

    expect(await createArtwork(listing(upload(nearCopy(original, 40))))).toEqual({ ok: true });
    expect(await createArtwork(listing(upload(null)))).toEqual({ ok: true });

    const own = randomHash();
    expect(await createArtwork(listing(upload(own)))).toEqual({ ok: true });
    expect(await createArtwork(listing(upload(nearCopy(own, 1))))).toEqual({ ok: true });
  });

  it("checks a new image on an already public work, and on publishing a draft", async () => {
    const original = randomHash();
    await publishedOriginal(original);
    const artist = await makeUser();
    actAs(artist);

    expect(await createArtwork(listing(upload(randomHash())))).toEqual({ ok: true });
    const [mine] = await q<{ id: string; title: string }>(`select id, title from artworks where "userId" = $1`, [artist.id]);
    const swapped = await updateArtwork(mine.id, { ...listing(upload(nearCopy(original, 3))), title: mine.title });
    expect(swapped).toMatchObject({ ok: false, message: expect.stringMatching(/sent for review/) });
    expect(await openReports(mine.id)).toHaveLength(1);
    const [after] = await q<{ isPublic: boolean }>(`select "isPublic" from artworks where id = $1`, [mine.id]);
    expect(after.isPublic).toBe(true); // the refused edit changed nothing

    // A private draft made before hashing existed: hashed and checked when published.
    const legacy = await makeArtwork(artist.id, { isPublic: false });
    const legacyUrl = upload(nearCopy(original, 1));
    await q(`update artworks set "imageUrl" = $2, lifecycle_status = 'draft' where id = $1`, [legacy, legacyUrl]);
    await expect(setArtworkPublic(legacy, true, true)).rejects.toThrow(/sent for review/);
    const [stored] = await q<{ image_phash: string | null }>(`select image_phash from artworks where id = $1`, [legacy]);
    expect(stored.image_phash).toBe(nearCopy(original, 1));
  });

  it("uses PHASH_DUPLICATE_MAX_DISTANCE", async () => {
    process.env.PHASH_DUPLICATE_MAX_DISTANCE = "1";
    const original = randomHash();
    await publishedOriginal(original);
    const artist = await makeUser();
    actAs(artist);
    expect(await createArtwork(listing(upload(nearCopy(original, 2))))).toEqual({ ok: true });
    expect((await createArtwork(listing(upload(nearCopy(original, 1))))).ok).toBe(false);
  });

  it("the column only holds a well-formed hash", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    await expect(q(`update artworks set image_phash = 'not-a-hash' where id = $1`, [art])).rejects.toThrow(/image_phash_format/);
  });
});
