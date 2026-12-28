import { afterAll, describe, expect, it } from "vitest";

import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { resolveTagScan } from "@/features/art-tags/actions";
import { recordScan } from "@/features/physical-wall/actions/visitor";
import { myScanStats } from "@/features/physical-wall/data/analytics";
import { signQrToken } from "@/lib/blockchain/qr-signing";

/**
 * "Who's looking" (/physical-wall/bookings) counted only wall-label scans
 * (pw_scans). A verified ArtTag scan, NFC or QR, lands in art_tag_scans and was
 * left out, so an artist whose work is tagged saw zero. Both now count, in the
 * same all-time and 7-day windows, each scan once.
 */
const artworkIds: string[] = [];

afterAll(async () => {
  // pw_scans has no FK to artworks, so the shared purge does not reach it.
  if (artworkIds.length > 0) await q(`delete from pw_scans where artwork_id = any($1::text[])`, [artworkIds]);
  await purgeTestData();
});

async function tag(artworkId: string, boundDaysAgo: number) {
  const id = tid("tag");
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, binding_status, bound_at)
     values ($1, 'nfc', $2, $3, 'bound', now() - make_interval(days => $4))`,
    [id, tid("uid"), artworkId, boundDaysAgo],
  );
  return id;
}

async function tagScan(tagId: string, daysAgo: number) {
  await q(`insert into art_tag_scans (id, tag_id, scanned_at) values ($1, $2, now() - make_interval(days => $3))`, [
    tid("tscan"),
    tagId,
    daysAgo,
  ]);
}

async function wallScan(artworkId: string, daysAgo: number) {
  await q(`insert into pw_scans (artwork_id, source, created_at) values ($1, 'qr', now() - make_interval(days => $2))`, [
    artworkId,
    daysAgo,
  ]);
}

describe("myScanStats", () => {
  it("adds ArtTag scans to wall-label scans, in both windows", async () => {
    const artist = await makeUser();
    const work = await makeArtwork(artist.id, { title: "A tagged work" });
    const other = await makeArtwork(artist.id, { title: "B untagged work" });
    artworkIds.push(work, other);

    await wallScan(work, 1);
    await wallScan(work, 10);
    const t = await tag(work, 30);
    await tagScan(t, 2);
    await tagScan(t, 20);
    await wallScan(other, 3);

    const stats = await myScanStats(artist.id);
    expect(stats.perArtwork).toEqual([
      { artworkId: work, title: "A tagged work", scans: 4, scansLast7d: 2, reactions: 0 },
      { artworkId: other, title: "B untagged work", scans: 1, scansLast7d: 1, reactions: 0 },
    ]);
    expect(stats.totalScans).toBe(5);
    expect(stats.scansLast7d).toBe(3);
  });

  it("counts a tag's scans only for the work it is bound to, and only since it was bound", async () => {
    const artist = await makeUser();
    const work = await makeArtwork(artist.id);
    artworkIds.push(work);
    const t = await tag(work, 5);
    await tagScan(t, 1);
    // Scanned while the tag was still on another work, before this binding.
    await tagScan(t, 9);

    // Someone else's tagged work never shows here.
    const stranger = await makeUser();
    const theirs = await makeArtwork(stranger.id);
    artworkIds.push(theirs);
    await tagScan(await tag(theirs, 5), 1);

    const stats = await myScanStats(artist.id);
    expect(stats.perArtwork).toEqual([expect.objectContaining({ artworkId: work, scans: 1, scansLast7d: 1 })]);
  });

  it("counts one wall scan and one ArtTag scan through the real pages exactly once each", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { published: true });
    const work = await makeArtwork(artist.id, { isPublic: true });
    artworkIds.push(work);

    const tagId = tid("tag");
    const token = signQrToken(tagId, work);
    await q(
      `insert into art_tags (id, tag_type, tag_uid, artwork_id, binding_status, bound_at)
       values ($1, 'qr', $2, $3, 'bound', now() - interval '1 minute')`,
      [tagId, token, work],
    );

    expect((await resolveTagScan(token)).status).toBe("verified"); // /tag/<token>
    await recordScan(work, null); // /q/<artwork token>

    const [counts] = await q<{ wall: number; tags: number }>(
      `select (select count(*)::int from pw_scans where artwork_id = $1) as wall,
              (select count(*)::int from art_tag_scans where tag_id = $2) as tags`,
      [work, tagId],
    );
    expect(counts).toEqual({ wall: 1, tags: 1 });

    const stats = await myScanStats(artist.id);
    expect(stats.totalScans).toBe(2);
    expect(stats.scansLast7d).toBe(2);
  });
});
