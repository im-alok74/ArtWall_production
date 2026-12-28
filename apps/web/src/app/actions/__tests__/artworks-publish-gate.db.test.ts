import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { createArtwork, setArtworkPublic, updateArtwork } from "@/app/actions/artworks";
import { DECLARATION_VERSION } from "@/features/artworks/declaration";

afterAll(purgeTestData);

/**
 * BE-3.03: createArtwork and setArtworkPublic both call canPublishArtwork
 * before a row ever goes public — no caller may set isPublic = true on an
 * incomplete work (no title, no image), whether at creation or afterwards.
 */
describe("artwork publish gate (BE-3.01/3.03)", () => {
  it("createArtwork succeeds public when it has a title and an image", async () => {
    const artist = await makeUser();
    actAs(artist);
    await expect(
      createArtwork({
        title: `betest ${tid("t")}`,
        imageUrl: `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/artwall/artwork/x.jpg`,
        isPublic: true,
        declarationAccepted: true,
      })
      // createArtwork returns a FormResult (merged from Frontend Phase 2's
      // form-result.ts) rather than void — { ok: true } is success.
    ).resolves.toEqual({ ok: true });
  });

  it("createArtwork refuses to go public without an image, and logs the denial", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("t")}`;
    // A returned form error, not a throw: a thrown action error reached the
    // artist as a minified React error instead of a message.
    const result = await createArtwork({ title, isPublic: true, declarationAccepted: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/add an image to show this work publicly/i);
    expect(result.fieldErrors?.imageUrl?.[0]).toMatch(/untick/i);

    const logged = await q<{ allowed: boolean; reasons: string[] }>(
      `select allowed, reasons from policy_decisions where gate = 'canPublishArtwork' and actor_id = $1 order by decided_at desc limit 1`,
      [artist.id]
    );
    expect(logged[0]?.allowed).toBe(false);
    expect(logged[0]?.reasons).toContain("ARTWORK_NOT_PUBLISHED");

    // And the row itself, if created at all, must not be public.
    const rows = await q<{ isPublic: boolean }>(`select "isPublic" from artworks where title = $1`, [title]);
    expect(rows).toHaveLength(0);
  });

  it("updateArtwork returns the same form error when an imageless work is made public, and writes nothing", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("t")}`;
    await createArtwork({ title, isPublic: false });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);

    const result = await updateArtwork(id, { title: `${title} renamed`, isPublic: true, declarationAccepted: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/add an image to show this work publicly/i);
    expect(result.fieldErrors?.imageUrl).toHaveLength(1);

    const [row] = await q<{ title: string; isPublic: boolean; lifecycle_status: string }>(
      `select title, "isPublic", lifecycle_status from artworks where id = $1`,
      [id]
    );
    expect(row).toEqual({ title, isPublic: false, lifecycle_status: "draft" });
    expect(await q(`select 1 from artwork_declarations where artwork_id = $1`, [id])).toHaveLength(0);
    expect(await q(`select 1 from provenance_events where artwork_id = $1`, [id])).toHaveLength(0);
  });

  it("updateArtwork refuses an edit that keeps an imageless work public, without writing", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("t")}`;
    await createArtwork({ title, isPublic: false });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);
    // A row that is already public with no image (older data) must not throw on edit either.
    await q(`update artworks set "isPublic" = true, lifecycle_status = 'published' where id = $1`, [id]);

    const result = await updateArtwork(id, { title: `${title} renamed`, isPublic: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors?.imageUrl?.[0]).toMatch(/add an image/i);
    const [row] = await q<{ title: string }>(`select title from artworks where id = $1`, [id]);
    expect(row.title).toBe(title);
  });

  it("createArtwork with isPublic: false never calls the gate (a draft needs no title/image check)", async () => {
    const artist = await makeUser();
    actAs(artist);
    await expect(createArtwork({ title: `betest ${tid("t")}`, isPublic: false })).resolves.toEqual({ ok: true });
  });

  it("setArtworkPublic refuses to flip an imageless work public, and the row stays private", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("t")}`;
    await createArtwork({ title, isPublic: false });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);

    await expect(setArtworkPublic(id, true)).rejects.toThrow(/not eligible to publish/i);
    const [row] = await q<{ isPublic: boolean }>(`select "isPublic" from artworks where id = $1`, [id]);
    expect(row.isPublic).toBe(false);
  });

  it("setArtworkPublic allows publishing once the work has an image, and unpublishing is never gated", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("t")}`;
    await createArtwork({
      title,
      imageUrl: `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/artwall/artwork/y.jpg`,
      isPublic: false,
    });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);

    const published = await setArtworkPublic(id, true, true);
    expect(published.isPublic).toBe(true);
    const [afterPublish] = await q<{ lifecycle_status: string }>(
      `select lifecycle_status from artworks where id = $1`,
      [id]
    );
    expect(afterPublish.lifecycle_status).toBe("published");

    const unpublished = await setArtworkPublic(id, false);
    expect(unpublished.isPublic).toBe(false);
  });

  it("publishing needs the declaration: refused without it (no row), recorded once with it, never duplicated", async () => {
    const artist = await makeUser();
    actAs(artist);
    const imageUrl = `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/artwall/artwork/z.jpg`;
    const declarations = (id: string) =>
      q<{ user_id: string; version: string }>(`select user_id, version from artwork_declarations where artwork_id = $1`, [id]);

    // Create public without the flag: refused, nothing written.
    const title = `betest ${tid("t")}`;
    const refused = await createArtwork({ title, imageUrl, isPublic: true });
    expect(refused.ok).toBe(false);
    expect(await q(`select 1 from artworks where title = $1`, [title])).toHaveLength(0);

    // Flip public without the flag: refused, row stays private, no declaration.
    const draft = `betest ${tid("t")}`;
    await createArtwork({ title: draft, imageUrl, isPublic: false });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [draft]);
    await expect(setArtworkPublic(id, true)).rejects.toThrow(/declaration/i);
    const [still] = await q<{ isPublic: boolean }>(`select "isPublic" from artworks where id = $1`, [id]);
    expect(still.isPublic).toBe(false);
    expect(await declarations(id)).toHaveLength(0);

    // With the flag: published, one row for this user and version.
    await setArtworkPublic(id, true, true);
    expect(await declarations(id)).toEqual([{ user_id: artist.id, version: DECLARATION_VERSION }]);

    // Unpublish is ungated; republishing the same version adds no second row.
    await setArtworkPublic(id, false);
    await setArtworkPublic(id, true, true);
    expect(await declarations(id)).toHaveLength(1);

    // Create public with the flag records it in the same step.
    const created = `betest ${tid("t")}`;
    expect(await createArtwork({ title: created, imageUrl, isPublic: true, declarationAccepted: true })).toEqual({ ok: true });
    const [{ id: createdId }] = await q<{ id: string }>(`select id from artworks where title = $1`, [created]);
    expect(await declarations(createdId)).toHaveLength(1);
  });
});

describe("genesis provenance event", () => {
  const image = () => `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/artwall/artwork/x.jpg`;
  const genesis = (id: string) => q(`select 1 from provenance_events where artwork_id = $1 and event_type = 'created'`, [id]);

  it("is written once at first publish, not again after unpublish and republish, and never for a private work", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("g")}`;
    await createArtwork({ title, imageUrl: image(), isPublic: false });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);
    expect(await genesis(id)).toHaveLength(0);

    await setArtworkPublic(id, true, true);
    expect(await genesis(id)).toHaveLength(1);
    await setArtworkPublic(id, false);
    await setArtworkPublic(id, true, true);
    expect(await genesis(id)).toHaveLength(1);
  });

  it("is written when a work is created public", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("g")}`;
    await createArtwork({ title, imageUrl: image(), isPublic: true, declarationAccepted: true });
    const [{ id }] = await q<{ id: string }>(`select id from artworks where title = $1`, [title]);
    expect(await genesis(id)).toHaveLength(1);
  });
});
