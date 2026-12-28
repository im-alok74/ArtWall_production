import type { Metadata } from "next";
import Link from "next/link";
import { sql } from "drizzle-orm";

import { Page, Stat, Table, TamperBadge } from "@/features/blockchain-admin/ui";
import { BINDING_STATUSES, TAGS_PER_PAGE, tagSearchSchema, tagStateLabel } from "@/features/art-tags/admin-logic";
import { searchTags } from "@/features/art-tags/admin-queries";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { db } from "@/lib/db/index";
import { artTags } from "@/lib/db/schema";

export const metadata: Metadata = { title: "NFC tags", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const BASE = "/physical-wall/admin/console/blockchain-admin/nfc";

export default async function NfcTagsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAnyAdminRolePage(["blockchain_admin"], BASE);
  const raw = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const search = tagSearchSchema.parse({ q: one(raw.q), status: one(raw.status), page: one(raw.page) });

  const byStatus = await db
    .select({ bindingStatus: artTags.bindingStatus, n: sql<number>`count(*)::int` })
    .from(artTags)
    .groupBy(artTags.bindingStatus);
  const total = (s: string) => byStatus.filter((r) => r.bindingStatus === s).reduce((a, r) => a + r.n, 0);

  const { rows, total: found } = await searchTags(search);
  const pages = Math.max(1, Math.ceil(found / TAGS_PER_PAGE));
  const filtered = Boolean(search.q || search.status);
  const pageHref = (page: number) => {
    const p = new URLSearchParams();
    if (search.q) p.set("q", search.q);
    if (search.status) p.set("status", search.status);
    p.set("page", String(page));
    return `${BASE}?${p.toString()}`;
  };

  return (
    <Page
      title="NFC & QR tags"
      scope="Find any tag by its id, chip UID, artwork or artist, then open it for its full scan history, its on-chain record, and Revoke or Replace. Both actions need a reason and are recorded in the audit log. A tag with more than 3 bad signatures or replays in 24 hours is flagged red and the admins are alerted once. Key material is never stored here (only a KMS reference) and is never shown."
    >
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Unprovisioned" value={total("unprovisioned")} />
        <Stat label="Provisioned" value={total("provisioned")} />
        <Stat label="Bound" value={total("bound")} />
        <Stat label="Revoked" value={total("revoked")} />
      </div>

      <form method="get" action={BASE} className="flex flex-wrap items-end gap-3" role="search">
        <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-sm">
          Search
          <input
            name="q"
            defaultValue={search.q ?? ""}
            placeholder="Tag id, chip UID, artwork title or id, artist"
            className="border-input h-10 border bg-white px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Binding status
          <select name="status" defaultValue={search.status ?? ""} className="border-input h-10 border bg-white px-2">
            <option value="">Any</option>
            {BINDING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="studio-button h-10">
          Search
        </button>
      </form>

      <Table
        title={`${found} tag${found === 1 ? "" : "s"}${filtered ? " found" : ""}, page ${Math.min(search.page, pages)} of ${pages}`}
        head={["Tag", "Type", "Status", "Level", "Artwork", "Artist", "Scans", "Created"]}
        empty={filtered ? "No tag matches that search." : "No tags yet."}
        rows={rows.map((t) => [
          <span key="i">
            <Link href={`${BASE}/${encodeURIComponent(t.id)}`} className="font-mono text-xs underline">
              {t.id}
            </Link>
            {t.tampered && <TamperBadge n={t.tamperScans24h} />}
          </span>,
          t.tagType,
          tagStateLabel(t),
          t.bindingLevel ?? "-",
          t.artworkTitle ?? "-",
          t.artistName ?? "-",
          t.scanCount,
          new Date(t.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }),
        ])}
      />

      {pages > 1 && (
        <nav aria-label="Pages" className="flex gap-4 text-sm">
          {search.page > 1 && (
            <Link href={pageHref(search.page - 1)} className="underline">
              Previous
            </Link>
          )}
          {search.page < pages && (
            <Link href={pageHref(search.page + 1)} className="underline">
              Next
            </Link>
          )}
        </nav>
      )}
    </Page>
  );
}
