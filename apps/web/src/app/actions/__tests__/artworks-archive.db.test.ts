import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q } from "@/test/fixtures";
import { archiveArtwork, unarchiveArtwork } from "@/app/actions/artworks";

beforeEach(() => actAs(null));
afterAll(purgeTestData);

describe("archiving a work (Control Center, Bible §19)", () => {
  it("takes it off the site, keeps the record, and brings it back as a private draft", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id, { pricePaise: 100_000 });
    await q(`update artworks set lifecycle_status = 'published' where id = $1`, [art]);

    actAs(owner);
    expect((await archiveArtwork(art)).ok).toBe(true);
    let [row] = await q<{ lifecycle_status: string; isPublic: boolean }>(`select lifecycle_status, "isPublic" from artworks where id = $1`, [art]);
    expect(row).toMatchObject({ lifecycle_status: "archived", isPublic: false });

    expect((await unarchiveArtwork(art)).ok).toBe(true);
    [row] = await q<{ lifecycle_status: string; isPublic: boolean }>(`select lifecycle_status, "isPublic" from artworks where id = $1`, [art]);
    expect(row).toMatchObject({ lifecycle_status: "draft", isPublic: false });
  });

  it("only the owner can archive", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    actAs(await makeUser());
    expect((await archiveArtwork(art)).ok).toBe(false);
    const [row] = await q<{ lifecycle_status: string }>(`select lifecycle_status from artworks where id = $1`, [art]);
    expect(row.lifecycle_status).not.toBe("archived");
  });
});
