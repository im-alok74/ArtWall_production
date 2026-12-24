import { ImageResponse } from "next/og";

import type { ShareCard } from "@/features/share/cards";

export const shareCardSize = { width: 1200, height: 630 };

/**
 * The one layout every share card uses (the artist and exhibition cards have
 * the same look inline): an image on the left when there is one, the text on
 * the right. Everything shown comes from a ShareCard, never from a raw row.
 */
export function renderShareCard(card: ShareCard) {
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
        {card.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={card.imageUrl} alt="" width={630} height={630} style={{ objectFit: "cover" }} />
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
            {card.eyebrow}
          </div>
          <div style={{ fontSize: 60, fontWeight: 700, marginTop: 24, lineHeight: 1.1 }}>{card.title}</div>
          {card.lines.map((line) => (
            <div key={line} style={{ fontSize: 30, marginTop: 20, opacity: 0.8 }}>
              {line}
            </div>
          ))}
        </div>
      </div>
    ),
    shareCardSize
  );
}
