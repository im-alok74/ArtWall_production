import { afterAll, describe, expect, it } from "vitest";

import sitemap from "@/app/sitemap";
import { getArtistCities, getPublishedArtistsInCity } from "@/lib/artist-profiles";
import { makeProfile, makeUser, purgeTestData, q, RUN } from "@/test/fixtures";

afterAll(purgeTestData);

async function artistIn(location: string | null, published = true) {
  const user = await makeUser();
  await makeProfile(user.id, { published });
  await q(`update artist_profiles set location = $2, "publishedAt" = now() where "userId" = $1`, [user.id, location]);
  return user.id;
}

// A city no other suite writes, so exact counts hold on a shared database.
const town = `Betest Town ${RUN}`;
const townSlug = `betest-town-${RUN}`;

describe("artists by city (/artists/[city])", () => {
  it("lists published artists whose location names the city, whatever the spelling", async () => {
    const a = await artistIn(`${town}, Rajasthan`);
    const b = await artistIn(town.toUpperCase());
    const hidden = await artistIn(town, false);
    const elsewhere = await artistIn(`Elsewhere ${RUN}`);

    const city = await getPublishedArtistsInCity(townSlug);
    expect(city?.slug).toBe(townSlug);
    expect(city?.name).toBe(`Betest Town ${RUN.charAt(0).toUpperCase()}${RUN.slice(1)}`);
    const ids = city!.artists.map((p) => p.userId).sort();
    expect(ids).toEqual([a, b].sort());
    expect(ids).not.toContain(hidden);
    expect(ids).not.toContain(elsewhere);

    // The public shape leaves the wallet address out, like the profile page.
    expect(city!.artists[0]).not.toHaveProperty("walletAddress");
    // Same page from a differently written segment.
    expect((await getPublishedArtistsInCity(encodeURIComponent(`${town}`)))?.slug).toBe(townSlug);
  });

  it("folds an old city name into the current one", async () => {
    const old = await artistIn("Bangalore, Karnataka");
    const current = await artistIn("Bengaluru");
    const city = await getPublishedArtistsInCity("bangalore");
    expect(city?.slug).toBe("bengaluru");
    const ids = city!.artists.map((p) => p.userId);
    expect(ids).toEqual(expect.arrayContaining([old, current]));
  });

  it("is null (404) for a city with no published artist and for segments with no city", async () => {
    await artistIn(`Ghost ${RUN}`, false);
    expect(await getPublishedArtistsInCity(`ghost-${RUN}`)).toBeNull();
    expect(await getPublishedArtistsInCity(`nowhere-${RUN}`)).toBeNull();
    expect(await getPublishedArtistsInCity("---")).toBeNull();
  });

  it("puts each city with a published artist in the sitemap once", async () => {
    await artistIn(`Mapped ${RUN}, India`);
    await artistIn(`mapped ${RUN}`);
    await artistIn(`Unmapped ${RUN}`, false);
    const cities = (await getArtistCities(50_000)).map((c) => c.slug);
    expect(cities.filter((c) => c === `mapped-${RUN}`)).toHaveLength(1);
    expect(cities).not.toContain(`unmapped-${RUN}`);
    expect(new Set(cities).size).toBe(cities.length);

    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.endsWith(`/artists/mapped-${RUN}`))).toBe(true);
    expect(urls.some((u) => u.endsWith(`/artists/unmapped-${RUN}`))).toBe(false);
  });
});
