import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q, tid, verifyIdentity } from "@/test/fixtures";
import { loadHeroWorks } from "@/features/home/hero-data";
import { featureOnHomepage, listHomepageFeatures, unfeatureFromHomepage } from "@/features/physical-wall/actions/homepage-features";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeTestData);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

/**
 * An artist account. Fixture users sit on example.test, which the hero treats
 * as a sample account, so a "real" artist gets an ordinary address.
 */
async function artist(opts: { verified?: boolean; sample?: boolean; published?: boolean } = {}) {
  const user = await makeUser();
  if (!opts.sample) await q(`update "user" set email = $2 where id = $1`, [user.id, `${user.id}@studio.in`]);
  if (opts.verified ?? true) await verifyIdentity(user.id);
  await makeProfile(user.id, { published: opts.published ?? true });
  return user;
}

/** A published, public, available work with a Cloudinary image. */
async function listedWork(ownerId: string) {
  const id = await makeArtwork(ownerId, { imagePublicId: tid("img") });
  await q(`update artworks set lifecycle_status = 'published' where id = $1`, [id]);
  return id;
}

const heroIds = async () => (await loadHeroWorks(500)).map((w) => w.id);
const featuredIds = async () => (await q<{ artwork_id: string }>(`select artwork_id from homepage_features`)).map((r) => r.artwork_id);

async function contentAdmin() {
  const admin = await makeUser("admin");
  await grantTestAdminRole(admin.id, "content_admin");
  return admin;
}

beforeEach(async () => {
  // Only this suite writes picks; start each test with none of ours.
  await q(`delete from homepage_features where artwork_id like 'betest\\_%'`);
});

describe("homepage hero query", () => {
  it("with nothing featured, shows only safe works and never the raw newest listings", async () => {
    const good = await listedWork((await artist()).id);

    const owner = await artist();
    const draft = await listedWork(owner.id);
    await q(`update artworks set lifecycle_status = 'draft' where id = $1`, [draft]);
    const hidden = await listedWork(owner.id);
    await q(`update artworks set "isPublic" = false where id = $1`, [hidden]);
    const sold = await listedWork(owner.id);
    await q(`update artworks set status = 'sold' where id = $1`, [sold]);
    const noImage = await listedWork(owner.id);
    await q(`update artworks set "imageUrl" = null where id = $1`, [noImage]);
    const placeholder = await listedWork(owner.id);
    await q(`update artworks set "imageUrl" = 'https://img.test/x.jpg' where id = $1`, [placeholder]);
    const blocked = await listedWork(owner.id);
    await q(`insert into artwork_blocks (id, artwork_id, reason) values ($1, $2, 'test block')`, [tid("abk"), blocked]);

    // Uploaded last, so a newest-first hero would lead with these.
    const unverified = await listedWork((await artist({ verified: false })).id);
    const sample = await listedWork((await artist({ sample: true })).id);
    const unpublishedProfile = await listedWork((await artist({ published: false })).id);

    const shown = await heroIds();
    expect(shown).toContain(good);
    for (const id of [draft, hidden, sold, noImage, placeholder, blocked, unverified, sample, unpublishedProfile]) {
      expect(shown).not.toContain(id);
    }
  });

  it("once a work is featured, the hero shows featured works only", async () => {
    const admin = await contentAdmin();
    const owner = await artist();
    const first = await listedWork(owner.id);
    const second = await listedWork(owner.id);
    const notPicked = await listedWork(owner.id);

    actAs(admin);
    data(await featureOnHomepage({ artworkId: first, justification: "strong opening image" }));
    data(await featureOnHomepage({ artworkId: second, justification: "second slide pick" }));

    // Most recent pick first, and nothing that was not picked.
    expect(await heroIds()).toEqual([second, first]);

    // A pick that stops passing the rule drops out on its own, and the list says why.
    await q(`insert into artwork_blocks (id, artwork_id, reason) values ($1, $2, 'test block')`, [tid("abk"), first]);
    expect(await heroIds()).toEqual([second]);
    const listed = await listHomepageFeatures();
    expect(listed.find((f) => f.artworkId === first)?.hiddenBecause).toMatch(/blocked/);
    expect(listed.find((f) => f.artworkId === second)?.hiddenBecause).toBeNull();

    // With no showable pick left, the hero falls back to the safe set again.
    data(await unfeatureFromHomepage(second, "rotating the hero"));
    expect(await heroIds()).toContain(notPicked);
  });
});

describe("featuring a work", () => {
  it("is for content admins only", async () => {
    const work = await listedWork((await artist()).id);
    for (const who of [await makeUser(), await makeUser("admin")]) {
      actAs(who);
      expect((await featureOnHomepage({ artworkId: work, justification: "looks great here" })).ok).toBe(false);
    }
    expect(await featuredIds()).not.toContain(work);
    actAs(await makeUser());
    expect(await listHomepageFeatures()).toEqual([]);
  });

  it("refuses a work the hero would never show, and says why", async () => {
    actAs(await contentAdmin());
    const draft = await listedWork((await artist()).id);
    await q(`update artworks set lifecycle_status = 'draft' where id = $1`, [draft]);
    expect(errorOf(await featureOnHomepage({ artworkId: draft, justification: "looks great here" }))).toMatch(/draft or private/);
    const unverified = await listedWork((await artist({ verified: false })).id);
    expect(errorOf(await featureOnHomepage({ artworkId: unverified, justification: "looks great here" }))).toMatch(/not verified/);
    const sample = await listedWork((await artist({ sample: true })).id);
    expect(errorOf(await featureOnHomepage({ artworkId: sample, justification: "looks great here" }))).toMatch(/sample or test/);
    expect(errorOf(await featureOnHomepage({ artworkId: tid("missing"), justification: "looks great here" }))).toMatch(/not found/);
    expect(await featuredIds()).not.toContain(draft);
  });

  it("needs a justification, is audited, and cannot be doubled", async () => {
    const admin = await contentAdmin();
    actAs(admin);
    const work = await listedWork((await artist()).id);
    expect((await featureOnHomepage({ artworkId: work, justification: "abc" })).ok).toBe(false);
    data(await featureOnHomepage({ artworkId: work, justification: "editor's pick for December" }));
    expect(errorOf(await featureOnHomepage({ artworkId: work, justification: "editor's pick again" }))).toMatch(/already featured/);
    expect(await q(`select featured_by from homepage_features where artwork_id = $1`, [work])).toEqual([{ featured_by: admin.id }]);

    expect((await unfeatureFromHomepage(work, "")).ok).toBe(false);
    data(await unfeatureFromHomepage(work, "end of the month"));
    expect(errorOf(await unfeatureFromHomepage(work, "end of the month"))).toMatch(/not featured/);

    const audit = await q<{ action: string; justification: string }>(
      `select action, justification from pw_audit_log where subject_id = $1 order by id`,
      [work]
    );
    expect(audit).toEqual([
      { action: "artwork.homepage_feature", justification: "editor's pick for December" },
      { action: "artwork.homepage_unfeature", justification: "end of the month" },
    ]);
  });
});
