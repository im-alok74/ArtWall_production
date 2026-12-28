import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { closeDb, q } from "./db";
import { qrToken, sunMessage, tagCryptoConfigured } from "./tag-crypto";

/**
 * Bible rule 37: a physical scan leads a buyer to the artwork page. A verified
 * NFC tap, a QR art tag and the wall QR page each link to /artwork/<id> for a
 * public listed work; a tag bound to a private work shows the same page as an
 * unbound tag, with no link (FE-2.11).
 *
 * Rows are written straight to the e2e database (setup only; every assertion
 * is on the page). Needs the app's NTAG424_MASTER_KEY_KMS_REF and
 * QR_SIGNING_ED25519_SEED in this process too, to build real tag payloads;
 * skipped without them.
 */

test.skip(!tagCryptoConfigured(), "NTAG424_MASTER_KEY_KMS_REF and QR_SIGNING_ED25519_SEED are needed to build tag payloads");

const run = randomBytes(4).toString("hex");
const id = (prefix: string) => `e2e_${prefix}_${run}_${randomBytes(3).toString("hex")}`;
const artistId = id("user");
const created = { artworks: [] as string[], tags: [] as string[] };

async function work(isPublic: boolean): Promise<string> {
  const artworkId = id("art");
  await q(
    `insert into artworks (id, "userId", title, price_paise, "isPublic", medium)
     values ($1, $2, $3, 250000, $4, 'Oil')`,
    [artworkId, artistId, `Scan test ${artworkId.slice(-6)}`, isPublic]
  );
  created.artworks.push(artworkId);
  return artworkId;
}

async function tag(row: { type: "nfc" | "qr"; uid: string; artworkId: string | null; keyReference?: string }) {
  const tagId = id("tag");
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, key_reference, binding_status, bound_at)
     values ($1, $2, $3, $4, $5, $6, case when $4::text is null then null else now() end)`,
    [tagId, row.type, row.uid, row.artworkId, row.keyReference ?? null, row.artworkId ? "bound" : "provisioned"]
  );
  created.tags.push(tagId);
  return tagId;
}

test.beforeAll(async () => {
  await q(
    `insert into "user" (id, name, email, role, "emailVerified", identity_verified)
     values ($1, 'E2E Scan Artist', $2, 'artist', true, true)`,
    [artistId, `${artistId}@artwall.test`]
  );
  await q(
    `insert into artist_profiles ("userId", handle, "displayName", published) values ($1, $2, 'E2E Scan Artist', true)`,
    [artistId, artistId.replace(/_/g, "-")]
  );
});

test.afterAll(async () => {
  // Best effort: scan rows and blocks cascade from the tag and the work.
  await q(`delete from art_tags where id = any($1::text[])`, [created.tags]).catch(() => {});
  await q(`delete from artworks where id = any($1::text[])`, [created.artworks]).catch(() => {});
  await q(`delete from artist_profiles where "userId" = $1`, [artistId]).catch(() => {});
  await q(`delete from "user" where id = $1`, [artistId]).catch(() => {});
  await closeDb();
});

const viewLink = (artworkId: string) => `a[href="/artwork/${artworkId}"]`;

test("a verified NFC tap of a public listed work links to its artwork page", async ({ page }) => {
  const artworkId = await work(true);
  const uidHex = `04${randomBytes(6).toString("hex")}`;
  const keyReference = `kmsref_${randomBytes(12).toString("base64url")}`;
  await tag({ type: "nfc", uid: uidHex, artworkId, keyReference });

  const sun = sunMessage(keyReference, uidHex, 1);
  await page.goto(`/tag/${uidHex}?picc_data=${sun.piccData}&cmac=${sun.cmac}`);
  await expect(page.getByText("NFC tag verified")).toBeVisible();
  const link = page.locator(viewLink(artworkId));
  await expect(link).toHaveText(/View (and buy|this work)/);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/artwork/${artworkId}$`));
});

test("a QR art tag scan of a public listed work links to its artwork page", async ({ page }) => {
  const artworkId = await work(true);
  const tagId = id("tag");
  const token = qrToken(tagId, artworkId);
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, binding_status, bound_at) values ($1, 'qr', $2, $3, 'bound', now())`,
    [tagId, token, artworkId]
  );
  created.tags.push(tagId);

  await page.goto(`/tag/${token}`);
  await expect(page.getByText("QR tag verified")).toBeVisible();
  await expect(page.locator(viewLink(artworkId))).toHaveText(/View (and buy|this work)/);
});

test("the wall QR page links to the artwork page and does not call a never-hung work archived", async ({ page }) => {
  const artworkId = await work(true);
  await page.goto(`/physical-wall/a/${artworkId}`);
  await expect(page.locator(viewLink(artworkId))).toHaveText(/View (and buy|this work)/);
  await expect(page.getByText("Not on a wall right now")).toBeVisible();
  await expect(page.getByText("No longer on the wall")).toHaveCount(0);
});

test("a tag bound to a private work reads like an unbound tag, with no link", async ({ page }) => {
  const privateWork = await work(false);
  const boundId = id("tag");
  const bound = qrToken(boundId, privateWork);
  const unboundId = id("tag");
  const unbound = qrToken(unboundId, "");
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, binding_status, bound_at) values ($1, 'qr', $2, $3, 'bound', now())`,
    [boundId, bound, privateWork]
  );
  await q(`insert into art_tags (id, tag_type, tag_uid, binding_status) values ($1, 'qr', $2, 'provisioned')`, [
    unboundId,
    unbound,
  ]);
  created.tags.push(boundId, unboundId);

  await page.goto(`/tag/${unbound}`);
  const unboundText = await page.locator("main").innerText();

  await page.goto(`/tag/${bound}`);
  await expect(page.getByRole("heading", { name: "Tag scanned" })).toBeVisible();
  await expect(page.locator(`main a[href^="/artwork/"]`)).toHaveCount(0);
  expect(await page.locator("main").innerText()).toBe(unboundText);
});
