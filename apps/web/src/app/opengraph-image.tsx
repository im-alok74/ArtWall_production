import { ImageResponse } from "next/og";

import { siteConfig } from "@/config/site";

export const alt = "ArtWall: India's artists, on one wall";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * The site-wide share card. Pages with their own card (artist, artwork,
 * exhibition) keep it; every other page, the home page included, used to
 * share with no image at all, so a link pasted into WhatsApp or LinkedIn
 * showed only a line of text. Same palette as the artist card.
 */
export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          background: "#14110f",
          color: "#f5efe6",
        }}
      >
        <div style={{ fontSize: 30, letterSpacing: 12, textTransform: "uppercase" }}>
          {siteConfig.name}
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 26, letterSpacing: 4, textTransform: "uppercase", color: "#e0703a" }}>
            Original work, direct from the artist
          </div>
          <div style={{ fontSize: 76, fontWeight: 700, lineHeight: 1.08, marginTop: 24 }}>
            India&rsquo;s artists, on one wall.
          </div>
        </div>
        <div style={{ fontSize: 28, opacity: 0.75 }}>
          Every work carries its own provenance record.
        </div>
      </div>
    ),
    size
  );
}
