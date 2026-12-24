import { randomInt } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { getPublicProvenance } from "@/features/coa/public-provenance";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

/** A token id no other run will pick. */
const newTokenId = () => `${Date.now()}${randomInt(1_000_000, 9_999_999)}`;

async function mintedWork(status: "minted" | "revoked" = "minted") {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true, wallet: "0x1111111111111111111111111111111111111111" });
  const art = await makeArtwork(artist.id, { title: "River at Dusk" });
  const coa = tid("coa");
  const tokenId = newTokenId();
  const contract = `0x${tid("ct").replace(/[^a-f0-9]/g, "").padEnd(40, "a").slice(0, 40)}`;
  await q(
    `insert into coa_certificates
       (id, artwork_id, user_id, metadata_hash, status, "txHash", "tokenId", "chainId", "contractAddr", "mintedAt", revoked_at)
     values ($1, $2, $3, $1, $4, '0xmintedtxhash', $5, 84532, $6, '2026-08-14T10:00:00Z', case when $4 = 'revoked' then now() end)`,
    [coa, art, artist.id, status, tokenId, contract]
  );
  return { artist, art, coa, tokenId, contract };
}

describe("public provenance by token (/provenance/[tokenId])", () => {
  it("shows the work, artist and a masked timeline: private collection, no prices, names, hashes or wallets", async () => {
    const { artist, art, coa, tokenId, contract } = await mintedWork();
    const buyer = await makeUser();
    await q(
      `insert into provenance_events (id, artwork_id, event_type, actor_id, label, tx_hash, occurred_at) values
         ($1, $3, 'created', $4, 'Published on ArtWall', null, '2026-07-02T08:00:00Z'),
         ($2, $3, 'sold', $5, $6, '0xsaletxhash', '2026-09-20T18:45:00Z')`,
      [tid("prov"), tid("prov"), art, artist.id, buyer.id, `Sold to ${buyer.name} for ₹50,000`]
    );

    const record = await getPublicProvenance(tokenId);
    expect(record).toMatchObject({
      tokenId,
      artworkTitle: "River at Dusk",
      currentOwner: "Private Collection",
      revoked: false,
      mintedWhen: "August 2026",
      verifyPath: `/verify/${coa}`,
    });
    expect(record!.events.map((e) => [e.title, e.yearMonth, e.onChain])).toEqual([
      ["Acquired by a private collection", "2026-09", true],
      ["Registered on ArtWall", "2026-07", false],
    ]);

    const json = JSON.stringify(record);
    for (const secret of [buyer.name, buyer.id, buyer.email, artist.id, artist.email, "50,000", "0xsaletxhash", "0xmintedtxhash", contract, "0x1111"]) {
      expect(json).not.toContain(secret);
    }
    // Year and month only: no day or time anywhere.
    expect(json).not.toMatch(/2026-0[789]-\d\d/);
  });

  it("still resolves a token whose certificate was revoked after minting, and says so", async () => {
    const { tokenId } = await mintedWork("revoked");
    const record = await getPublicProvenance(tokenId);
    expect(record?.revoked).toBe(true);
    expect(record?.certificateStatus).toBe("Revoked");
  });

  it("404s for unknown, malformed and never-minted tokens", async () => {
    expect(await getPublicProvenance(newTokenId())).toBeNull();
    expect(await getPublicProvenance("0x07")).toBeNull();
    expect(await getPublicProvenance("../1")).toBeNull();

    // A token id on a certificate that never reached minted (a draft here) is not public.
    const artist = await makeUser();
    await makeProfile(artist.id);
    const art = await makeArtwork(artist.id);
    const token = newTokenId();
    await q(`insert into coa_certificates (id, artwork_id, user_id, metadata_hash, status, "tokenId") values ($1, $2, $3, $1, 'draft', $4)`, [
      tid("coa"),
      art,
      artist.id,
      token,
    ]);
    expect(await getPublicProvenance(token)).toBeNull();
  });
});
