import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { actAs, type TestUser } from "@/test/db-setup";
import { makeAdmin, makeBooking, makeSlots, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

vi.mock("@/features/physical-wall/razorpay", async (orig) => ({
  ...(await orig<object>()),
  fetchOrder: vi.fn(async (id: string) => ({ id, amount: 0, currency: "INR", status: "created", amount_paid: 0 })),
  createRefund: vi.fn(async (paymentId: string, amount: number) => ({ id: `rfnd_${crypto.randomUUID()}`, payment_id: paymentId, amount })),
  findRefund: vi.fn(async () => null),
}));

import { forceRelease } from "@/features/physical-wall/actions/admin-slots";
import {
  setRefundPolicy,
  updateSettings,
  upsertAddon,
  upsertSize,
  upsertSlotType,
} from "@/features/physical-wall/actions/catalogs";
import { generateInvoice } from "@/features/physical-wall/actions/invoice";
import { addLedgerEntry, exportLedgerCsv } from "@/features/physical-wall/actions/ledger";
import { markBookingPaid } from "@/features/physical-wall/actions/payment";
import type { ActionState } from "@/features/physical-wall/action-state";
import { settleFromWebhook } from "@/features/physical-wall/settlement";

/**
 * Bible §24/§61: money and pricing on the physical wall belong to the Finance
 * admin team (bookings to Operations as well), not to every admin. Each action
 * below is called by the team that owns it (allowed) and by every other admin
 * team, plus a plain admin with no team role (refused, nothing written).
 * Super Admin keeps access to everything.
 */

const NOT_FINANCE = [
  "operations_admin",
  "analytics_admin",
  "content_admin",
  "support_admin",
  "blockchain_admin",
  "venue_admin",
] as const;
const NOT_BOOKING_DESK = NOT_FINANCE.filter((role) => role !== "operations_admin");

const IDLE = { status: "idle" } as never;
const admins = new Map<string, TestUser>();
let plainAdmin: TestUser;

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [key, value] of Object.entries(fields)) f.set(key, value);
  return f;
}

function expectRefused(state: ActionState) {
  expect(state.status).toBe("error");
  if (state.status === "error") expect(state.message).toMatch(/admin role/);
}

/** Every refused caller: each non-owning team, then an admin with no team role. */
function refusedCallers(roles: readonly string[]): TestUser[] {
  return [...roles.map((role) => admins.get(role)!), plainAdmin];
}

const count = async (text: string, params: unknown[]) =>
  Number((await q<{ n: string }>(`select count(*)::text as n from (${text}) t`, params))[0].n);

async function paidBooking() {
  const artist = await makeUser();
  const bk = await makeBooking(artist.id, await makeSlots(1), { totalPaise: 11800, orderId: tid("order") });
  const paymentId = tid("pay");
  await settleFromWebhook({ bookingId: bk, eventId: paymentId, paymentId, orderId: null, amountPaise: 11800 });
  return bk;
}

beforeAll(async () => {
  for (const role of [...NOT_FINANCE, "finance_admin", "super_admin"]) admins.set(role, await makeAdmin(role));
  plainAdmin = await makeUser("admin");
});

afterAll(purgeTestData);

describe("ledger (Finance only)", () => {
  it("addLedgerEntry: Finance and Super Admin write, every other admin team is refused and writes nothing", async () => {
    const entry = (note: string) =>
      form({ type: "expense", category: "ops", amount: "250", note, entryDate: "2027-01-05" });

    for (const caller of refusedCallers(NOT_FINANCE)) {
      const note = tid("note");
      actAs(caller);
      expectRefused(await addLedgerEntry(IDLE, entry(note)));
      expect(await count(`select 1 from pw_ledger where note = $1`, [note])).toBe(0);
    }

    for (const role of ["finance_admin", "super_admin"]) {
      const note = tid("note");
      actAs(admins.get(role)!);
      expect((await addLedgerEntry(IDLE, entry(note))).status).toBe("ok");
      expect(await count(`select 1 from pw_ledger where note = $1 and created_by = $2`, [note, admins.get(role)!.id])).toBe(1);
    }
  });

  it("exportLedgerCsv: Finance only", async () => {
    for (const caller of refusedCallers(NOT_FINANCE)) {
      actAs(caller);
      expect((await exportLedgerCsv("2027-01")).ok).toBe(false);
    }
    actAs(admins.get("finance_admin")!);
    expect((await exportLedgerCsv("2027-01")).ok).toBe(true);
  });
});

describe("recording payments and invoices (Finance only)", () => {
  it("markBookingPaid: other teams leave the booking held with no payment or ledger row", async () => {
    const artist = await makeUser();
    const bk = await makeBooking(artist.id, await makeSlots(1));
    const pay = form({ bookingId: bk, method: "upi", note: "UPI ref 4471" });

    for (const caller of refusedCallers(NOT_FINANCE)) {
      actAs(caller);
      expectRefused(await markBookingPaid(IDLE, pay));
    }
    expect((await q<{ status: string }>(`select status from pw_bookings where id = $1`, [bk]))[0].status).toBe("held");
    expect(await count(`select 1 from pw_payments where booking_id = $1`, [bk])).toBe(0);
    expect(await count(`select 1 from pw_ledger where booking_id = $1`, [bk])).toBe(0);

    actAs(admins.get("finance_admin")!);
    expect((await markBookingPaid(IDLE, pay)).status).toBe("ok");
    expect((await q<{ status: string }>(`select status from pw_bookings where id = $1`, [bk]))[0].status).toBe("paid");
  });

  it("markBookingPaid: Super Admin still can", async () => {
    const artist = await makeUser();
    const bk = await makeBooking(artist.id, await makeSlots(1));
    actAs(admins.get("super_admin")!);
    expect((await markBookingPaid(IDLE, form({ bookingId: bk, method: "cash", note: "cash at venue" }))).status).toBe("ok");
  });

  it("generateInvoice: other teams create no invoice", async () => {
    const bk = await paidBooking();
    for (const caller of refusedCallers(NOT_FINANCE)) {
      actAs(caller);
      expectRefused(await generateInvoice(IDLE, form({ bookingId: bk })));
    }
    expect(await count(`select 1 from pw_invoices where booking_id = $1`, [bk])).toBe(0);

    actAs(admins.get("finance_admin")!);
    expect((await generateInvoice(IDLE, form({ bookingId: bk }))).status).toBe("ok");
    expect(await count(`select 1 from pw_invoices where booking_id = $1`, [bk])).toBe(1);
  });
});

describe("force-release (Operations or Finance)", () => {
  async function heldOnOneSlot() {
    const artist = await makeUser();
    const [slot] = await makeSlots(1);
    const bk = await makeBooking(artist.id, [slot]);
    return { slot, bk };
  }
  const release = (slotId: string) => form({ slotId, reason: "venue closed for repairs", confirm: "release" });
  const states = async (slot: string, bk: string) => ({
    slot: (await q<{ state: string }>(`select state from pw_slots where id = $1`, [slot]))[0].state,
    booking: (await q<{ status: string }>(`select status from pw_bookings where id = $1`, [bk]))[0].status,
  });

  it("other teams leave the slot reserved and the booking held", async () => {
    const { slot, bk } = await heldOnOneSlot();
    for (const caller of refusedCallers(NOT_BOOKING_DESK)) {
      actAs(caller);
      expectRefused(await forceRelease(IDLE, release(slot)));
    }
    expect(await states(slot, bk)).toEqual({ slot: "reserved", booking: "held" });
  });

  it.each(["operations_admin", "finance_admin"])("%s can release", async (role) => {
    const { slot, bk } = await heldOnOneSlot();
    actAs(admins.get(role)!);
    expect((await forceRelease(IDLE, release(slot))).status).toBe("ok");
    expect(await states(slot, bk)).toEqual({ slot: "available", booking: "cancelled" });
  });
});

describe("pricing catalogs (Finance only)", () => {
  it("upsertSize / upsertSlotType / upsertAddon: other teams create no row, Finance does", async () => {
    const sizeId = tid("size");
    const typeId = tid("type");
    const addonId = tid("addon");
    const size = form({ id: sizeId, name: "Test size", wCm: "60", hCm: "90", weightKg: "8", basePrice: "1500", active: "true" });
    const type = form({ id: typeId, label: "Test type", multiplier: "1.2", active: "true" });
    const addon = form({ id: addonId, label: "Test add-on", price: "99", appliesTo: "artist", category: "general", active: "true" });

    try {
      for (const caller of refusedCallers(NOT_FINANCE)) {
        actAs(caller);
        expectRefused(await upsertSize(IDLE, size));
        expectRefused(await upsertSlotType(IDLE, type));
        expectRefused(await upsertAddon(IDLE, addon));
      }
      expect(await count(`select 1 from pw_size_catalog where id = $1`, [sizeId])).toBe(0);
      expect(await count(`select 1 from pw_slot_types where id = $1`, [typeId])).toBe(0);
      expect(await count(`select 1 from pw_addon_catalog where id = $1`, [addonId])).toBe(0);

      actAs(admins.get("finance_admin")!);
      expect((await upsertSize(IDLE, size)).status).toBe("ok");
      expect((await upsertSlotType(IDLE, type)).status).toBe("ok");
      expect((await upsertAddon(IDLE, addon)).status).toBe("ok");
      expect(await count(`select 1 from pw_size_catalog where id = $1`, [sizeId])).toBe(1);
      expect(await count(`select 1 from pw_slot_types where id = $1`, [typeId])).toBe(1);
      expect(await count(`select 1 from pw_addon_catalog where id = $1`, [addonId])).toBe(1);
    } finally {
      // Catalog rows are not covered by purgeTestData; these were never used by a slot.
      await q(`delete from pw_size_catalog where id = $1`, [sizeId]);
      await q(`delete from pw_slot_types where id = $1`, [typeId]);
      await q(`delete from pw_addon_catalog where id = $1`, [addonId]);
    }
  });

  it("setRefundPolicy: other teams add no version; Finance adds one (same percentage, so nothing else changes)", async () => {
    const latest = async () =>
      (await q<{ version: number; percentage: number }>(
        `select version, percentage from pw_refund_policy order by version desc limit 1`
      ))[0];
    const before = await latest();
    const policy = form({ percentage: String(before.percentage), note: "team role check" });

    for (const caller of refusedCallers(NOT_FINANCE)) {
      actAs(caller);
      expectRefused(await setRefundPolicy(IDLE, policy));
    }
    expect((await latest()).version).toBe(before.version);

    actAs(admins.get("finance_admin")!);
    expect((await setRefundPolicy(IDLE, policy)).status).toBe("ok");
    const after = await latest();
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.percentage).toBe(before.percentage);
  });

  it("updateSettings: other teams leave settings untouched; Finance saves (re-submitting current values)", async () => {
    const read = async () =>
      (await q<{
        hold_minutes: number;
        buffer_days: number;
        gst_rate_bp: number;
        surge_enabled: boolean;
        surge_threshold_pct: number;
        surge_multiplier_bp: number;
        perk_discount_bp: number;
        perk_cost_bearer: string;
        updated_at: Date;
      }>(`select * from pw_settings where id = 1`))[0];
    const before = await read();
    const settings = form({
      holdMinutes: String(before.hold_minutes),
      bufferDays: String(before.buffer_days),
      gstRate: String(before.gst_rate_bp / 100),
      surgeEnabled: before.surge_enabled ? "true" : "false",
      surgeThresholdPct: String(before.surge_threshold_pct),
      surgeMultiplier: String(before.surge_multiplier_bp / 10_000),
      perkDiscount: String(before.perk_discount_bp / 100),
      perkCostBearer: before.perk_cost_bearer,
    });

    for (const caller of refusedCallers(NOT_FINANCE)) {
      actAs(caller);
      expectRefused(await updateSettings(IDLE, settings));
    }
    expect((await read()).updated_at).toEqual(before.updated_at);

    const finance = admins.get("finance_admin")!;
    actAs(finance);
    expect((await updateSettings(IDLE, settings)).status).toBe("ok");
    const after = await read();
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect({ ...after, updated_at: null }).toEqual({ ...before, updated_at: null });
  });
});
