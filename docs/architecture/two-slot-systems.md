# Two slot systems: how bookings and WallOS slots should join (write-up, not built)

Status: proposal. No code or data changes with this note. It answers one
question from the end-to-end journey test of 2026-12-28: a work that an artist
booked, paid for and that staff took live never shows on the public page of
the slot it hangs on, and `/walls` lists no venues even though the seed creates
one. Both come from the same root: the app has two slot tables that are only
loosely tied together.

Bible rules this touches: Locked Rules 21, 22 and 23 (a slot may be empty, the
slot QR identifies the slot, the artwork-to-slot mapping lives on an
exhibition or placement record), Rules 31 to 33 (the venue hierarchy, slot is
commercial inventory), and Database Invariants 1, 12, 13 and 15.

## 1. The two systems

### The booking grid (`pw_*`, the Ric Platter wall)

The original physical-wall product. A flat grid with rows and columns.

| Table | What it holds |
| --- | --- |
| `pw_grid_config` | One grid (rows x columns). |
| `pw_slots` | One cell of the grid: label (A1 to D7), size, type, `state` (available, reserved, booked, live and so on). |
| `pw_size_catalog`, `pw_slot_types` | The price of a cell: base price by size times a type multiplier. |
| `pw_bookings`, `pw_booking_slots` | A booking and the cells it covers. `pw_booking_slots.slot_id` points at `pw_slots.id`, and `artwork_id` says which work hangs in that cell. |
| `pw_checkins`, `pw_install_windows`, `pw_payments`, `pw_invoices` | The rest of the booking lifecycle. |

Written by: the booking flow (`features/physical-wall/actions/booking.ts`,
`reserveBooking`), payments, ops (`actions/ops.ts`, `verifyAndGoLive` sets
`pw_slots.state = 'live'` and `artworks.physicalStatus = 'live'`), the grid
editor (`actions/grid.ts`), expiry and refunds. The seed script
`apps/web/scripts/seed-physical-wall.mjs` creates the 28-cell grid.

Read by: the booking page (`/physical-wall/book`), the artist's bookings, the
admin console, the chain outbox. On-chain slot and exhibition ids are derived
from the `pw_slots` id (`features/blockchain/wall-chain.ts`, `slotIdFor`).

### The WallOS hierarchy (Bible Rule 31)

Added in migration 0050 as a parallel structure, deliberately not a
replacement.

| Table | What it holds |
| --- | --- |
| `organizations` > `venues` > `buildings` > `floors` > `rooms_zones` > `walls` | The venue tree. `venues.listed` decides whether a venue shows on `/walls`. |
| `slots` (Drizzle name `wallosSlots`) | The leaf. Label, `status` (active, paused, decommissioned, from 0120), `price_paise` and `period_days` (0086). |
| `exhibitions.wall_slot_id` | Which slot a physical exhibition is on. One live show per slot (0094). |
| `virtual_wall_placements.slot_id` | Which work is placed on a slot of the virtual wall. |
| `pw_qr_tokens` with `subject_type = 'slot'` | The permanent slot QR. Its `subject_id` is a `slots.id`. |

Written by: the admin WallOS editor (`features/wallos/actions.ts`), venue
owners and Wall Managers (`features/venue/actions.ts`,
`features/wallos/wall-manager/actions.ts`), the exhibition review flow
(`features/exhibitions/review.ts` sets `wall_slot_id` when a show is
scheduled), and the demo seeds (`seed-demo.mjs`, `seed-virtual-wall.mjs`).

Read by: the slot QR (`/q/<token>` then `/wall/[slotId]`, through
`getSlotPublicView` in `features/wallos/slot-qr.ts`), the wall search
`/walls` (`searchWalls`), the venue dashboard, the virtual wall.

### The bridge that exists today

Migration 0050 added two nullable pointers, one each way:
`pw_slots.wallos_slot_id` and `slots.pw_slot_id` (both unique where set). It
backfilled them for every `pw_slots` row that existed when it ran.

The bridge is used in three places: the "By venue" slot picker on the booking
page (`listBookableWallosHierarchy`, inner join on the bridge), the slot status
triggers from 0120 and 0132 (a paused or decommissioned WallOS slot refuses new
bookings, and a slot with an unfinished booking cannot be paused), and the
admin link form (`createWallosSlot` with `pwSlotId`).

## 2. The mismatch

1. **The bridge is empty on a fresh database.** Migration 0050 backfills only
   rows that exist when it runs. On a fresh database (CI, the laptop demo, any
   new environment) `pw_slots` is empty at that point, and the seed adds the 28
   cells afterwards with no `wallos_slot_id`. The grid editor in `grid.ts`
   also inserts new cells unlinked. The code already says so in the comment
   above `listBookableWallosHierarchy`.

2. **Go-live writes only to the grid side.** `verifyAndGoLive` marks the cell
   and the artwork live, but writes nothing the WallOS side reads: no
   `exhibitions` row, no `wall_slot_id`, no placement. `getSlotPublicView`
   looks only for a published exhibition with `wall_slot_id = slotId`. So even
   when the bridge is set, a booked and live work never appears on
   `/wall/<slot>`, and a visitor who scans the slot QR is told the slot is
   free. That breaks the chain the Bible asks for, QR to slot to current
   exhibition to current artwork (Rule 22, Invariant 13).

3. **The slot QRs and the bookings point at different slots.** The demo seed
   prints slot QRs for its own WallOS slots (Amber Cafe, A1 to A3), which
   have no `pw_slot_id`. The artist books grid cell A1 of the Ric Platter
   grid. Same label, different rows, no link. In the journey test this read
   as "I booked A1 and A1's page is empty".

4. **`/walls` is empty for a different reason.** `searchWalls` shows only
   venues with `listed = true` and at least one wall. Both venues on a fresh
   database have `listed = false`: `venue_default` from 0050 predates the
   column, and the demo seed's Amber Cafe insert leaves it at the default.
   None of their slots has a `price_paise` either, so even when listed they
   would show no price and no free slot. And a venue's WallOS slot that has no
   grid cell behind it cannot be booked at all, because a booking only takes
   `pw_slots` ids.

5. **Two prices.** A grid cell is priced from the size catalog and type
   multiplier. A WallOS slot carries its own `price_paise`. `/walls` shows the
   second, the booking charges the first. Nothing keeps them equal.

## 3. Options

### Option A: complete the bridge and read through it

Make every grid cell have a WallOS slot, and have the slot page also look for
a live booking through the bridge.

- A migration backfills a `slots` row for every unlinked `pw_slots` row (the
  same statement 0050 ran), and a trigger on `pw_slots` insert does the same
  for new cells, under the wall that belongs to the grid. After that
  `pw_slots.wallos_slot_id` can be `not null`.
- `getSlotPublicView` gains a second lookup: `slots` to `pw_slots` (bridge) to
  `pw_booking_slots` to the booking, where the cell is `live` and the booking
  is paid, then the artwork. A published exhibition on the slot still wins.
- Seeds set `listed = true` and a price on the demo venue, and link the demo
  slot QRs to grid cells (or print QRs for the grid's own WallOS slots).

Good: small, no change to the booking or payment code, on-chain ids unchanged.
Bad: the slot page now has two sources for "what is on this slot", which Rule
23 and Invariant 13 say should be one record. Invariant 1 (one live show per
slot) is enforced for exhibitions by 0094 but not across a booking and an
exhibition on the same slot. The two prices stay separate.

### Option B: go-live writes the exhibition record (recommended)

Keep both tables, complete the bridge as in Option A, and make the booking
lifecycle write the record the WallOS side already reads.

- Same bridge backfill, insert trigger and `not null` as Option A.
- `verifyAndGoLive`, in its existing transaction, creates (or reuses) a
  physical `exhibitions` row for the booking: `kind = 'physical'`,
  `wall_slot_id` from the cell's bridge, `status = 'published'`, dates from
  the booking, and an `exhibition_artworks` row for the work. A new nullable
  `exhibitions.pw_booking_id` ties the two together so a retry is idempotent.
  The gate is already checked just above (`canExhibit`, Rules 17 to 19), so
  this adds no new eligibility rule.
- Ending, cancelling or refunding the booking, and rotating the work, move that
  exhibition out of `published` in the same transaction that frees the cell.
- A walk-in piece with no artwork record stays a plain wall rental with no
  exhibition, as decided on 2026-12-11.
- `/wall/[slotId]`, `/q`, the venue dashboard's live count and the demand
  signal on scan then work with no change, because they already read
  `exhibitions.wall_slot_id`.
- `/walls` gets its own small fix: seeds list the demo venue with a price, and
  the wall search counts a slot as bookable only when it has a grid cell
  behind it, so an artist is never sent to a slot they cannot book.

Good: one record maps an artwork to a slot (Rule 23, Invariant 13). The 0094
unique index then also stops a booking and a curated show from both being live
on one slot (Invariant 1). Every reader of the WallOS side starts working at
once. Booking, pricing and chain code keep their ids.
Bad: a second write path into `exhibitions`, so the end, cancel, refund and
rotation paths must all close it, with DB tests for each. Auto-created
exhibitions will show on `/exhibitions` unless that list filters them, which
needs a product call (they are real shows on a real wall, so showing them is
probably right). The two prices still need a rule: the simplest is that a
linked slot's `price_paise` is written from the grid price and not edited by
hand.

### Option C: one slot table

Retire `pw_slots` as a separate table. Grid position (`row_index`,
`col_index`), size and type move onto `slots`, `pw_booking_slots.slot_id`
points at `slots.id`, and the grid becomes one way of drawing a wall's slots.

Good: one slot, one id, one price, no bridge to keep in step.
Bad: by far the largest change. Every booking, check-in, payment, refund,
invoice and grid query changes (0050 counted 23 call sites in
`features/physical-wall/` alone, and there are more now), plus live data
migration of existing bookings. On-chain slot and exhibition ids are hashes of
the `pw_slots` id, so the old ids would have to be kept as a legacy column to
keep matching what is already on chain. Not worth it before launch.

## 4. Recommendation

Option B, in two steps that can ship separately:

1. Complete the bridge: backfill migration, insert trigger on `pw_slots`,
   `not null` on `wallos_slot_id`, and seed fixes (demo venue listed and
   priced, slot QRs pointing at slots that have grid cells). This alone makes
   the "By venue" picker and the 0120 status guards cover every cell, and is
   a prerequisite for anything else.
2. Go-live writes the exhibition record, and every path that ends a booking
   closes it, with DB tests that book, go live, scan the slot QR and see the
   work, then end the booking and see the slot free again.

Option A is a fallback if step 2 has to wait, but it adds a second source of
truth that would later have to be removed. Option C is for later, if WallOS
becomes the main product and the Ric Platter grid becomes just one venue.

Open questions for a person to decide:

- Should exhibitions created by a booking show on `/exhibitions`?
- Which price wins for a linked slot: the grid price (catalog x type) or the
  Wall Manager's `price_paise`?
- On production, does every existing `pw_slots` row already have
  `wallos_slot_id`? That needs a read-only check before step 1's `not null`.
