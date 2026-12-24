import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { ArrowUpRight } from "lucide-react";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { siteConfig } from "@/config/site";
import { getPublishedArtistsInCity } from "@/lib/artist-profiles";
import { cityPath } from "@/lib/city-slug";

// Bible §8 /artists/:city. One read per request for metadata and the page.
const load = cache(getPublishedArtistsInCity);

export async function generateMetadata({ params }: { params: Promise<{ city: string }> }): Promise<Metadata> {
  const city = await load((await params).city);
  if (!city) return { title: "City not found", robots: { index: false, follow: false } };
  const title = `Artists in ${city.name}`;
  const description = `${city.artists.length} ${city.artists.length === 1 ? "artist" : "artists"} from ${city.name} on ArtWall. See their work and studios.`;
  const canonical = cityPath(city.slug);
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { title, description, url: canonical, siteName: siteConfig.name },
  };
}

export default async function ArtistsInCityPage({ params }: { params: Promise<{ city: string }> }) {
  const raw = (await params).city;
  const city = await load(raw);
  if (!city) notFound();
  // /artists/Bangalore and /artists/new%20delhi live at one address each.
  if (raw !== city.slug) permanentRedirect(cityPath(city.slug));

  return (
    <div className="px-5 pt-14 pb-16 sm:px-8 sm:pt-22 sm:pb-20 lg:px-16 lg:pt-30 lg:pb-24">
      <section className="max-w-page mx-auto">
        <p className="text-signal text-eyebrow">
          <Link href="/artists" className="hover:underline">
            ArtWall artists
          </Link>
        </p>
        <h1 className="font-heading text-display mt-7 max-w-[18ch] text-balance">Artists in {city.name}</h1>
        <p className="text-muted-foreground text-lead mt-5 max-w-2xl">
          {city.artists.length} {city.artists.length === 1 ? "artist lists" : "artists list"} {city.name} as home.
        </p>
        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {city.artists.map((artist) => (
            <Link
              key={artist.userId}
              href={`/artist/${artist.handle}`}
              className="group border-border bg-background hover:shadow-medium border p-6 transition-shadow"
            >
              <div className="flex items-center gap-4">
                <div className="bg-muted relative size-14 shrink-0 overflow-hidden rounded-full">
                  {artist.avatarUrl ? (
                    <Image src={artist.avatarUrl} alt="" fill className="object-cover" sizes="56px" />
                  ) : (
                    <span className="font-heading text-card text-muted-foreground flex h-full items-center justify-center">
                      {artist.displayName.slice(0, 1)}
                    </span>
                  )}
                </div>
                <div>
                  <h2 className="font-heading text-subsection">{artist.displayName}</h2>
                  <p className="text-muted-foreground mt-1 text-sm">{artist.discipline ?? "ArtWall artist"}</p>
                </div>
              </div>
              <span className="mt-6 flex w-fit items-center gap-2 text-sm font-medium">
                Visit profile{" "}
                <ArrowUpRight className="size-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
