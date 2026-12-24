import { ImageResponse } from "next/og";

import { getPublicCuratorProfile } from "@/features/curators/public-profile";

export const alt = "A curator on ArtWall";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Share card for a public curator page (rule 36). Name, a collection count and
 * a cover from one of their published collections. Rule 40: nothing private,
 * the loader reads no contact details at all.
 */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const curator = await getPublicCuratorProfile((await params).slug);
  if (!curator) return new Response("Not found", { status: 404 });

  const cover = curator.collections.find((c) => c.coverImageUrl)?.coverImageUrl ?? null;
  const n = curator.collections.length;
  const line = n > 0 ? `${n} curated ${n === 1 ? "collection" : "collections"}` : "Curator on ArtWall";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background: "#14110f",
          color: "#f5efe6",
        }}
      >
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" width={630} height={630} style={{ objectFit: "cover" }} />
        )}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            padding: 64,
          }}
        >
          <div
            style={{
              fontSize: 24,
              letterSpacing: 4,
              textTransform: "uppercase",
              color: "#e0703a",
            }}
          >
            Curator · ArtWall
          </div>
          <div style={{ fontSize: 60, fontWeight: 700, marginTop: 24, lineHeight: 1.1 }}>{curator.displayName}</div>
          <div style={{ fontSize: 30, marginTop: 24, opacity: 0.8 }}>{line}</div>
        </div>
      </div>
    ),
    size
  );
}
