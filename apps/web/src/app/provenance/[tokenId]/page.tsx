import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { siteConfig } from "@/config/site";
import { getPublicProvenance } from "@/features/coa/public-provenance";

// One read per request for metadata and the page.
const load = cache(getPublicProvenance);

export async function generateMetadata({ params }: { params: Promise<{ tokenId: string }> }): Promise<Metadata> {
  const { tokenId } = await params;
  const record = await load(tokenId);
  if (!record) return { title: "Provenance not found", robots: { index: false, follow: false } };
  const title = `Provenance: ${record.artworkTitle} · ${record.artistName}`;
  const description = `The public provenance record for ${record.artworkTitle} by ${record.artistName}, certificate token #${record.tokenId}.`;
  const canonical = `/provenance/${record.tokenId}`;
  return {
    title,
    description,
    robots: { index: !record.revoked },
    alternates: { canonical },
    openGraph: { title, description, url: canonical, siteName: siteConfig.name },
  };
}

/**
 * Public provenance for a minted certificate token (Bible §8
 * `/provenance/:tokenId`). Everything here is the §A13 public column: the
 * owner is "Private Collection", and there are no prices, buyer names,
 * transaction hashes or wallet addresses. Dates are year and month.
 */
export default async function ProvenancePage({ params }: { params: Promise<{ tokenId: string }> }) {
  const { tokenId } = await params;
  const record = await load(tokenId);
  if (!record) notFound();

  return (
    <div className="mx-auto max-w-2xl px-6 py-16">
      <p className="text-ink-muted text-label tracking-wider uppercase">Provenance · token #{record.tokenId}</p>
      <h1 className="text-display font-heading mt-3">{record.artworkTitle}</h1>
      <p className={`mt-2 text-sm ${record.revoked ? "text-red-700" : "text-green-700"}`}>{record.certificateStatus}</p>

      <dl className="mt-6 grid grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-ink-muted">Artist</dt>
          <dd className="font-medium">{record.artistName}</dd>
        </div>
        <div>
          <dt className="text-ink-muted">Current owner</dt>
          <dd>{record.currentOwner}</dd>
        </div>
        {record.medium && (
          <div>
            <dt className="text-ink-muted">Medium</dt>
            <dd>{record.medium}</dd>
          </div>
        )}
        {record.year && (
          <div>
            <dt className="text-ink-muted">Year</dt>
            <dd>{record.year}</dd>
          </div>
        )}
        {record.mintedWhen && (
          <div>
            <dt className="text-ink-muted">Minted</dt>
            <dd>{record.mintedWhen}</dd>
          </div>
        )}
      </dl>

      {record.artworkImage && (
        <div className="relative mt-8 aspect-[4/3] overflow-hidden rounded-lg bg-neutral-100">
          <Image
            src={record.artworkImage}
            alt={record.artworkTitle}
            fill
            className="object-contain"
            sizes="(min-width: 768px) 640px, 100vw"
          />
        </div>
      )}

      <section className="mt-12">
        <h2 className="text-section font-heading">History</h2>
        {record.events.length === 0 ? (
          <p className="text-ink-muted mt-3 text-sm">No provenance events are recorded yet.</p>
        ) : (
          <ol className="mt-4 space-y-3 border-l-2 border-neutral-200 pl-6">
            {record.events.map((ev) => (
              <li key={ev.id} className="relative">
                <span className="absolute -left-[1.9rem] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-neutral-400" />
                <p className="text-sm font-medium">{ev.title}</p>
                <p className="text-ink-muted text-xs">
                  <time dateTime={ev.yearMonth}>{ev.when}</time>
                  {ev.onChain ? " · recorded on-chain" : ""}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <p className="text-ink-muted mt-12 text-sm">
        Ownership details, prices and transaction records are private.{" "}
        <Link href={record.verifyPath} className="underline">
          Verify the certificate
        </Link>
      </p>
    </div>
  );
}
