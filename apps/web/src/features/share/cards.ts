/**
 * What goes on the share cards (opengraph-image.tsx) for wall slots, virtual
 * buildings and collections. Rule 36: every major public entity is
 * shareable. Rule 40 / §126: a share card never carries private information.
 *
 * Kept apart from the image files so the "what is allowed on the card" rule
 * is plain data a unit test can check. Each function takes the public loader's
 * output and copies only the fields named here: no prices, no owner or buyer,
 * no booking details, no contact details.
 */

export interface ShareCard {
  eyebrow: string;
  title: string;
  lines: string[];
  imageUrl: string | null;
}

interface SlotViewInput {
  slotLabel: string;
  wallName: string;
  venueName: string;
  city: string | null;
  exhibition: { title: string } | null;
  artworks: { imageUrl: string | null }[];
}

/**
 * A physical wall slot. Slot, wall, venue and city; the show on it now, if
 * there is one. No artist names: the card is about the place, and a booking's
 * people are not part of it.
 */
export function wallSlotCard(view: SlotViewInput): ShareCard & { exhibitionTitle: string | null } {
  const place = [view.venueName, view.city].filter(Boolean).join(" · ");
  return {
    eyebrow: "Wall · ArtWall",
    title: `${view.wallName}, slot ${view.slotLabel}`,
    lines: [place, view.exhibition ? `Now showing: ${view.exhibition.title}` : "Free for a new show"].filter(Boolean),
    exhibitionTitle: view.exhibition?.title ?? null,
    imageUrl: view.exhibition ? (view.artworks.find((w) => w.imageUrl)?.imageUrl ?? null) : null,
  };
}

interface VirtualBuildingInput {
  name: string;
  floors: {
    walls: {
      slots: { artwork: { imageUrl: string | null; artistName: string | null } | null }[];
    }[];
  }[];
}

/**
 * A virtual building. Its name, how many works hang in it, and the artists
 * (only those the loader names, which is published profiles only, §A13).
 */
export function virtualBuildingCard(building: VirtualBuildingInput): ShareCard {
  type Hung = NonNullable<VirtualBuildingInput["floors"][number]["walls"][number]["slots"][number]["artwork"]>;
  const works = building.floors
    .flatMap((f) => f.walls.flatMap((w) => w.slots.map((s) => s.artwork)))
    .filter((a): a is Hung => a !== null);
  const artists = [...new Set(works.map((w) => w.artistName).filter((n): n is string => Boolean(n)))];
  const shown = artists.slice(0, 3).join(", ");
  const more = artists.length > 3 ? ` and ${artists.length - 3} more` : "";
  return {
    eyebrow: "Virtual exhibition · ArtWall",
    title: building.name,
    lines: [
      works.length === 0 ? "Walk through the virtual wall" : `${works.length} ${works.length === 1 ? "work" : "works"} on the walls`,
      ...(shown ? [`${shown}${more}`] : []),
    ],
    imageUrl: works.find((w) => w.imageUrl)?.imageUrl ?? null,
  };
}

interface CollectionInput {
  title: string;
  type: string;
  curator: { displayName: string } | null;
  artworks: { imageUrl: string | null }[];
}

/** A public collection. Title, who curated it (curators only), and a work count. Never prices. */
export function collectionCard(collection: CollectionInput): ShareCard {
  const n = collection.artworks.length;
  const kind = collection.type === "CURATOR" ? "Curated collection" : collection.type === "ARTIST" ? "Artist series" : "Collection";
  return {
    eyebrow: `${kind} · ArtWall`,
    title: collection.title,
    lines: [
      ...(collection.type === "CURATOR" && collection.curator ? [`Curated by ${collection.curator.displayName}`] : []),
      `${n} ${n === 1 ? "artwork" : "artworks"}`,
    ],
    imageUrl: collection.artworks.find((a) => a.imageUrl)?.imageUrl ?? null,
  };
}
