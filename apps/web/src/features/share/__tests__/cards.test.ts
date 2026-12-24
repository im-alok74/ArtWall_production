import { describe, expect, it } from "vitest";

import { collectionCard, virtualBuildingCard, wallSlotCard } from "@/features/share/cards";

describe("share cards (rules 36 and 40)", () => {
  const slot = {
    slotLabel: "B2",
    wallName: "East wall",
    roomName: "Cafe",
    venueName: "Chai House",
    city: "Patna",
    exhibition: { id: "exh_1", title: "Monsoon", endDate: "2032-01-31" },
    artworks: [
      { id: "a1", title: "Rain", imageUrl: null, artistName: "Private Person" },
      { id: "a2", title: "Clouds", imageUrl: "https://img.test/clouds.jpg", artistName: "Another Person" },
    ],
  };

  it("a wall slot card shows the place and the current show, never people", () => {
    const card = wallSlotCard(slot);
    expect(card.title).toBe("East wall, slot B2");
    expect(card.lines).toEqual(["Chai House · Patna", "Now showing: Monsoon"]);
    expect(card.imageUrl).toBe("https://img.test/clouds.jpg");
    expect(JSON.stringify(card)).not.toMatch(/Person/);
  });

  it("an empty slot card says it is free and shows no image", () => {
    const card = wallSlotCard({ ...slot, city: null, exhibition: null, artworks: [] });
    expect(card.lines).toEqual(["Chai House", "Free for a new show"]);
    expect(card.imageUrl).toBeNull();
    expect(card.exhibitionTitle).toBeNull();
  });

  it("a virtual building card counts the works and names up to three artists", () => {
    const hung = (artistName: string | null, imageUrl: string | null = null) => ({ artwork: { imageUrl, artistName } });
    const card = virtualBuildingCard({
      name: "Riverside Gallery",
      floors: [
        { walls: [{ slots: [hung("Asha"), { artwork: null }, hung("Bilal", "https://img.test/b.jpg")] }] },
        { walls: [{ slots: [hung("Chitra"), hung("Asha"), hung("Dev"), hung(null)] }] },
      ],
    });
    expect(card.title).toBe("Riverside Gallery");
    expect(card.lines).toEqual(["6 works on the walls", "Asha, Bilal, Chitra and 1 more"]);
    expect(card.imageUrl).toBe("https://img.test/b.jpg");

    expect(virtualBuildingCard({ name: "Empty", floors: [] }).lines).toEqual(["Walk through the virtual wall"]);
  });

  it("a collection card has no prices and names the curator only on curated sets", () => {
    const artworks = [{ imageUrl: "https://img.test/x.jpg", pricePaise: 1234500 }];
    const curated = collectionCard({ title: "Paper", type: "CURATOR", curator: { displayName: "Meera" }, artworks });
    expect(curated.eyebrow).toBe("Curated collection · ArtWall");
    expect(curated.lines).toEqual(["Curated by Meera", "1 artwork"]);
    expect(JSON.stringify(curated)).not.toMatch(/12,345|1234500/);

    const buyer = collectionCard({ title: "Mine", type: "BUYER", curator: null, artworks: [] });
    expect(buyer).toEqual({ eyebrow: "Collection · ArtWall", title: "Mine", lines: ["0 artworks"], imageUrl: null });
  });
});
