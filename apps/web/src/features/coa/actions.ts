"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { eq, and, desc, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { expireCatalog, getCertificateForVerify } from "@/lib/catalog-cache";
import { db } from "@/lib/db/index";
import {
  artworks,
  editions,
  coaCertificates,
  provenanceEvents,
  mintCommitments,
  artistProfiles,
} from "@/lib/db/schema";
import { computeMetadataHash, computeLazyMintLeaf, ZERO_BYTES32 } from "@/features/coa/hash";
import { toBytes32 } from "@/features/coa/merkle";
import { artworkRegisterKey, tokenIdFor } from "@/features/blockchain/sale-chain";
import { royaltyForRegistration } from "@/features/royalty/store";
import { committedRegisterWrite } from "@/features/blockchain/lazy-mint-register";
import { enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { chainOutboxEnabled } from "@/features/blockchain/sale-chain-enqueue";
import { getSql } from "@/lib/db";
import { archiveCertificatePdf } from "@/features/coa/pdf-service";
import { prepareCertificateMetadata } from "@/lib/blockchain/certificate-metadata";
import { DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { getActiveCommissionPolicy } from "@/features/policy/commission";
import { getActor, hasRole } from "@/features/physical-wall/authorize";
import {
  attempt,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) throw new PreconditionError("Sign in first.");
  return session.user.id;
}

function newId(prefix: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Buffer.from(bytes).toString("base64url")}`;
}

const id = z.string().trim().min(1).max(128);

/* ── Editions ────────────────────────────────────────────────────────────── */

export async function getEditions() {
  return readSafely("getEditions", [], async () => {
    const userId = await getUserId();
    return db
      .select({
        id: editions.id,
        artworkId: editions.artworkId,
        editionType: editions.editionType,
        editionNumber: editions.editionNumber,
        totalEditions: editions.totalEditions,
        isAp: editions.isAp,
        status: editions.status,
        createdAt: editions.createdAt,
        artworkTitle: artworks.title,
        artworkImage: artworks.imageUrl,
      })
      .from(editions)
      .innerJoin(artworks, eq(editions.artworkId, artworks.id))
      .where(eq(editions.userId, userId))
      .orderBy(desc(editions.createdAt));
  });
}

const editionSchema = z
  .object({
    artworkId: id,
    editionType: z.enum(["unique", "limited", "open"]),
    totalEditions: z.number().int().min(1).max(10_000).optional(),
    isAp: z.boolean().optional(),
  })
  .refine((e) => e.editionType !== "limited" || e.totalEditions, {
    message: "A limited edition needs a size.",
  });

export async function createEdition(raw: z.input<typeof editionSchema>): Promise<Result<string>> {
  return attempt("createEdition", async () => {
    const input = parseInput(editionSchema, raw);
    const userId = await getUserId();
    const [artwork] = await db
      .select({ id: artworks.id })
      .from(artworks)
      .where(and(eq(artworks.id, input.artworkId), eq(artworks.userId, userId)));
    if (!artwork) throw new PreconditionError("Artwork not found");

    const editionId = newId("ed");
    const isAp = input.isAp ?? false;

    // Limited editions are capped server-side (BE-3.23): "5/50" means at most
    // 5 numbered rows can ever exist for this artwork's limited run. Artist
    // Proofs sit outside that numbered run (common editioning convention —
    // "AP 1/3" rather than "5/50") so they don't consume a numbered slot and
    // don't get an editionNumber.
    //
    // A race between two concurrent createEdition calls for the same artwork
    // could both read "4 of 5 taken" and both insert #5. Serialize with the
    // same transaction-scoped advisory lock pattern as install-window
    // capacity (BE-2.10, src/features/physical-wall/actions/ops.ts).
    await db.transaction(async (tx) => {
      // ponytail: one lock per artwork id; a global lock would be overkill
      // here since edition creation is rare and already scoped per artwork.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"edition:" + input.artworkId}))`);

      let editionNumber: number | null = null;
      if (input.editionType === "limited" && !isAp) {
        const [{ count }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(editions)
          .where(
            and(
              eq(editions.artworkId, input.artworkId),
              eq(editions.editionType, "limited"),
              eq(editions.isAp, false)
            )
          );
        if (count >= (input.totalEditions as number)) {
          throw new PreconditionError(
            `This edition is sold out: all ${input.totalEditions} numbered prints already exist.`
          );
        }
        editionNumber = count + 1;
      }

      await tx.insert(editions).values({
        id: editionId,
        artworkId: input.artworkId,
        userId,
        editionType: input.editionType,
        editionNumber,
        totalEditions: input.editionType === "limited" ? input.totalEditions : null,
        isAp,
        status: "active",
      });
    });

    revalidatePath("/studio/editions");
    return editionId;
  });
}

/* ── Certificates ────────────────────────────────────────────────────────── */

export async function getCertificates() {
  return readSafely("getCertificates", [], async () => {
    const userId = await getUserId();
    return db
      .select({
        id: coaCertificates.id,
        artworkId: coaCertificates.artworkId,
        metadataHash: coaCertificates.metadataHash,
        status: coaCertificates.status,
        issuedAt: coaCertificates.issuedAt,
        createdAt: coaCertificates.createdAt,
        artworkTitle: artworks.title,
        artworkImage: artworks.imageUrl,
        // Mint state (0014). Needed so the studio can show where a certificate
        // is in the chain — issued, minting, or anchored on-chain — instead of
        // the flow being invisible.
        tokenId: coaCertificates.tokenId,
        txHash: coaCertificates.txHash,
        chainId: coaCertificates.chainId,
        mintedAt: coaCertificates.mintedAt,
        mintError: coaCertificates.mintError,
      })
      .from(coaCertificates)
      .innerJoin(artworks, eq(coaCertificates.artworkId, artworks.id))
      .where(eq(coaCertificates.userId, userId))
      .orderBy(desc(coaCertificates.createdAt));
  });
}

/**
 * The Bible's COA tier (sections 6-9), set when the certificate is issued.
 *
 * Deliberately NOT derived from, and never written to, `coa_level`: that
 * column is mint progress, overwritten by 0052's trigger. Bible section 7
 * rule 7 — "HOLOGRAPHIC COA != BLOCKCHAIN PROVENANCE" — makes the holographic
 * tier and the chain state two separate trust dimensions, so the artist
 * states the tier of the physical document they actually have, and issuing a
 * COA-3 says nothing at all about whether the work was ever minted.
 *
 * 0 (no holographic document) is the default, because that is the honest
 * answer for a certificate issued with no physical document behind it.
 */
const coaTierSchema = z
  .number()
  .int()
  .min(0, "A COA tier is 0 to 3.")
  .max(3, "A COA tier is 0 to 3.")
  .default(0);

export async function issueCertificate(
  artworkId: string,
  editionId?: string,
  coaTier?: number
): Promise<Result<{ id: string; hash: string }>> {
  return attempt("issueCertificate", async () => {
    const input = parseInput(
      z.object({ artworkId: id, editionId: id.optional(), coaTier: coaTierSchema }),
      { artworkId, editionId, coaTier }
    );
    const userId = await getUserId();
    const [artwork] = await db
      .select()
      .from(artworks)
      .where(and(eq(artworks.id, input.artworkId), eq(artworks.userId, userId)));
    if (!artwork) throw new PreconditionError("Artwork not found");

    // One live certificate per work. The form hides already-certified works,
    // but that is cosmetic — a second issue would mint a competing hash for
    // the same piece, so it is refused here too. A revoked certificate does
    // not block reissuing; that is what revoking is for.
    const [existing] = await db
      .select({ id: coaCertificates.id })
      .from(coaCertificates)
      .where(
        and(
          eq(coaCertificates.artworkId, input.artworkId),
          ne(coaCertificates.status, "revoked")
        )
      );
    if (existing) {
      throw new PreconditionError(
        "This work already has a certificate. Revoke it first to issue a new one."
      );
    }

    const [profile] = await db
      .select({ displayName: artistProfiles.displayName })
      .from(artistProfiles)
      .where(eq(artistProfiles.userId, userId));

    const hash = computeMetadataHash({
      title: artwork.title,
      artist: profile?.displayName ?? "Unknown",
      medium: artwork.medium,
      dimensions: artwork.dimensions,
      year: artwork.year,
      imagePublicId: artwork.imagePublicId,
    });

    const certId = newId("coa");
    await db.insert(coaCertificates).values({
      id: certId,
      artworkId: input.artworkId,
      editionId: input.editionId ?? null,
      userId,
      metadataHash: hash,
      status: "issued",
      coaTier: input.coaTier,
      issuedAt: new Date(),
    });

    await db.insert(provenanceEvents).values({
      id: newId("prov"),
      artworkId: input.artworkId,
      eventType: "certified",
      actorId: userId,
      label: `Certificate of Authenticity issued`,
      metadata: { certificateId: certId, metadataHash: hash, coaTier: input.coaTier },
    });

    // Archive the PDF after the response; it never throws, so issuance cannot fail on it.
    try {
      after(() => archiveCertificatePdf(certId));
    } catch {
      // Outside a request scope (tests/scripts): skip; the PDF route archives on demand.
    }
    expireCatalog();
    revalidatePath("/studio/certificates");
    return { id: certId, hash };
  });
}

export async function revokeCertificate(certId: string, reason: string): Promise<Result> {
  return attempt("revokeCertificate", async () => {
    const input = parseInput(
      z.object({ certId: id, reason: z.string({ error: "Give a reason." }).trim().min(1, "Give a reason.").max(500) }),
      { certId, reason }
    );
    const userId = await getUserId();
    const [cert] = await db
      .select()
      .from(coaCertificates)
      .where(and(eq(coaCertificates.id, input.certId), eq(coaCertificates.userId, userId)));
    if (!cert) throw new PreconditionError("Certificate not found");
    if (cert.status === "revoked") throw new PreconditionError("Already revoked");

    await db
      .update(coaCertificates)
      .set({ status: "revoked", revokedAt: new Date(), revokeReason: input.reason })
      .where(eq(coaCertificates.id, input.certId));

    // Re-archive so the stored copy and pdf_url show REVOKED; never throws, so revocation cannot fail on it.
    try {
      after(() => archiveCertificatePdf(input.certId));
    } catch {
      // Outside a request scope (tests/scripts): the on-demand route is always fresh anyway.
    }
    // A revoked certificate must stop verifying as issued immediately (PERF-2.07).
    expireCatalog();
    revalidatePath("/studio/certificates");
    return null;
  });
}

/**
 * Which of the Bible's three minting paths this work takes (section 10 Part 1
 * / section 14, column added by 0076). The artist's own choice, on their own
 * work, and it is a property of the *work* rather than of any one certificate.
 *
 * Separate from the COA tier above on purpose: the path is about the chain
 * (lazy / Polygon / Base NFT), the tier is about the physical holographic
 * document. Bible rule 7 forbids one implying the other.
 *
 * shortcut: no payment is taken here, so this records an *intent* to use a
 * paid path, not a purchase. Gate it behind a successful payment once the
 * Rs.499 / Rs.299 checkout exists.
 */
const certificationPathSchema = z.object({
  artworkId: id,
  path: z.enum(["lazy", "polygon", "base_nft"], { error: "Choose a certification path." }),
});

/**
 * issued -> metadata_pinned: get an off-chain certificate ready to mint as an
 * NFT (Bible §14, Base L2 path). Pins the ERC-721 metadata (see
 * prepareCertificateMetadata) with the certificate's own metadata_hash as its
 * content_hash, so the /verify page and the token agree. The certificate keeps
 * its id and hash; migration 0116 lets the metadata columns be set this once.
 */
export async function prepareCertificateForMint(
  certId: string
): Promise<Result<{ id: string; status: "metadata_pinned"; metadataUri: string }>> {
  return attempt("prepareCertificateForMint", async () => {
    const cid = parseInput(id, certId);
    const userId = await getUserId();

    const [row] = await db
      .select({
        cert: coaCertificates,
        title: artworks.title,
        imageUrl: artworks.imageUrl,
        medium: artworks.medium,
        dimensions: artworks.dimensions,
        year: artworks.year,
      })
      .from(coaCertificates)
      .innerJoin(artworks, eq(artworks.id, coaCertificates.artworkId))
      .where(and(eq(coaCertificates.id, cid), eq(coaCertificates.userId, userId)));
    if (!row) throw new PreconditionError("Certificate not found");
    if (row.cert.status !== "issued") {
      throw new PreconditionError(`This certificate is ${row.cert.status}, not ready to prepare.`);
    }

    const [profile] = await db
      .select({ displayName: artistProfiles.displayName })
      .from(artistProfiles)
      .where(eq(artistProfiles.userId, userId));

    const prepared = await prepareCertificateMetadata(
      {
        metadataHash: row.cert.metadataHash,
        title: row.title,
        creatorName: profile?.displayName ?? "Unknown",
        imageUrl: row.imageUrl,
        medium: row.medium,
        dimensions: row.dimensions,
        year: row.year,
        objectType: row.cert.objectType ?? "painting",
      },
      DEFAULT_CHAIN_ID
    );

    const updated = await db
      .update(coaCertificates)
      .set({ status: "metadata_pinned", ...prepared })
      .where(and(eq(coaCertificates.id, cid), eq(coaCertificates.status, "issued")))
      .returning({ id: coaCertificates.id });
    if (updated.length === 0) throw new PreconditionError("This certificate changed meanwhile. Reload and try again.");

    expireCatalog();
    revalidatePath("/studio/certificates");
    return { id: cid, status: "metadata_pinned" as const, metadataUri: prepared.metadataUri };
  });
}

export async function setCertificationPath(
  artworkId: string,
  path: "lazy" | "polygon" | "base_nft"
): Promise<Result> {
  return attempt("setCertificationPath", async () => {
    const input = parseInput(certificationPathSchema, { artworkId, path });
    const userId = await getUserId();

    // Scoped by userId in the UPDATE itself: someone else's artwork simply
    // matches no row, so there is no separate read to race against.
    const updated = await db
      .update(artworks)
      .set({ certificationPath: input.path })
      .where(and(eq(artworks.id, input.artworkId), eq(artworks.userId, userId)))
      .returning({ id: artworks.id });
    if (updated.length === 0) throw new PreconditionError("Artwork not found");

    expireCatalog();
    revalidatePath("/studio/certificates");
    revalidatePath(`/artwork/${input.artworkId}`);
    return null;
  });
}

/* ── Provenance ──────────────────────────────────────────────────────────── */

export async function getProvenance(artworkId?: string) {
  return readSafely("getProvenance", [], async () => {
    const artId = parseInput(id.optional(), artworkId);
    const userId = await getUserId();
    return db
      .select({
        id: provenanceEvents.id,
        artworkId: provenanceEvents.artworkId,
        eventType: provenanceEvents.eventType,
        label: provenanceEvents.label,
        metadata: provenanceEvents.metadata,
        txHash: provenanceEvents.txHash,
        occurredAt: provenanceEvents.occurredAt,
        artworkTitle: artworks.title,
      })
      .from(provenanceEvents)
      .innerJoin(artworks, eq(provenanceEvents.artworkId, artworks.id))
      .where(
        artId
          ? and(eq(artworks.userId, userId), eq(provenanceEvents.artworkId, artId))
          : eq(artworks.userId, userId)
      )
      .orderBy(desc(provenanceEvents.occurredAt));
  });
}

const provenanceSchema = z.object({
  artworkId: id,
  // What an artist may record by hand; certified/bound/minted are written by the system.
  eventType: z.enum(["created", "exhibited", "sold", "transferred"], { error: "Choose an event type." }),
  label: z.string({ error: "Describe the event." }).trim().min(1, "Describe the event.").max(300),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function addProvenanceEvent(raw: z.input<typeof provenanceSchema>): Promise<Result<string>> {
  return attempt("addProvenanceEvent", async () => {
    const input = parseInput(provenanceSchema, raw);
    const userId = await getUserId();
    const [artwork] = await db
      .select({ id: artworks.id })
      .from(artworks)
      .where(and(eq(artworks.id, input.artworkId), eq(artworks.userId, userId)));
    if (!artwork) throw new PreconditionError("Artwork not found");

    const eventId = newId("prov");
    await db.insert(provenanceEvents).values({
      id: eventId,
      artworkId: input.artworkId,
      eventType: input.eventType,
      actorId: userId,
      label: input.label,
      metadata: input.metadata ?? null,
    });

    expireCatalog();
    revalidatePath("/studio/provenance");
    return eventId;
  });
}

/* ── Mint Commitments ────────────────────────────────────────────────────── */

export async function createMintCommitment(artworkId: string): Promise<Result<{ id: string; leafHash: string }>> {
  return attempt("createMintCommitment", async () => {
    const artId = parseInput(id, artworkId);
    const userId = await getUserId();
    const [cert] = await db
      .select()
      .from(coaCertificates)
      .where(and(eq(coaCertificates.artworkId, artId), eq(coaCertificates.userId, userId)));
    if (!cert) throw new PreconditionError("Issue a certificate first");

    const [profile] = await db
      .select({ walletAddress: artistProfiles.walletAddress })
      .from(artistProfiles)
      .where(eq(artistProfiles.userId, userId));

    // The wallet is both the mint recipient and the ERC-2981 royalty receiver.
    // Never fall back to the zero address: tokens and royalties sent there are burned.
    const wallet = profile?.walletAddress?.trim() ?? "";
    if (!/^0x[0-9a-fA-F]{40}$/.test(wallet) || /^0x0{40}$/.test(wallet)) {
      throw new PreconditionError("Connect a wallet before minting: it receives the token and your royalties.");
    }
    // One v2 commitment per artwork: the registry has one token per artwork
    // (tokenIdFor(artworkId)), so a second commitment, e.g. for another
    // edition's certificate, could never be registered. Asking again returns
    // the one that exists. Editions as separate tokens would need an
    // edition-aware token id across every chain path; not done (see 0105).
    const [existing] = await db
      .select({ id: mintCommitments.id, leafHash: mintCommitments.leafHash })
      .from(mintCommitments)
      .where(and(eq(mintCommitments.artworkId, artId), eq(mintCommitments.leafVersion, 2)));
    if (existing) return { id: existing.id, leafHash: existing.leafHash };

    // Already registered the plain way (sold or NFC-bound before any commitment): a
    // proof for it could never be redeemed, so there is nothing to commit to.
    const registered = await db.execute(sql`select 1 from chain_outbox where idempotency_key = ${artworkRegisterKey(artId)} limit 1`);
    const registeredRows = Array.isArray(registered) ? registered : ((registered as { rows?: unknown[] }).rows ?? []);
    if (registeredRows.length > 0) {
      throw new PreconditionError("This artwork is already being recorded on chain from its sale or NFC tag, so it does not need a mint commitment.");
    }

    // The artwork's approved royalty (0110) when there is one, else the mint_royalty policy rate;
    // its receiver, else the artist's wallet. The leaf commits to both.
    const policyBps = (await getActiveCommissionPolicy("mint_royalty")).rateBps;
    const royalty = await royaltyForRegistration((text, params) => getSql().query(text, params) as Promise<unknown[]>, artId, policyBps);
    const royaltyBps = royalty.royaltyBps;
    const royaltyReceiver = royalty.receiverAddress ?? wallet;
    // Bible §14 lazy mint, leaf_version 2: the exact leaf ArtworkRegistry.registerWithProof
    // rebuilds, so this commitment can later be registered on chain from its proof.
    // tokenIdFor is the same id the sale path registers, so either path lands on one token.
    const tokenId = tokenIdFor(artId);
    const metadataHash = toBytes32(cert.metadataHash);
    const leafHash = computeLazyMintLeaf({
      tokenId,
      owner: wallet,
      metadataHash,
      nfcTagUidHash: ZERO_BYTES32,
      royaltyReceiver,
      royaltyBps,
    });

    const commitmentId = newId("mint");
    await db.insert(mintCommitments).values({
      id: commitmentId,
      artworkId: artId,
      editionId: cert.editionId,
      userId,
      leafHash,
      walletAddress: wallet,
      erc2981RoyaltyBps: royaltyBps,
      royaltyReceiver,
      status: "pending",
      leafVersion: 2,
      tokenId,
      metadataHash,
    });

    await db.insert(provenanceEvents).values({
      id: newId("prov"),
      artworkId: artId,
      eventType: "bound",
      actorId: userId,
      label: "Mint commitment created",
      metadata: { mintCommitmentId: commitmentId, leafHash },
    });

    expireCatalog();
    revalidatePath("/studio/certificates");
    return { id: commitmentId, leafHash };
  });
}

/**
 * §14 lazy-mint trigger "artist request": the artist asks for the work to be
 * registered on chain now instead of waiting for a sale, an NFC bind or an
 * exhibition. Makes the commitment if there is none (same checks as
 * createMintCommitment) and queues its registration: with MerkleVerifier the
 * proof write waits until the day's root is anchored. Asking twice queues
 * nothing new (the outbox key is the token id).
 */
export async function requestOnChainRegistration(
  artworkId: string
): Promise<Result<{ status: "queued" | "already-queued" | "chain-off" }>> {
  return attempt("requestOnChainRegistration", async () => {
    const artId = parseInput(id, artworkId);
    const sqlTag = getSql();
    const query = (text: string, params: unknown[]) => sqlTag.query(text, params) as Promise<unknown[]>;
    const userId = await getUserId();
    const [owned] = await db.select({ id: artworks.id }).from(artworks).where(and(eq(artworks.id, artId), eq(artworks.userId, userId)));
    if (!owned) throw new PreconditionError("Artwork not found");
    const queued = (await query(`select 1 from chain_outbox where idempotency_key = $1`, [artworkRegisterKey(artId)])) as unknown[];
    if (queued.length > 0) return { status: "already-queued" as const };
    if (!chainOutboxEnabled()) return { status: "chain-off" as const };

    const created = await createMintCommitment(artId);
    if (!created.ok) throw new PreconditionError(created.error);
    const write = await committedRegisterWrite(query, artId);
    if (!write) throw new PreconditionError("This work's commitment is missing its wallet or certificate details.");
    await enqueueChainWrite(query, write);
    await db.insert(provenanceEvents).values({
      id: newId("prov"),
      artworkId: artId,
      // Rule 43: a request, not a mint. "minted" is written when the registration confirms on chain.
      eventType: "registration_requested",
      actorId: userId,
      label: "On-chain registration requested by the artist",
      metadata: { mintCommitmentId: created.data.id },
    });
    revalidatePath("/studio/certificates");
    return { status: "queued" as const };
  });
}

/**
 * Where each of the signed-in artist's works stands in its on-chain registration:
 * the status of its `artwork:<tokenId>` chain write (pending, submitted, confirmed, dead),
 * keyed by artwork id. Works with nothing queued are left out.
 */
export async function getChainRegistrationStatus(): Promise<Record<string, string>> {
  return readSafely("getChainRegistrationStatus", {}, async () => {
    const userId = await getUserId();
    const mine = await db.select({ id: artworks.id }).from(artworks).where(eq(artworks.userId, userId));
    if (mine.length === 0) return {};
    const byKey = new Map(mine.map((a) => [artworkRegisterKey(a.id), a.id]));
    const rows = (await getSql().query(`select idempotency_key, status from chain_outbox where idempotency_key = any($1::text[])`, [[...byKey.keys()]])) as {
      idempotency_key: string;
      status: string;
    }[];
    return Object.fromEntries(rows.map((r) => [byKey.get(r.idempotency_key)!, r.status]));
  });
}

/* ── Public verify ───────────────────────────────────────────────────────── */

export async function verifyCertificateByHash(hash: string) {
  return readSafely("verifyCertificateByHash", null, async () => {
    const key = parseInput(id, hash);
    // The certificate itself comes from the shared catalogue cache (PERF-2.07);
    // only the viewer check below is per request.
    const cert = await getCertificateForVerify(key);
    if (!cert) return null;

    // Callable as a public server action, so never hand back the owner's user id;
    // just whether the current viewer is that owner (gates the mint panel).
    const { ownerId, txHash, ...rest } = cert;
    const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
    const viewerIsOwner = session?.user.id === ownerId;
    // The transaction hash is for the owner and admins only; everyone else gets
    // whether the certificate is anchored, not the hash itself.
    const showTx = viewerIsOwner || (!!session && hasRole(await getActor(), "admin"));
    return { ...rest, anchored: !!txHash, txHash: showTx ? txHash : null, viewerIsOwner };
  });
}

/**
 * Public provenance for a verified certificate's artwork, newest first. Keyed
 * on the ARTWORK id (provenance_events.artwork_id), not the certificate id.
 * Public fields only: no actor ids, internal metadata or transaction hashes
 * (callers cache this for every viewer; owners see hashes in their studio).
 */
export async function getProvenanceTimeline(artworkId: string) {
  return readSafely("getProvenanceTimeline", [], async () => {
    const artId = parseInput(id, artworkId);
    const rows = await db
      .select({
        id: provenanceEvents.id,
        eventType: provenanceEvents.eventType,
        label: provenanceEvents.label,
        txHash: provenanceEvents.txHash,
        occurredAt: provenanceEvents.occurredAt,
      })
      .from(provenanceEvents)
      .where(eq(provenanceEvents.artworkId, artId))
      .orderBy(desc(provenanceEvents.occurredAt));
    return rows.map(({ txHash, ...event }) => ({ ...event, anchored: !!txHash }));
  });
}
