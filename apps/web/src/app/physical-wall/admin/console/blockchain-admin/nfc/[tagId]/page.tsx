import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Page, Stat, Table, TamperBadge } from "@/features/blockchain-admin/ui";
import { NfcTagActions } from "@/features/blockchain-admin/nfc-tag-actions";
import { tagStateLabel } from "@/features/art-tags/admin-logic";
import { getTagDetail, SCAN_HISTORY_LIMIT } from "@/features/art-tags/admin-queries";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = { title: "NFC tag", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const BASE = "/physical-wall/admin/console/blockchain-admin/nfc";
const when = (d: Date | null) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "-");

const REASON_COPY: Record<string, string> = {
  bad_signature: "bad signature",
  replay: "replayed counter",
  malformed: "malformed (no SUN data)",
  revoked: "tag is revoked",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-hairline flex gap-4 border-t py-2 text-sm first:border-t-0">
      <dt className="text-ink-muted w-48 shrink-0">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

export default async function NfcTagDetailPage({ params }: { params: Promise<{ tagId: string }> }) {
  const { tagId } = await params;
  await requireAnyAdminRolePage(["blockchain_admin"], `${BASE}/${encodeURIComponent(tagId)}`);
  const tag = await getTagDetail(tagId);
  if (!tag) notFound();
  const live = tag.bindingStatus !== "revoked";

  return (
    <Page
      title={`Tag ${tag.id}`}
      scope="One tag: what it is on, who holds the work (contact masked, Bible §A13), its chain record and every scan. Key material is never shown; only whether a KMS key reference exists. Revoke and Replace need a reason and are audited."
    >
      <p className="text-sm">
        <Link href={BASE} className="underline">
          Back to all tags
        </Link>
      </p>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Status" value={<span>{tagStateLabel(tag)}{tag.tampered && <TamperBadge n={tag.tamperScans24h} />}</span>} />
        <Stat label="Binding level" value={tag.bindingLevel ?? "-"} />
        <Stat label="Scans (all)" value={tag.scanTotal} />
        <Stat label="Bad scans (24h)" value={tag.tamperScans24h} />
      </div>

      <dl className="border-hairline rounded-md border px-4 py-2">
        <Row label="Type">{tag.tagType}</Row>
        <Row label="UID">
          <span className="font-mono text-xs">{tag.tagType === "nfc" ? tag.tagUid : "signed QR token"}</span>
        </Row>
        <Row label="Artwork">
          {tag.artwork ? (
            <>
              {tag.artwork.title} <span className="text-ink-muted font-mono text-xs">({tag.artwork.id})</span>
              {!tag.artwork.boundNow && <span className="text-ink-muted"> - was on this work before it was revoked</span>}
            </>
          ) : (
            "Not on an artwork"
          )}
        </Row>
        <Row label="Artist">
          {tag.artist ? `${tag.artist.name}${tag.artist.handle ? ` (@${tag.artist.handle})` : ""}` : "-"}
        </Row>
        <Row label="Owner">{tag.owner ? `${tag.owner.label}: ${tag.owner.name}${tag.owner.email ? `, ${tag.owner.email}` : ""}` : "-"}</Row>
        <Row label="Key reference present">{tag.hasKeyReference ? "yes" : "no"}</Row>
        <Row label="SUN counter (last accepted)">{tag.sunCounter ?? "-"}</Row>
        <Row label="Created">{when(tag.createdAt)}</Row>
        <Row label="Bound">{when(tag.boundAt)}</Row>
        {tag.revokedAt && <Row label="Revoked">{`${when(tag.revokedAt)}: ${tag.revokedReason ?? ""}`}</Row>}
        {tag.replacedByTagId && (
          <Row label="Replaced by">
            <Link href={`${BASE}/${encodeURIComponent(tag.replacedByTagId)}`} className="font-mono text-xs underline">
              {tag.replacedByTagId}
            </Link>
          </Row>
        )}
        {tag.replacesTagId && (
          <Row label="Replaces">
            <Link href={`${BASE}/${encodeURIComponent(tag.replacesTagId)}`} className="font-mono text-xs underline">
              {tag.replacesTagId}
            </Link>
          </Row>
        )}
        <Row label="On-chain hash">
          {!tag.chain ? (
            "Not applicable (only a bound NFC chip goes on chain)"
          ) : tag.chain.hash ? (
            <span className="font-mono text-xs">{tag.chain.hash}</span>
          ) : (
            "Unknown here: CHAIN_NFC_HASH_KEY is not set"
          )}
        </Row>
        {tag.chain && (
          <Row label="Chain write (nfc_bind)">
            {tag.chain.outbox
              ? `${tag.chain.outbox.status}, ${tag.chain.outbox.attempts} attempt(s)${tag.chain.outbox.txHash ? `, tx ${tag.chain.outbox.txHash}` : ""}${tag.chain.outbox.lastError ? `, last error: ${tag.chain.outbox.lastError}` : ""}`
              : "Not queued"}
          </Row>
        )}
      </dl>

      {tag.safeActions.length > 0 && (
        <Table
          title="Safe calls for this tag (sign in the Safe Transaction Builder; this page never sends them)"
          head={["Status", "Call", "Calldata", "Reason", "Queued"]}
          empty=""
          rows={tag.safeActions.map((a) => [
            a.status,
            `${a.contract}.${a.functionSig}`,
            <span key="d" className="font-mono text-xs" title={a.calldata}>
              {a.calldata}
            </span>,
            a.reason,
            when(a.createdAt),
          ])}
        />
      )}

      {live && <NfcTagActions tagId={tag.id} canReplace={tag.tagType === "nfc" && Boolean(tag.artwork?.boundNow)} />}

      <Table
        title={`Scan history (${tag.scanTotal}${tag.scanTotal > SCAN_HISTORY_LIMIT ? `, newest ${SCAN_HISTORY_LIMIT} shown` : ""})`}
        head={["When", "Result", "Reason"]}
        empty="No scans yet."
        rows={tag.scans.map((s) => [when(s.scannedAt), s.verified ? "verified" : "not verified", s.reason ? REASON_COPY[s.reason] ?? s.reason : "-"])}
      />
    </Page>
  );
}
