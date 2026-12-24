import { afterAll, expect, test } from "vitest";

import sitemap, { generateSitemaps } from "@/app/sitemap";
import { ARTWORK_CATEGORIES } from "@/features/marketplace/categories";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

/**
 * FE-2.14: the generated sitemap is non-empty and lists seeded published
 * artwork URLs, and only those (a private work or an unpublished artist
 * 404s at /artwork/[id] and must not be listed here either).
 *
 * The artwork chunk lives at sitemap({ id }) for id > 0 (PERF-2.08
 * chunking) — sitemap() with no id returns only static routes + artists,
 * so this test must go through generateSitemaps()/chunk 1 to reach
 * artworks at all.
 */
test("sitemap lists seeded published artworks and skips unpublished ones", async () => {
  const pub = await makeUser();
  await makeProfile(pub.id, { published: true });
  const hidden = await makeUser();
  await makeProfile(hidden.id, { published: false });

  const shown = await makeArtwork(pub.id);
  const privateWork = await makeArtwork(pub.id, { isPublic: false });
  const unpublishedArtist = await makeArtwork(hidden.id);

  const staticEntries = await sitemap();
  expect(staticEntries.length).toBeGreaterThan(0);

  const chunks = await generateSitemaps();
  expect(chunks.length).toBeGreaterThan(1); // id 0 (static+artists) + at least one artwork chunk

  const artworkUrls = (
    await Promise.all(
      chunks.slice(1).map((c) => sitemap({ id: Promise.resolve(String(c.id)) }))
    )
  )
    .flat()
    .map((e) => e.url);

  expect(artworkUrls.length).toBeGreaterThan(0);
  expect(artworkUrls.some((u) => u.endsWith(`/artwork/${shown}`))).toBe(true);
  expect(artworkUrls.some((u) => u.endsWith(`/artwork/${privateWork}`))).toBe(false);
  expect(artworkUrls.some((u) => u.endsWith(`/artwork/${unpublishedArtist}`))).toBe(false);
});

test("sitemap lists published exhibitions and public collections only", async () => {
  const owner = await makeUser();
  const show = async (status: string) => {
    const id = tid("exh");
    await q(`insert into exhibitions (id, user_id, title, status) values ($1, $2, 'Show', $3)`, [id, owner.id, status]);
    return id;
  };
  const set = async (visibility: string) => {
    const id = tid("col");
    await q(`insert into collections (id, owner_id, title, visibility, slug) values ($1, $2, 'Set', $3, $1)`, [id, owner.id, visibility]);
    return id;
  };
  const [published, draft, paused] = [await show("published"), await show("draft"), await show("paused")];
  const [open, closed] = [await set("public"), await set("private")];

  const urls = (await sitemap()).map((e) => e.url);
  const has = (path: string) => urls.some((u) => u.endsWith(path));
  expect(has(`/exhibitions/${published}`)).toBe(true);
  expect(has(`/exhibitions/${draft}`)).toBe(false);
  expect(has(`/exhibitions/${paused}`)).toBe(false);
  expect(has(`/collections/${open}`)).toBe(true);
  expect(has(`/collections/${closed}`)).toBe(false);
  expect(urls.some((u) => u.includes(owner.id))).toBe(false);
});

test("sitemap lists one /art/[artform] landing page per marketplace category", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  for (const c of ARTWORK_CATEGORIES) expect(urls.some((u) => u.endsWith(`/art/${c}`))).toBe(true);
  expect(urls.filter((u) => u.includes("/art/"))).toHaveLength(ARTWORK_CATEGORIES.length);
});
