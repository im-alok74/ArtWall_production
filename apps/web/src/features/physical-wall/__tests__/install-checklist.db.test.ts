import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeBooking, makeSlots, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { verifyAndGoLive } from "@/features/physical-wall/actions/ops";
import { mintQrToken } from "@/features/physical-wall/qr";

/**
 * F14/F15: staff tick every item and press "Verify and go live". Reported on
 * 2026-12-28: that failed with "4 items left" until Save was pressed first,
 * because go-live only read the stored list. The go-live form now sends its
 * ticks and the server saves them before it checks.
 */
const bookings: string[] = [];
const tokens: string[] = [];

afterAll(async () => {
  await q(`delete from pw_qr_tokens where token = any($1::text[]) or subject_id = any($2::text[])`, [
    tokens,
    bookings,
  ]);
  await purgeTestData();
});

const ITEMS = [
  { key: "frame", label: "Frame intact", reason: "r" },
  { key: "hang", label: "Hung level", reason: "r" },
  { key: "light", label: "Lighting set", reason: "r" },
  { key: "label", label: "Label placed", reason: "r" },
];

/** A received walk-in work (no artwork record, so only the checklist gates it). */
async function receivedWalkIn() {
  const artist = await makeUser("artist");
  const [slot] = await makeSlots(1);
  const bk = await makeBooking(artist.id, [slot], { status: "paid" });
  bookings.push(bk);
  await q(`update pw_slots set state = 'received' where id = $1`, [slot]);
  await q(
    `insert into pw_agreements (id, booking_id, artist_id, terms_version, terms_hash, body, total_amount_paise, signed_name)
     values ($1, $2, $3, 'v1', 'h', 'b', 11800, 'T')`,
    [tid("agr"), bk, artist.id]
  );
  const checkin = tid("chk");
  await q(`insert into pw_checkins (id, booking_id, slot_id, checklist) values ($1, $2, $3, $4::jsonb)`, [
    checkin,
    bk,
    slot,
    JSON.stringify({ items: ITEMS, completed: [] }),
  ]);
  const token = mintQrToken();
  tokens.push(token);
  await q(`insert into pw_qr_tokens (token, subject_type, subject_id) values ($1, 'booking', $2)`, [token, bk]);
  actAs(await makeUser("staff"));
  return { slot, bk, token, checkin };
}

/** The install panel's go-live form, with the ticks on screen. */
function goLiveForm(token: string, slot: string, ticked?: string[]) {
  const f = new FormData();
  f.set("token", token);
  f.set("slotId", slot);
  if (ticked) {
    f.set("ticksIncluded", "1");
    for (const key of ticked) f.append("completed", key);
  }
  return f;
}

const stored = async (checkin: string) =>
  (await q<{ checklist: { completed: string[] }; status: string }>(`select checklist, status from pw_checkins where id = $1`, [checkin]))[0];

describe("install checklist and go-live (F14/F15)", () => {
  it("ticking all four and pressing go-live works without a Save first", async () => {
    const { slot, token, checkin } = await receivedWalkIn();

    const r = await verifyAndGoLive({ status: "idle" } as never, goLiveForm(token, slot, ITEMS.map((i) => i.key)));

    expect(r).toMatchObject({ status: "ok" });
    const row = await stored(checkin);
    expect([...row.checklist.completed].sort()).toEqual(ITEMS.map((i) => i.key).sort());
    expect(row.status).toBe("verified");
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "live" }]);
  });

  it("an incomplete set is refused, names what is left, and keeps the ticks", async () => {
    const { slot, token, checkin } = await receivedWalkIn();

    const r = await verifyAndGoLive({ status: "idle" } as never, goLiveForm(token, slot, ["frame", "hang", "light"]));

    expect(r.status).toBe("error");
    expect((r as { message: string }).message).toMatch(/1 item\(s\) left: Label placed/);
    expect((await stored(checkin)).checklist.completed).toEqual(["frame", "hang", "light"]);
    expect(await q(`select state from pw_slots where id = $1`, [slot])).toEqual([{ state: "received" }]);
  });

  it("keys that are not on the checklist do not count", async () => {
    const { slot, token, checkin } = await receivedWalkIn();

    const r = await verifyAndGoLive({ status: "idle" } as never, goLiveForm(token, slot, ["a", "b", "c", "d"]));

    expect(r.status).toBe("error");
    expect((r as { message: string }).message).toMatch(/4 item\(s\) left/);
    expect((await stored(checkin)).checklist.completed).toEqual([]);
  });

  it("a form that sends no ticks still goes by the stored list", async () => {
    const { slot, token, checkin } = await receivedWalkIn();
    await q(`update pw_checkins set checklist = $2::jsonb where id = $1`, [
      checkin,
      JSON.stringify({ items: ITEMS, completed: ITEMS.map((i) => i.key) }),
    ]);

    expect((await verifyAndGoLive({ status: "idle" } as never, goLiveForm(token, slot))).status).toBe("ok");
  });
});
