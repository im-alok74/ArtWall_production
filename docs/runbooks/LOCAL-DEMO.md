# Laptop demo: every ArtWall flow on one machine

One command sets up a complete, private copy of ArtWall on your laptop: a
local database with sign-in, a local blockchain with all six contracts, and
one demo account per role. Nothing in it touches production, the real Base
Sepolia, Razorpay live keys, email, IPFS or Redis.

## What you need

| | |
|---|---|
| Docker Desktop | running. The demo starts only Postgres, Auth and the API gateway from Supabase, so it fits a 4 GB Docker VM. |
| Node 22 + pnpm | as for normal development; run `pnpm install` once. |
| Foundry (optional) | if `anvil` and `forge` are on your PATH they are used; otherwise the Foundry Docker image is pulled automatically. |
| A browser wallet (for minting) | MetaMask or Rabby, with a test account imported (below). |

## Commands

```bash
pnpm demo:up      # first time, and after pulling new migrations (safe to re-run)
pnpm demo:start   # use this for the demo: low-memory app on http://localhost:3000 plus the background jobs
pnpm demo:dev     # same, but with next dev and hot reload (needs a lot more memory)
pnpm demo:down    # stop everything, keep the data
pnpm demo:reset   # stop everything and wipe the demo data
```

`demo:up` does, in order: local Supabase (`supabase start -x realtime,storage-api,imgproxy,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor`),
all migrations, a local Anvil chain (chain id **31337**, 2-second blocks, state
kept in `.demo/`), `DeployAll.s.sol` (six contracts, addresses in
`contracts/deployments/31337.json`), `apps/web/.env.development.local`, and
the seed (22 accounts, 7 artworks covering the Bible's six paths, a WallOS
venue, exhibitions, orders, a 3D virtual building).

`demo:start` and `demo:dev` both run, every 15 to 60 seconds, the same cron
jobs the production scheduler runs: chain outbox (sends queued chain writes), chain
indexer (reads events back into provenance), Merkle anchoring, demand
aggregation and notifications.

### Where the demo settings live

`apps/web/.env.development.local` holds the demo settings. Under `demo:dev`
Next reads it and it overrides `apps/web/.env`; under `demo:start` the script
passes the same values to the build and the server as environment variables,
which also win over `.env`. It points the database and sign-in at the local Supabase, the
chain at Anvil, and blanks Pinata, Resend, Upstash and any non-test Razorpay
key. It also holds demo-only ArtTag keys (`NTAG424_MASTER_KEY_KMS_REF`,
`QR_SIGNING_ED25519_SEED`), generated on the first `demo:up` and kept after
that; `demo:start` refuses to run without them. **Cloudinary is not overridden**: artwork images you upload during the
demo go to the Cloudinary account in your `.env`. `pnpm demo:reset` deletes
the file; your own `.env` is never edited.

### Memory

Docker has 3.8 GB on the laptop this was written for, and `next dev`
(Turbopack) ran that laptop out of memory during sign-in tests ("os error
1450", "Allocation error: not enough memory"). Use `pnpm demo:start` for the
demo:

- The first run builds the app once with webpack, Node heap capped at 1.5 GB
  and one page-generation worker. It takes 2 to 3 minutes and peaked at about
  3 GB in a test on a Linux machine; on the Windows demo laptop it took about
  12 minutes, so build the day before. It needs the database, so Supabase
  starts first. Close the browser while it builds.
- After that it runs `next start`, which stayed at about 190 MB after loading
  the main pages. Later runs skip the build unless the code or the demo
  settings changed (`pnpm demo:start --rebuild` forces one).
- If the build still runs out of memory: `pnpm demo:down`, close other apps,
  then `pnpm demo:start --rebuild`. `DEMO_BUILD_HEAP_MB=2048` raises the cap
  if the machine has room; `DEMO_SERVE_HEAP_MB` sets the server's (default
  1024).
- Local Supabase already runs only the database, sign-in and its gateway
  (everything else is excluded with `-x`). If `supabase start` fails or Docker
  stops responding, close other containers (`docker ps`) and run
  `pnpm demo:up` again.
- `demo:start` has no hot reload: after pulling new code, stop it and run it
  again, and it rebuilds.

## Accounts

Every account and its password is in `SEED-CREDENTIALS.md` at the repo root
(gitignored, rewritten on every `demo:up`). The ones used below:

| Role | Email |
|---|---|
| Artist, identity verified (A4) | artist.a4@artwall.test |
| Artist, not verified (A0) | artist.a0@artwall.test |
| First-time buyer | buyer.first@artwall.test |
| Curator | curator@artwall.test |
| Wall Manager (Amber Cafe venue) | wall.manager@artwall.test |
| Super Admin | admin.super@artwall.test |
| Compliance / identity review | admin.super@artwall.test (Super Admin passes every role check) |
| Wall Network admin | admin.wallnetwork@artwall.test |
| Blockchain admin | admin.blockchain@artwall.test |

New sign-ups work too: email confirmation is off in the local Supabase.

### Test wallet (local chain only)

Import these Anvil development keys into a **separate** browser-wallet
profile. They are public, published by Foundry, and only hold value on this
local chain. Never send real funds to them.

| Use | Address | Private key |
|---|---|---|
| Artist wallet | 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 | 0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a |
| Buyer wallet | 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc | 0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba |

Add the network: RPC `http://127.0.0.1:8545`, chain id `31337`, currency ETH.
The app offers to switch the wallet to it.

## Walkthrough

Branch notes: steps marked *(branch X)* need that draft branch merged first.
Everything else works on `main`.

### 1. Visitor (signed out)

| Step | Route | What you show |
|---|---|---|
| Home | `/` | Rails driven by the demand engine (seeded signals) |
| Discover | `/discover` | Filters by category and price |
| Artists | `/artists`, then an artist | Public profile, artist level badge (A0-A4) |
| Artwork | `/artwork/<id>` from Discover | Separate trust badges: COA, blockchain, binding, exhibition. Price and owner follow the Bible's privacy masking |
| Verify a certificate | `/verify/<hash>` (link on the artwork page) | Provenance timeline; on-chain status for minted ones |
| Exhibitions | `/exhibitions`, then one | 3D view toggle |
| Virtual building | `/virtual` | Walk the seeded 3D building |
| Walls | `/walls` | Venues listed by Wall Managers |
| Wall page from a slot QR *(branch feat/slot-qr)* | scan the slot label, or `/q/<token>` | Redirects to `/wall/<slotId>`: venue, wall, the live exhibition and its works. Each scan counts as demand for those works |

### 2. Artist

Sign in as `artist.a4@artwall.test` (or sign up a new account and choose
"Artist" on `/welcome`).

| Step | Route | Click | Result |
|---|---|---|---|
| Profile | `/studio/onboarding`, `/studio/settings` | Edit, then Publish profile | Public at `/artist/<handle>` |
| Identity (KYC) *(branch feat/artist-kyc-submission)* | `/studio/settings` > Identity verification | Choose document, upload a photo, Send for review | Status "with our team for review"; appears in the admin identity queue (step 5) |
| Upload artwork | `/studio/artworks/new` | Image, title, price (Rs 500 to Rs 50,00,000), Public | Listed on `/discover`. Needs Cloudinary keys in `apps/web/.env`; without them the page says "Uploads aren't available right now" |
| Certificate | `/studio/certificates` | Pick the work, tier (COA-0 to COA-3), Issue | `/verify/<hash>` page, PDF download |
| Link wallet | `/studio/certificates` top panel | Connect the artist test wallet, sign the message | Wallet stored on the profile |
| Mint the certificate *(branch fix/mint-from-studio)* | same card | Prepare to mint on-chain, then Mint, approve in the wallet | **On-chain:** `ArtwallCOA` mints an ERC-721 to the artist wallet (tokenURI carries the metadata). Card shows "Anchored on Local test chain (Anvil)". The work now counts as blockchain anchored |
| Tag (QR) | `/studio/tags` | Create tag, bind to the work, print the QR | Scanning `/tag/<uid>` opens the artwork |
| Tag (NFC, no chip) | Scan links in `SEED-CREDENTIALS.md` | Open the seeded NFC tag's links in order | Each link is the message a real NTAG424 tap sends, so the scan verifies and opens the work. Each one works once (the tag refuses a read counter it has seen); re-run `pnpm demo:up` for fresh ones |
| Exhibition, online *(branch fix/studio-exhibition-kind-and-end)* | `/studio/exhibitions` | Kind: Online, add works, Publish | Public on `/exhibitions` |
| Exhibition, physical | same | Kind: On a physical wall, add works, Submit for venue review | There is no Publish button for a physical show: it goes live only through venue review and a wall slot *(branch feat/exhibition-review-queue)*. Submit checks every work is identity-verified, tag-bound and anchored (Bible rules 17-18); the card says what is missing. For the demo, `seed_art_path4` and `seed_art_path5` (artist.a4) pass. Then continue under Exhibition approval below |
| End exhibition *(same branch)* | same | End exhibition | Works come off display and can be sold again |
| Send a physical show for venue review *(branch feat/exhibition-review-queue)* | same | Kind: On a physical wall, add works, Submit for venue review | Status "submitted"; it waits in the admin Exhibitions queue (step 5). Withdraw is there until a reviewer picks it up. If a reviewer asks for changes, their note shows on the card and Resubmit sends it back |
| Orders | `/studio/orders` | Accept, Mark shipped | Buyer sees the update |

### 3. Buyer and the on-chain sale

Sign in as `buyer.first@artwall.test`.

| Step | Route | Click | Result |
|---|---|---|---|
| Seeded escrow order | `/orders` > the shipped order | Confirm delivery | Escrow released. **On-chain** within about 30 s: `ArtworkRegistry.registerArtwork` and `RevenueDistributor.recordSettlement` (plus `transferOwnership` if the buyer linked a wallet at `/orders/wallet`) |
| Watch it land | sign in as admin.blockchain, `/physical-wall/admin/console/blockchain-admin/chain` | refresh | Rows go pending -> submitted -> confirmed, with tx hashes |
| New purchase | `/artwork/<id>` > Add to cart > `/checkout` | Pay | Needs Razorpay **test** keys in `apps/web/.env`; without them checkout says payment is not switched on |
| Offer | artwork page > Make an offer | min 50% of ask | Artist sees it at `/offers` |
| Inquiry, like, follow | artwork page | | Artist inbox at `/studio/contacts` |

### 4. Venue, wall and physical wall

| Step | Who | Route | Result |
|---|---|---|---|
| Register a venue *(branch feat/venue-owner)* | any signed-in user (sign up a new one to show it fresh) | `/walls` > List your walls, or `/venue/register` | Business, venue, kind of place, city, plan (Basic free, Pro, Enterprise). They become the Venue Owner; the venue starts unlisted |
| Owner dashboard *(same branch)* | the new owner | `/venue/<id>` (from `/venue`) | Plan and counts, Add wall, Add slot per wall, what is live on each slot, and Your team: add a Wall Manager or Wall Consultant by email |
| Build the venue tree | admin.wallnetwork | `/physical-wall/admin/wallos` | Organization > venue > building > floor > room > wall > slot |
| Print a slot QR label *(branch feat/slot-qr)* | admin.wallnetwork | same page, a slot > QR label | Printable label for that slot; it never expires, so it stays on the wall between shows. The seeded slots already carry signed codes; their `/q/` links are under Scan links in `SEED-CREDENTIALS.md` |
| Grant a Wall Manager *(branch feat/wall-manager-grant)* | admin.wallnetwork | same page, pick a venue > Venue team | Grant by email; the manager gets that venue only |
| Run the venue | wall.manager | `/wall-manager` | Venue details, listing on `/walls`, wall sizes, slot prices |
| Book a wall slot | any artist | `/physical-wall/book` | Reserve, then pay at `/physical-wall/bookings` (or an admin marks it paid at `/physical-wall/admin/bookings`) |
| Sign and pick an install window | the artist | `/physical-wall/bookings` | Read and sign, Book this window, Show my code, Open my code (the QR page; its last path segment is the booking code) |
| Install and go live *(admins: branch fix/admin-takeover-staff-tools)* | admin / staff | `/physical-wall/ops` | Receive the work, tick the checklist, Save, paste the artist's booking code, Verify and go live. Without that branch an admin must click **View site** in the admin menu first, or the page redirects to `/physical-wall/admin` |
| 3D placement *(same branch for admins)* | admin.super | `/virtual/<id>` | Place an artwork on a virtual slot |

### 5. Admin

Sign in as `admin.super@artwall.test`: every admin page is open to the Super Admin.

| Page | Route | What you show |
|---|---|---|
| Overview | `/physical-wall/admin` | Grid, install queue, stuck refunds |
| Identity review | `/physical-wall/admin/identity` | View the document, Approve: the artist becomes identity verified |
| Curators | `/physical-wall/admin/curators` | Approve the curator application from `/curator/apply` |
| Exhibition approval *(branch feat/exhibition-review-queue)* | `/physical-wall/admin/exhibitions` | Review the submitted show (Approve, Ask for changes, Reject, with a note), then Schedule on a slot, Start installing, Publish. Publish checks every work again; two live shows on one slot are refused |
| Moderation | `/physical-wall/admin/moderation` | Hide UGC, block an artwork |
| Orders and payouts | `/physical-wall/admin/orders` | Mark delivered, refund, mark payout paid |
| Ledger, revenue, audit *(audit: branch fix/admin-audit-log-page)* | `/physical-wall/admin/ledger`, `/revenue`, `/audit` | Double-entry ledger, CSV export, every privileged action. On `main` the audit page fails to load; the branch fixes it |
| Roles | `/physical-wall/admin/roles` | Grant one of the 8 admin roles by email |
| Blockchain | `/physical-wall/admin/console/blockchain-admin` and `/chain` | Merkle roots, chain-write queue and retry, indexer cursor |

## Checked without the laptop (12 Dec)

The merged branches were run on a cloud machine with real sign-in (Supabase
Auth on its own, no Docker) and a seeded database, and every route and flow
was driven over HTTP: 191 checks passed. That covers every page for visitor,
artist, buyer, Wall Manager and Super Admin; sign-up and sign-in; KYC submit
and approve; certificate issue and prepare-for-mint; QR tag scan; online show
create, publish, end; the venue review path onto a slot and its QR; venue
owner registration, walls, slots and team; wall booking, offline payment,
agreement, install window, receive, checklist and go-live; cart, inquiry,
confirm delivery; curator apply and approve; moderation; role grants; and the
cron jobs. Not covered there, so still for the laptop: anything on the chain
(minting, sale settlement, the indexer), image uploads (Cloudinary keys),
checkout payment (Razorpay test keys) and how the pages look in a browser.

## Not in the demo yet

These are in the Bible but not built, so do not promise them in a demo:
WaaS plan billing (the plan is recorded at venue sign-up, nothing is charged),
contract pause switch in the admin and royalty editing with admin approval
(both being built in the contracts work), gallery commission on certificate
transfer, curator dashboard, logistics, and organic demand-triggered sales
(seeded data shows the effect).

Branch order: `feat/exhibition-review-queue` sits on
`fix/studio-exhibition-kind-and-end` (which sits on PR #30), and
`feat/slot-qr` sits on `feat/exhibition-review-queue`. `feat/venue-owner`
sits on `feat/wall-manager-grant`. Merge each base first. Two migrations
come with them: 0101 (mint, `fix/mint-from-studio`) and 0102 (venue owner).

## Troubleshooting

| Symptom | Fix |
|---|---|
| An admin opening `/physical-wall/ops`, `/wall-manager` or `/virtual/<id>` lands on the admin overview | Every admin account is sent to the admin panel until it picks "View site". Merge `fix/admin-takeover-staff-tools`, which lets admins reach those three work screens. Before that, open "View site" in the admin panel first. |
| `supabase start` fails | Docker running? Free memory, `pnpm demo:down`, retry. |
| Sign-in says invalid credentials | Re-run `pnpm demo:up` (it rewrites `SEED-CREDENTIALS.md`). |
| Sign-in says "Too many attempts" | The rate limiter, working. Wait the time it shows, or use another account; sign in once per role before presenting. |
| Every page is 500 under `demo:dev` | Out of memory. Close apps, delete `apps/web/.next`, and use `pnpm demo:start`. |
| Chain writes stay `pending` | `pnpm demo:start` (or `demo:dev`) must be running: it runs the jobs. Check `/physical-wall/admin/console/blockchain-admin/chain`. |
| Mint fails with "wrong network" | Switch the wallet to chain 31337. |
| Wallet says nonce too high after `demo:reset` | In the wallet, clear activity / reset the account. |
| Contracts changed (new commits) | `pnpm demo:reset` then `pnpm demo:up` redeploys. |
