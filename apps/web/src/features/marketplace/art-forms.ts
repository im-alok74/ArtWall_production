import { ARTWORK_CATEGORIES, categoryLabel, type ArtworkCategory } from "@/features/marketplace/categories";

/**
 * Landing pages per art form, /art/[artform] (Bible §8 `/art/:artform`).
 *
 * The art forms are exactly the marketplace categories an artist files a work
 * under, so a landing page and the discover category filter can never drift
 * apart. Anything else is a 404, not an empty page: an empty, indexable page
 * for every typo is what search engines call a soft 404.
 */

/** The category a URL segment names, or null. Case and surrounding space are forgiven. */
export function artFormFromSlug(slug: string): ArtworkCategory | null {
  let value: string;
  try {
    value = decodeURIComponent(slug);
  } catch {
    return null;
  }
  const normalised = value.trim().toLowerCase();
  return ARTWORK_CATEGORIES.find((c) => c === normalised) ?? null;
}

export const artFormPath = (c: ArtworkCategory) => `/art/${c}`;

/** Short, plain copy for each page's intro and meta description. */
const INTROS: Record<ArtworkCategory, string> = {
  painting: "Original paintings in oil, acrylic, watercolour and traditional Indian styles, straight from the artists who made them.",
  drawing: "Original drawings in ink, charcoal, pencil and pastel by contemporary Indian artists.",
  printmaking: "Screen prints, etchings, woodcuts and other original prints, each from the artist's own edition.",
  photography: "Photographic prints by Indian photographers, with edition details on every work.",
  sculpture: "Original sculpture in bronze, wood, stone, clay and found materials.",
  textile: "Textile art, tapestry and fibre work by contemporary makers and traditional craftspeople.",
  digital: "Digital artworks and prints by artists working with screens, code and software.",
  "mixed-media": "Works that combine media, collage and assemblage by contemporary Indian artists.",
};

export function artFormCopy(c: ArtworkCategory) {
  const label = categoryLabel(c);
  return {
    label,
    title: `${label} for sale`,
    description: INTROS[c],
  };
}
