import { getPublicCollection } from "@/features/collections/actions";
import { renderShareCard, shareCardSize } from "@/features/share/card-image";
import { collectionCard } from "@/features/share/cards";

export const alt = "A collection on ArtWall";
export const size = shareCardSize;
export const contentType = "image/png";

/**
 * Share card for a public collection (rule 36). Private collections 404 here
 * for a crawler, since getPublicCollection only shows them to their owner.
 * No prices on the card, even though the page lists them (rule 40).
 */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const collection = await getPublicCollection((await params).slug);
  if (!collection) return new Response("Not found", { status: 404 });
  return renderShareCard(collectionCard(collection));
}
