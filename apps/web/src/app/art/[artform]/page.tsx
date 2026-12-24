import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { siteConfig } from "@/config/site";
import { artFormCopy, artFormFromSlug, artFormPath } from "@/features/marketplace/art-forms";
import { cachedDiscover } from "@/features/marketplace/catalog-page";
import { formatINR } from "@/features/physical-wall/money";

// Same query and cache as /discover (PERF-2.06), under its own key. The key
// space here is small (eight forms times a cursor), so a longer window is fine.
const loadPage = cachedDiscover("art-form", 900);

export async function generateMetadata({ params }: { params: Promise<{ artform: string }> }): Promise<Metadata> {
  const form = artFormFromSlug((await params).artform);
  if (!form) return { title: "Not found", robots: { index: false, follow: false } };
  const { title, description } = artFormCopy(form);
  // Always the bare lowercase path: /art/Painting and ?cursor= pages point here.
  const canonical = artFormPath(form);
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { title, description, url: canonical, siteName: siteConfig.name },
  };
}

export default async function ArtFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ artform: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const form = artFormFromSlug((await params).artform);
  if (!form) notFound();
  const { cursor: rawCursor } = await searchParams;
  const cursor = typeof rawCursor === "string" ? rawCursor.slice(0, 4096) : undefined;

  const { items, nextCursor, failed } = await loadPage({ category: form, sort: "recent", cursor });
  const { label, description } = artFormCopy(form);
  const path = artFormPath(form);

  return (
    <div className="mx-auto max-w-7xl px-6 py-12">
      <p className="text-signal text-eyebrow">Art forms</p>
      <h1 className="text-display font-heading mt-3">{label}</h1>
      <p className="text-ink-muted mt-3 max-w-2xl">{description}</p>
      <p className="mt-4 text-sm">
        <Link href={`/discover?category=${form}`} className="underline underline-offset-4">
          Filter {label.toLowerCase()} by price, medium and certification
        </Link>
      </p>

      {items.length === 0 ? (
        <p className="text-ink-muted mt-16 text-center">
          {failed
            ? "The catalogue could not be loaded just now. Please try again."
            : `No ${label.toLowerCase()} is listed right now. New work arrives every week.`}
        </p>
      ) : (
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => (
            <Link key={item.id} href={`/artwork/${item.id}`} className="group block overflow-hidden rounded-lg">
              <div className="bg-band relative aspect-[4/3]">
                {item.imageUrl ? (
                  <Image
                    src={item.imageUrl}
                    alt={item.title}
                    fill
                    className="object-cover transition-transform group-hover:scale-105"
                    sizes="(min-width:1280px) 25vw, (min-width:1024px) 33vw, (min-width:640px) 50vw, 100vw"
                  />
                ) : (
                  <div className="text-ink-muted flex h-full items-center justify-center text-sm">No image</div>
                )}
              </div>
              <div className="mt-3 wrap-anywhere">
                <h2 className="text-sm font-medium group-hover:underline">{item.title}</h2>
                <p className="text-ink-muted text-xs">{item.artistName}</p>
                <div className="mt-1 flex items-center gap-2 text-xs">
                  {item.medium && <span className="text-ink-muted">{item.medium}</span>}
                  {item.pricePaise != null && <span className="font-medium">{formatINR(item.pricePaise)}</span>}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {(nextCursor || cursor) && (
        <nav aria-label="Pagination" className="mt-12 flex flex-wrap items-center justify-center gap-4 text-sm">
          {cursor && (
            <Link href={path} className="border-hairline inline-block rounded-md border px-4 py-2">
              ← First page
            </Link>
          )}
          {nextCursor && (
            <Link
              href={`${path}?${new URLSearchParams({ cursor: nextCursor })}`}
              className="border-hairline inline-block rounded-md border px-4 py-2"
            >
              More {label.toLowerCase()} →
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
