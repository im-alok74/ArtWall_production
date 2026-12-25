import { getVirtualBuilding } from "@/features/wallos/virtual-wall/actions";
import { renderShareCard, shareCardSize } from "@/features/share/card-image";
import { virtualBuildingCard } from "@/features/share/cards";

export const alt = "A virtual exhibition on ArtWall";
export const size = shareCardSize;
export const contentType = "image/png";

/** Share card for a virtual building (rule 36). Name, work count, published artists (rule 40). */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const building = await getVirtualBuilding((await params).id);
  if (!building) return new Response("Not found", { status: 404 });
  return renderShareCard(virtualBuildingCard(building));
}
