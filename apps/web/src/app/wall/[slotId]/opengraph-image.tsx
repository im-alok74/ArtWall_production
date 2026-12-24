import { getSlotPublicView } from "@/features/wallos/slot-qr";
import { renderShareCard, shareCardSize } from "@/features/share/card-image";
import { wallSlotCard } from "@/features/share/cards";

export const alt = "A wall on ArtWall";
export const size = shareCardSize;
export const contentType = "image/png";

/** Share card for a public wall slot (rule 36). Place and current show only (rule 40). */
export default async function Image({ params }: { params: Promise<{ slotId: string }> }) {
  const view = await getSlotPublicView((await params).slotId);
  if (!view) return new Response("Not found", { status: 404 });
  return renderShareCard(wallSlotCard(view));
}
