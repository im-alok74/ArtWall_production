import "server-only";
import { createHash } from "node:crypto";

import { siteConfig } from "@/config/site";
import type { NftMetadata } from "@/lib/blockchain/pinata";

/** Mainnets: tokenURI must point at pinned IPFS content, never a stand-in. */
const MAINNETS = new Set([8453, 137]);

export type CertificateMetadataInput = {
  /** coa_certificates.metadata_hash: the /verify slug, embedded as content_hash. */
  metadataHash: string;
  title: string;
  creatorName: string;
  imageUrl: string | null;
  medium: string | null;
  dimensions: string | null;
  year: number | null;
  objectType: string;
};

export type PreparedMetadata = {
  metadataUri: string;
  metadataCid: string | null;
  imageCid: string | null;
  metadataSha256: string;
};

export function buildCertificateMetadata(
  input: CertificateMetadataInput,
  image: string
): NftMetadata {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? siteConfig.url;
  return {
    name: input.title,
    description: `Certificate of Authenticity for "${input.title}" by ${input.creatorName}.`,
    image,
    external_url: `${appUrl}/verify/${input.metadataHash}`,
    attributes: [
      { trait_type: "Creator", value: input.creatorName },
      { trait_type: "Object type", value: input.objectType },
      ...(input.medium ? [{ trait_type: "Medium", value: input.medium }] : []),
      ...(input.dimensions ? [{ trait_type: "Dimensions", value: input.dimensions }] : []),
      ...(input.year ? [{ trait_type: "Year", value: String(input.year) }] : []),
    ],
    content_hash: input.metadataHash,
  };
}

/**
 * Pin an issued certificate's ERC-721 metadata so it can be minted.
 *
 * With PINATA_JWT: the artwork image and the metadata JSON both go to IPFS
 * and tokenURI is ipfs://<cid>. Without it, on a test chain only (Base
 * Sepolia, a local anvil running as 84532), the metadata is embedded in the
 * token itself as a data: URI, so a laptop demo can mint with no IPFS
 * account. On a mainnet that fallback is refused.
 */
export async function prepareCertificateMetadata(
  input: CertificateMetadataInput,
  chainId: number
): Promise<PreparedMetadata> {
  const jwt = process.env.PINATA_JWT?.trim();
  if (jwt) {
    const { pinata } = await import("@/lib/blockchain/pinata");
    let imageCid: string | null = null;
    let image = input.imageUrl ?? "";
    if (input.imageUrl) {
      const res = await fetch(input.imageUrl);
      if (!res.ok) throw new Error(`Could not read the artwork image (${res.status}).`);
      const blob = await res.blob();
      const file = new File([blob], `${input.metadataHash.slice(0, 16)}.jpg`, { type: blob.type || "image/jpeg" });
      imageCid = (await pinata.upload.public.file(file)).cid;
      image = `ipfs://${imageCid}`;
    }
    const metadata = buildCertificateMetadata(input, image);
    const metadataSha256 = createHash("sha256").update(JSON.stringify(metadata)).digest("hex");
    const pinned = await pinata.upload.public.json(metadata);
    return { metadataUri: `ipfs://${pinned.cid}`, metadataCid: pinned.cid, imageCid, metadataSha256 };
  }

  if (MAINNETS.has(chainId)) {
    throw new Error("IPFS pinning isn't set up (PINATA_JWT), so this certificate can't be minted on mainnet.");
  }
  const metadata = buildCertificateMetadata(input, input.imageUrl ?? "");
  const json = JSON.stringify(metadata);
  return {
    metadataUri: `data:application/json;base64,${Buffer.from(json, "utf8").toString("base64")}`,
    metadataCid: null,
    imageCid: null,
    metadataSha256: createHash("sha256").update(json).digest("hex"),
  };
}
