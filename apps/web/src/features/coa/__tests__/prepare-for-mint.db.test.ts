import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q } from "@/test/fixtures";
import { issueCertificate, prepareCertificateForMint } from "@/features/coa/actions";
import { loadTrustDimensions } from "@/features/policy/trust";

afterAll(purgeTestData);

/**
 * An issued (off-chain) certificate can be prepared for minting: migration
 * 0116 allows issued -> metadata_pinned once, setting the metadata columns
 * from NULL. With no PINATA_JWT on a test chain the metadata is embedded as a
 * data: URI whose content_hash is the certificate's own /verify hash.
 */
describe("prepareCertificateForMint", () => {
  it("moves an issued certificate to metadata_pinned with a data: URI carrying its own hash", async () => {
    delete process.env.PINATA_JWT;
    const owner = await makeUser();
    const art = await makeArtwork(owner.id, { title: "Monsoon" });
    actAs(owner);
    const issued = await issueCertificate(art);
    if (!issued.ok) throw new Error(issued.error);

    const prepared = await prepareCertificateForMint(issued.data.id);
    if (!prepared.ok) throw new Error(prepared.error);
    expect(prepared.data.status).toBe("metadata_pinned");
    expect(prepared.data.metadataUri.startsWith("data:application/json;base64,")).toBe(true);

    const json = JSON.parse(
      Buffer.from(prepared.data.metadataUri.split(",")[1], "base64").toString("utf8")
    ) as { name: string; content_hash: string; external_url: string };
    expect(json.name).toBe("Monsoon");
    expect(json.content_hash).toBe(issued.data.hash);
    expect(json.external_url.endsWith(`/verify/${issued.data.hash}`)).toBe(true);

    const [row] = await q<{ status: string; metadata_hash: string; metadataSha256: string | null }>(
      `select status, metadata_hash, "metadataSha256" from coa_certificates where id = $1`,
      [issued.data.id]
    );
    expect(row).toMatchObject({ status: "metadata_pinned", metadata_hash: issued.data.hash });
    expect(row.metadataSha256).toMatch(/^[0-9a-f]{64}$/);

    // Only once: a second prepare is refused by the action...
    const again = await prepareCertificateForMint(issued.data.id);
    expect(again.ok).toBe(false);
    // ...and the database refuses to change a URI that is already set.
    await expect(
      q(`update coa_certificates set "metadataUri" = 'ipfs://other' where id = $1`, [issued.data.id])
    ).rejects.toThrow(/cannot change/);
  });

  it("refuses someone else's certificate", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(owner);
    const issued = await issueCertificate(art);
    if (!issued.ok) throw new Error(issued.error);
    actAs(stranger);
    expect(await prepareCertificateForMint(issued.data.id)).toEqual({ ok: false, error: "Certificate not found" });
  });

  it("refuses on a mainnet without IPFS pinning", async () => {
    delete process.env.PINATA_JWT;
    const { prepareCertificateMetadata } = await import("@/lib/blockchain/certificate-metadata");
    await expect(
      prepareCertificateMetadata(
        { metadataHash: "h", title: "t", creatorName: "c", imageUrl: null, medium: null, dimensions: null, year: null, objectType: "painting" },
        8453
      )
    ).rejects.toThrow(/mainnet/);
  });

  it("counts a certificate minted as an NFT as blockchain anchored", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    await q(
      `insert into coa_certificates (id, artwork_id, user_id, metadata_hash, status) values ($1, $2, $3, $1, 'draft')`,
      [`betest_${art}_c`, art, owner.id]
    );
    await q(`update coa_certificates set status = 'metadata_pinned', "metadataUri" = 'ipfs://x' where artwork_id = $1`, [art]);
    await q(`update coa_certificates set status = 'minting', "txHash" = '0xabc' where artwork_id = $1`, [art]);
    await q(
      `update coa_certificates set status = 'minted', "tokenId" = '7', "chainId" = 84532,
         "contractAddr" = '0x0000000000000000000000000000000000000001', "mintedAt" = now()
       where artwork_id = $1`,
      [art]
    );
    const trust = await loadTrustDimensions(art);
    expect(trust.blockchainAnchored).toBe(true);
    expect(trust.provenanceLevel).toBe("P4");
  });
});
