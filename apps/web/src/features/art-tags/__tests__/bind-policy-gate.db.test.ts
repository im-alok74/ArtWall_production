import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { bindTagToArtwork, createTag } from "@/features/art-tags/actions";

/**
 * Binding goes through the PolicyEngine's canBind gate (rules 2, 12, 13, 15):
 * a blocked work cannot take a tag, only the owner binds, and a replacement
 * tag on an already bound work is allowed.
 */

afterAll(purgeTestData);

const lastDecision = (artworkId: string) =>
  q<{ allowed: boolean; reasons: string[] }>(
    `select allowed, reasons from policy_decisions where gate = 'canBind' and subject_id = $1 order by decided_at desc limit 1`,
    [artworkId]
  );

async function qrTag(artworkId?: string) {
  const created = await createTag({ tagType: "qr", tagUid: tid("qr"), artworkId });
  if (!created.ok) throw new Error(created.error);
  return created.data;
}

describe("canBind on the tag bind actions", () => {
  it("binds the owner's work with no exhibition or chain record, and logs the decision", async () => {
    const owner = await makeUser();
    const artworkId = await makeArtwork(owner.id);
    actAs(owner);
    const tag = await qrTag();
    expect((await bindTagToArtwork(tag, artworkId)).ok).toBe(true);
    expect(await lastDecision(artworkId)).toEqual([{ allowed: true, reasons: [] }]);
  });

  it("allows a replacement tag on a work that is already bound (rule 15)", async () => {
    const owner = await makeUser();
    const artworkId = await makeArtwork(owner.id);
    actAs(owner);
    await qrTag(artworkId);
    const replacement = await qrTag();
    expect((await bindTagToArtwork(replacement, artworkId)).ok).toBe(true);
    expect(await q(`select count(*)::int as n from art_tags where artwork_id = $1 and binding_status = 'bound'`, [artworkId])).toEqual([{ n: 2 }]);
  });

  it("refuses a blocked work, at bind and at create, and binds again once the block is lifted", async () => {
    const owner = await makeUser();
    const admin = await makeUser("admin");
    const artworkId = await makeArtwork(owner.id);
    const blockId = tid("abk");
    await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [blockId, artworkId, admin.id]);
    actAs(owner);
    const tag = await qrTag();

    expect(await bindTagToArtwork(tag, artworkId)).toMatchObject({ ok: false, error: expect.stringContaining("blocked") });
    expect(await lastDecision(artworkId)).toEqual([{ allowed: false, reasons: ["ARTWORK_BLOCKED"] }]);
    expect(await createTag({ tagType: "qr", tagUid: tid("qr"), artworkId })).toMatchObject({ ok: false, error: expect.stringContaining("blocked") });
    expect(await q(`select 1 from art_tags where artwork_id = $1`, [artworkId])).toHaveLength(0);

    await q(`update artwork_blocks set lifted_at = now(), lifted_by = $2 where id = $1`, [blockId, admin.id]);
    expect((await bindTagToArtwork(tag, artworkId)).ok).toBe(true);
  });

  it("refuses someone else's work as not found, and logs NOT_OWNER", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const artworkId = await makeArtwork(owner.id);
    actAs(stranger);
    const tag = await qrTag();
    expect(await bindTagToArtwork(tag, artworkId)).toEqual({ ok: false, error: "Artwork not found" });
    expect(await lastDecision(artworkId)).toEqual([{ allowed: false, reasons: ["NOT_OWNER"] }]);
    expect(await createTag({ tagType: "qr", tagUid: tid("qr"), artworkId })).toEqual({ ok: false, error: "Artwork not found" });
  });
});
