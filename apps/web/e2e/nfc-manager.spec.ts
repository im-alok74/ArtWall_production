import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { closeDb, q } from "./db";

/**
 * The Blockchain Admin NFC manager in a real browser: an admin finds the test
 * tag by its artwork's title and sees its scans, failed ones included.
 *
 * Opt-in: needs an existing account that holds blockchain_admin (or
 * super_admin), given as E2E_NFC_ADMIN_EMAIL and E2E_NFC_ADMIN_PASSWORD. The
 * spec seeds one artwork of that account with one NFC tag and two scans, and
 * removes them afterwards. Never point it at production.
 */
const email = process.env.E2E_NFC_ADMIN_EMAIL ?? "";
const password = process.env.E2E_NFC_ADMIN_PASSWORD ?? "";
const run = randomBytes(4).toString("hex");
const artworkId = `e2e_art_${run}`;
const tagId = `e2e_tag_${run}`;
const title = `E2E NFC manager ${run}`;

test.skip(!email || !password, "set E2E_NFC_ADMIN_EMAIL and E2E_NFC_ADMIN_PASSWORD to run the NFC manager spec");

test.beforeAll(async () => {
  const [admin] = await q<{ id: string }>(`select id from "user" where email = $1`, [email]);
  if (!admin) throw new Error("E2E_NFC_ADMIN_EMAIL has no account");
  await q(`insert into artworks (id, "userId", title, "isPublic") values ($1, $2, $3, false)`, [artworkId, admin.id, title]);
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, bound_by, key_reference, binding_status, bound_at)
     values ($1, 'nfc', $2, $3, $4, 'kmsref_e2e', 'bound', now())`,
    [tagId, `04${randomBytes(6).toString("hex")}`, artworkId, admin.id],
  );
  await q(`insert into art_tag_scans (id, tag_id) values ($1, $2)`, [`e2e_scan_ok_${run}`, tagId]);
  await q(`insert into art_tag_scans (id, tag_id, verified, reason) values ($1, $2, false, 'bad_signature')`, [`e2e_scan_bad_${run}`, tagId]);
});

test.afterAll(async () => {
  await q(`delete from art_tags where id = $1`, [tagId]); // scans cascade
  await q(`delete from artworks where id = $1`, [artworkId]);
  await closeDb();
});

test("an admin finds the test tag by title and sees its scans", async ({ page }) => {
  await page.goto(`/sign-in?callbackUrl=${encodeURIComponent("/physical-wall/admin/console/blockchain-admin/nfc")}`);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/physical-wall\//);

  await page.goto("/physical-wall/admin/console/blockchain-admin/nfc");
  await page.getByRole("search").getByLabel("Search").fill(title);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("cell", { name: title })).toBeVisible();

  await page.getByRole("link", { name: tagId }).click();
  await expect(page.getByRole("heading", { name: `Tag ${tagId}` })).toBeVisible();
  await expect(page.getByText("Scan history (2)")).toBeVisible();
  await expect(page.getByRole("cell", { name: "bad signature" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "verified", exact: true })).toBeVisible();
  // Key material is never on the page.
  await expect(page.getByText("kmsref_e2e")).toHaveCount(0);
});
