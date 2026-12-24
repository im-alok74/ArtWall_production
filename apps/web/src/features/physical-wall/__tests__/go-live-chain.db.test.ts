import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeBooking, makeSlots, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { transitionSlot } from "@/features/physical-wall/actions/admin-slots";
import { verifyAndGoLive } from "@/features/physical-wall/actions/ops";
import { mintQrToken } from "@/features/physical-wall/qr";
import { enqueueChainWrite, pgOutboxStore } from "@/features/blockchain/outbox-store";
import { buildGoLiveWrites, exhibitionIdFor, exhibitionKey, slotIdFor } from "@/features/blockchain/wall-chain";

/**
 * The physical wall's chain record (§15/§119) against a real database:
 * the go-live hard gate, which booking an end applies to, and an end that
 * does not wait on a dead activation.
 */
const slotsMade: string[] = [];
const bookingsMade: string[] = [];
const tokens: string[] = [];

beforeEach(() => {
  vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
  vi.stubEnv("CHAIN_NFC_HASH_KEY", "k".repeat(32)); // the outbox is off without it (startup-check.ts)
});

afterAll(async () => {
  vi.unstubAllEnvs();
  const exIds = bookingsMade.flatMap((b) => slotsMade.map((s) => exhibitionIdFor(b, s)));
  await q(
    `delete from chain_outbox where payload->>'exhibitionId' = any($1::text[]) or payload->>'slotId' = any($2::text[])
       or payload->>'artworkId' like 'betest%'`,
    [exIds, slotsMade.map(slotIdFor)],
  );
  await q(`delete from pw_qr_tokens where token = any($1::text[]) or subject_id = any($2::text[])`, [tokens, bookingsMade]);
  await purgeTestData();
});

async function receivedBooking() {
  const artist = await makeUser("artist");
  const artworkId = await makeArtwork(artist.id);
  const [slot] = await makeSlots(1);
  slotsMade.push(slot);
  const bk = await makeBooking(artist.id, [slot], { status: "paid" });
  bookingsMade.push(bk);
  await q(`update pw_booking_slots set artwork_id = $3 where booking_id = $1 and slot_id = $2`, [bk, slot, artworkId]);
  // Go-live verifies the checklist on a received work and moves it straight to live.
  await q(`update pw_slots set state = 'received' where id = $1`, [slot]);
  await q(
    `insert into pw_agreements (id, booking_id, artist_id, terms_version, terms_hash, body, total_amount_paise, signed_name)
     values ($1, $2, $3, 'v1', 'h', 'b', 11800, 'T')`,
    [tid("agr"), bk, artist.id],
  );
  await q(`insert into pw_checkins (id, booking_id, slot_id, checklist) values ($1, $2, $3, $4::jsonb)`, [
    tid("chk"),
    bk,
    slot,
    JSON.stringify({ items: [{ key: "hang", label: "Hung level", reason: "r" }], completed: ["hang"] }),
  ]);
  const token = mintQrToken();
  tokens.push(token);
  await q(`insert into pw_qr_tokens (token, subject_type, subject_id) values ($1, 'booking', $2)`, [token, bk]);
  return { artist, artworkId, slot, bk, token };
}

/** Verified artist, a bound tag and a commitment confirmed on chain: everything but the scan at the wall. */
async function eligible(artworkId: string, artistId: string) {
  await q(`update "user" set identity_verified = true where id = $1`, [artistId]);
  const tag = tid("tag");
  await q(
    `insert into art_tags (id, tag_type, tag_uid, artwork_id, bound_by, binding_status, bound_at)
     values ($1, 'qr', $1, $2, $3, 'bound', now() - interval '2 days')`,
    [tag, artworkId, artistId],
  );
  const mint = tid("mint");
  await q(`insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status) values ($1, $2, $3, $1, 'pending')`, [mint, artworkId, artistId]);
  await q(`update mint_commitments set status = 'minted', token_id = '1', mint_tx_hash = '0xabc' where id = $1`, [mint]);
}

const outboxFor = (bk: string, slot: string) =>
  q<{ kind: string; status: string; depends_on: string[] | null }>(
    `select kind, status, depends_on from chain_outbox where payload->>'exhibitionId' = $1 order by created_at`,
    [exhibitionIdFor(bk, slot)],
  );

/** Queue a go-live's writes directly (as a passing go-live would) and mark them confirmed. */
async function onChain(bk: string, slot: string, artworkId: string, artistId: string) {
  const writes = buildGoLiveWrites({
    pwSlotId: slot, gridId: tid("grid"), widthCm: 60, heightCm: 90, bookingId: bk, bookingEndDate: "2027-01-16",
    artworkId, artistId, title: "Live work", royaltyBps: 400, nowS: Math.floor(Date.now() / 1000),
  });
  const query = (text: string, params: unknown[]) => q(text, params);
  for (const w of writes) await enqueueChainWrite(query, w);
  await q(`update chain_outbox set status = 'confirmed' where idempotency_key = any($1::text[])`, [writes.map((w) => w.idempotencyKey)]);
}

async function moveSlot(slot: string, to: string) {
  const [{ version }] = await q<{ version: number }>(`select version from pw_slots where id = $1`, [slot]);
  const f = new FormData();
  f.set("slotId", slot);
  f.set("to", to);
  f.set("version", String(version));
  return transitionSlot({ status: "idle" } as never, f);
}

describe("go-live and the chain (§15, §119)", () => {
  it("an artwork that fails the exhibition gate cannot go live, and nothing is queued", async () => {
    const { slot, bk, token, artworkId } = await receivedBooking(); // artist not verified, no tag bound, nothing anchored
    actAs(await makeUser("staff"));
    const f = new FormData();
    f.set("token", token);
    f.set("slotId", slot);
    const r = await verifyAndGoLive({ status: "idle" } as never, f);

    expect(r.status).toBe("error");
    expect((r as { message: string }).message).toMatch(/PHYSICAL_BINDING_NOT_VERIFIED/);
    expect((r as { message: string }).message).toMatch(/BLOCKCHAIN_NOT_ANCHORED/);
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "received" }]);
    expect(await outboxFor(bk, slot)).toEqual([]);
    expect(await q(`select 1 from chain_outbox where payload->>'artworkId' = $1`, [artworkId])).toEqual([]);
    // The refusal is on the policy log.
    expect(await q(`select 1 from policy_decisions where subject_id = $1 and gate = 'canActivateExhibition'`, [artworkId])).toHaveLength(1);
  });

  it("an eligible artwork still needs its own tag scanned at the wall before it goes live (§29/§86)", async () => {
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false"); // the gate, not the chain writes, is under test here
    const { artist, slot, bk, token, artworkId } = await receivedBooking();
    await eligible(artworkId, artist.id);
    const tag = await q<{ id: string }>(`select id from art_tags where artwork_id = $1`, [artworkId]);
    // A scan from before the work was received at the wall does not count.
    await q(`insert into art_tag_scans (id, tag_id, scanned_at) values ($1, $2, now() - interval '1 day')`, [tid("tscan"), tag[0].id]);

    actAs(await makeUser("staff"));
    const f = new FormData();
    f.set("token", token);
    f.set("slotId", slot);
    const refused = await verifyAndGoLive({ status: "idle" } as never, f);
    expect(refused.status).toBe("error");
    expect((refused as { message: string }).message).toMatch(/BINDING_SCAN_NOT_VERIFIED/);
    expect((refused as { message: string }).message).not.toMatch(/BLOCKCHAIN_NOT_ANCHORED|IDENTITY_NOT_VERIFIED|CHAIN_NOT_VERIFIED/);
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "received" }]);

    // Staff scan the work's tag at the wall; now it goes live, and the pass is logged.
    await q(`insert into art_tag_scans (id, tag_id) values ($1, $2)`, [tid("tscan"), tag[0].id]);
    const live = await verifyAndGoLive({ status: "idle" } as never, f);
    expect(live.status, JSON.stringify(live)).toBe("ok");
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "live" }]);
    expect(
      await q(
        `select allowed, reasons from policy_decisions where subject_id = $1 and gate = 'canActivateExhibition' order by decided_at desc limit 1`,
        [artworkId]
      )
    ).toEqual([{ allowed: true, reasons: [] }]);
    expect(bk).toBeTruthy();
  });

  it("a pending commitment is not a chain check: the work stays off the wall", async () => {
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false");
    const { artist, slot, token, artworkId } = await receivedBooking();
    await eligible(artworkId, artist.id);
    await q(`update mint_commitments set status = 'pending' where artwork_id = $1`, [artworkId]);
    const [tag] = await q<{ id: string }>(`select id from art_tags where artwork_id = $1`, [artworkId]);
    await q(`insert into art_tag_scans (id, tag_id) values ($1, $2)`, [tid("tscan"), tag.id]);

    actAs(await makeUser("staff"));
    const f = new FormData();
    f.set("token", token);
    f.set("slotId", slot);
    const r = await verifyAndGoLive({ status: "idle" } as never, f);
    expect(r.status).toBe("error");
    expect((r as { message: string }).message).toMatch(/CHAIN_NOT_VERIFIED/);
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "received" }]);
  });

  it("ending a live slot ends that booking's exhibition, not a newer booking's", async () => {
    const live = await receivedBooking();
    await q(`update pw_slots set state = 'live' where id = $1`, [live.slot]);
    await onChain(live.bk, live.slot, live.artworkId, live.artist.id);
    // The next tenant has already paid for the same slot.
    const next = await makeBooking(live.artist.id, [live.slot], { status: "paid", start: "2027-02-01" });
    bookingsMade.push(next);
    await q(`update pw_slots set state = 'live' where id = $1`, [live.slot]); // makeBooking set it to booked

    actAs(await makeUser("admin"));
    expect((await moveSlot(live.slot, "ended")).status).toBe("ok");

    expect((await outboxFor(live.bk, live.slot)).map((r) => r.kind)).toContain("exhibition_end");
    expect(await outboxFor(next, live.slot)).toEqual([]);
  });

  it("an end does not wait on a dead activation", async () => {
    const live = await receivedBooking();
    await q(`update pw_slots set state = 'live' where id = $1`, [live.slot]);
    await onChain(live.bk, live.slot, live.artworkId, live.artist.id);
    await q(`update chain_outbox set status = 'dead' where idempotency_key = $1`, [exhibitionKey("activate", live.bk, live.slot)]);

    actAs(await makeUser("admin"));
    expect((await moveSlot(live.slot, "ended")).status).toBe("ok");

    const end = (await outboxFor(live.bk, live.slot)).find((r) => r.kind === "exhibition_end")!;
    expect(end.depends_on).toEqual([exhibitionKey("schedule", live.bk, live.slot)]);
    const claimed = (await pgOutboxStore().claimDue(new Date("2099-01-01T00:00:00Z"), 500, ["exhibition_end"])).map((r) => r.idempotencyKey);
    await q(`update chain_outbox set claimed_at = null where kind = 'exhibition_end'`);
    expect(claimed).toContain(exhibitionKey("end", live.bk, live.slot));
  });
});
