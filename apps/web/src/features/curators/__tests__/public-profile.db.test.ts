import { afterAll, describe, expect, it } from "vitest";

import sitemap from "@/app/sitemap";
import { getPublicCuratorProfile } from "@/features/curators/public-profile";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

async function makeCurator(status: "active" | "pending" | "rejected" | "suspended" = "active") {
  const user = await makeUser();
  const id = tid("cur");
  await q(`insert into curators (id, user_id, display_name, bio, status) values ($1, $2, 'Meera Curates', 'Contemporary works on paper.', $3)`, [
    id,
    user.id,
    status,
  ]);
  return { id, user };
}

async function makeCollection(ownerId: string, opts: { type?: string; visibility?: string } = {}) {
  const id = tid("col");
  await q(`insert into collections (id, owner_id, type, title, visibility, slug) values ($1, $2, $3, 'Paper Works', $4, $1)`, [
    id,
    ownerId,
    opts.type ?? "CURATOR",
    opts.visibility ?? "public",
  ]);
  return id;
}

const addWork = (collectionId: string, artworkId: string, position = 0) =>
  q(`insert into collection_artworks (collection_id, artwork_id, position) values ($1, $2, $3)`, [collectionId, artworkId, position]);

describe("public curator profile (/curator/[slug])", () => {
  it("shows an active curator's public curated collections and active consignments, nothing private", async () => {
    const { id, user } = await makeCurator();
    const artist = await makeUser();
    await makeProfile(artist.id, { published: true });
    const shown = await makeArtwork(artist.id, { imagePublicId: "betest/cover" });
    const hiddenWork = await makeArtwork(artist.id, { isPublic: false });

    const open = await makeCollection(user.id);
    await addWork(open, shown, 0);
    await addWork(open, hiddenWork, 1);
    await makeCollection(user.id, { visibility: "private" });
    await makeCollection(user.id, { type: "BUYER" });

    await q(
      `insert into consignments (id, artwork_id, gallery_user_id, artist_user_id, kind, commission_bps, commission_policy_id, status, confirmed_at)
       values ($1, $2, $3, $4, 'consignment', 1000, 'cpol_consignment_v1', 'active', now()),
              ($5, $6, $3, $4, 'consignment', 1000, 'cpol_consignment_v1', 'proposed', null)`,
      [tid("csg"), shown, user.id, artist.id, tid("csg"), hiddenWork]
    );

    const profile = await getPublicCuratorProfile(id);
    expect(profile).not.toBeNull();
    expect(profile!.displayName).toBe("Meera Curates");
    expect(profile!.bio).toBe("Contemporary works on paper.");
    expect(profile!.consignmentCount).toBe(1);
    expect(profile!.collections).toHaveLength(1);
    expect(profile!.collections[0]).toMatchObject({ slug: open, artworkCount: 1 });
    expect(profile!.collections[0].coverImageUrl).toContain("betest/cover");

    // Rule 40: no contact details or account ids anywhere in the payload.
    const json = JSON.stringify(profile);
    expect(json).not.toContain(user.email);
    expect(json).not.toContain(user.id);
    expect(json).not.toContain(artist.id);
  });

  it("404s for curators that are not active, unknown ids and bad slugs", async () => {
    for (const status of ["pending", "rejected", "suspended"] as const) {
      const { id } = await makeCurator(status);
      expect(await getPublicCuratorProfile(id)).toBeNull();
    }
    expect(await getPublicCuratorProfile(tid("cur"))).toBeNull();
    expect(await getPublicCuratorProfile("../etc")).toBeNull();
    expect(await getPublicCuratorProfile("x".repeat(65))).toBeNull();
  });

  it("is listed in the sitemap only while active", async () => {
    const active = await makeCurator();
    const pending = await makeCurator("pending");
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.endsWith(`/curator/${active.id}`))).toBe(true);
    expect(urls.some((u) => u.endsWith(`/curator/${pending.id}`))).toBe(false);
  });
});
