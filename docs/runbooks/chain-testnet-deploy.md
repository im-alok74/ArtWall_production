# Chain testnet deploy (Base Sepolia)

Deploy the six contracts to **Base Sepolia**, wire the web app to them, and prove
one sale reaches the chain through the outbox. Testnet only: no real money, but
follow the key rules anyway, because this is the rehearsal for mainnet.

Chain: Base (Phase 0 D-2; Polygon zkEVM was sunset 2026-07-03). Contracts:
`ArtworkRegistry`, `WallRegistry`, `ExhibitionManager`, `RevenueDistributor`,
`MerkleVerifier` (UUPS proxies) and `ArtwallCOA`.

## 0. Before you start

| Needed | Where it comes from |
|---|---|
| Code merged | `contracts/script/DeployAll.s.sol` (contracts PR) and the outbox + worker (web PR). Deploy from a checkout that has both. |
| Foundry | `forge`/`cast`, or Docker: `docker run --rm -v "<repo>/contracts:/work" -w /work --entrypoint forge ghcr.io/foundry-rs/foundry:latest ...` |
| RPC | `BASE_SEPOLIA_RPC_URL` from a provider account (not the public node). `chain.ts` falls back to a public endpoint, but do not deploy through it. |
| Explorer key | A Basescan/Etherscan API key for `--verify` (not verified here that your key tier covers Base Sepolia). |
| Test ETH | Base Sepolia faucet ETH for the deployer, about 0.05. |
| Staging web env | A Vercel **preview/staging** environment and a **non-production** database. Do not put these variables on production. |

**Database host check.** `apps/web/.env`'s `DATABASE_URL` has pointed at the
wrong Supabase project before (see `CLAUDE.md`). Before step 6, confirm the host
of `DATABASE_URL_UNPOOLED` is the staging project, never print the full string.

## 1. Keys and roles

Create five distinct addresses. Never reuse one across roles, never commit keys.

| Variable | Role | Notes |
|---|---|---|
| `DEPLOYER_PRIVATE_KEY` | Temporary admin that does the wiring | Throwaway; funded with test ETH; discard after step 4. |
| `FINAL_ADMIN_ADDRESS` | `DEFAULT_ADMIN_ROLE` + `PAUSER_ROLE` | A **Safe** on Base Sepolia, 2-of-3. For a quick rehearsal a plain address works, but do the Safe at least once before mainnet. |
| `OPERATOR_ADDRESS` | Application gateway: `OPERATOR_ROLE` (+ attestor) | Its private key becomes `CHAIN_OPERATOR_PRIVATE_KEY` in the web env. |
| `ANCHOR_ADDRESS` | Daily Merkle-root cron | Holds `ANCHOR_ROLE` only. |
| `MINT_SIGNER_ADDRESS` | `ArtwallCOA` voucher signer | Can be the existing signer. |

The operator can be a raw key (testnet only) or an AWS KMS key (required on mainnet;
the worker refuses a raw key on chain 8453). KMS setup, once:

1. Create a KMS key in `ap-south-1`: key spec **ECC_SECG_P256K1**, usage **Sign and verify**.
2. Give the web runtime's IAM role only `kms:Sign` and `kms:GetPublicKey` on that key.
3. Set `CHAIN_OPERATOR_KMS_KEY_ID` (key id or ARN) and `AWS_REGION` in the web env, with the
   usual AWS credentials for that role. When it is set it wins over `CHAIN_OPERATOR_PRIVATE_KEY`.
4. The operator address is derived from the key: `aws kms get-public-key` returns a DER public key;
   take its last 64 bytes (X||Y), keccak256 them, keep the last 20 bytes. The app derives it the
   same way (`addressFromSpki`). Put that address in `OPERATOR_ADDRESS` **before** the deploy so it
   gets the role; the worker fails with a "does not recover" error if the key is the wrong spec.

## 2. Dry run (no broadcast)

```powershell
cd contracts
$env:DEPLOYER_PRIVATE_KEY = "<throwaway key>"
$env:FINAL_ADMIN_ADDRESS  = "<safe>"
$env:OPERATOR_ADDRESS     = "<operator>"
$env:ANCHOR_ADDRESS       = "<anchor>"
$env:MINT_SIGNER_ADDRESS  = "<signer>"
forge script script/DeployAll.s.sol --rpc-url $env:BASE_SEPOLIA_RPC_URL -vvv
```

Expect "Script ran successfully" and the six contract names. The script has a
built-in smoke check (roles, wiring, nothing paused); it reverts if any of it is
wrong, so a dry run that passes is meaningful.

## 3. Deploy

```powershell
forge script script/DeployAll.s.sol --rpc-url $env:BASE_SEPOLIA_RPC_URL --broadcast --verify `
  --etherscan-api-key $env:ETHERSCAN_API_KEY --chain base-sepolia -vvv
```

Output: `contracts/deployments/84532.json` (six addresses) and
`contracts/broadcast/` (gitignored). If `--verify` fails, the contracts are still
deployed: re-run only verification later with `forge verify-contract`. If the
broadcast dies half way, do **not** re-run blindly (it would deploy a second set);
read `broadcast/DeployAll.s.sol/84532/run-latest.json` first.

## 4. Check the deployment independently

The script's smoke already passed. Re-check from outside, with `cast`
(replace the addresses from `84532.json`):

```powershell
cast call <ArtworkRegistry> "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <FINAL_ADMIN> --rpc-url $env:BASE_SEPOLIA_RPC_URL   # true
cast call <ArtworkRegistry> "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <DEPLOYER>    --rpc-url $env:BASE_SEPOLIA_RPC_URL   # false
cast call <RevenueDistributor> "artworkRegistry()(address)" --rpc-url $env:BASE_SEPOLIA_RPC_URL   # = ArtworkRegistry
cast call <ArtworkRegistry> "paused()(bool)" --rpc-url $env:BASE_SEPOLIA_RPC_URL                  # false
```

Then discard `DEPLOYER_PRIVATE_KEY`.

## 5. Optional hardening before wiring the app

- `cast send <each proxy> "setDailyWriteCap(uint256)" 500` from the admin (Safe):
  a leaked operator key can then write at most 500 records a day.
- `cast send <RevenueDistributor> "setMaxSaleValue(uint256)" ...` only matters for
  the payable `distribute`, which the app does not use.

## 6. Wire the web app (staging only)

1. Apply the outbox table: `pnpm db:migrate` with the **staging** database
   (migration `0090_chain_outbox.sql`). Verify: `select count(*) from chain_outbox;`.
2. Set on the staging deployment (and apps/api's scheduler already has the
   `chain-outbox` job every 5 minutes):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | `84532` |
| `BASE_SEPOLIA_RPC_URL` | your provider URL |
| `ARTWORK_REGISTRY_ADDRESS` | from `84532.json` |
| `REVENUE_DISTRIBUTOR_ADDRESS` | from `84532.json` |
| `CHAIN_OPERATOR_KMS_KEY_ID` | the KMS key (preferred; see step 1) |
| `CHAIN_OPERATOR_PRIVATE_KEY` | raw operator key, testnet only; ignored when the KMS key id is set |
| `CHAIN_INDEX_START_BLOCK` | block number of the deploy (the indexer starts here; get it from the `DeployAll` receipt) |
| `CHAIN_OUTBOX_ENABLED` | `true` (last, after everything above) |
| `CHAIN_DEFAULT_ROYALTY_BPS` | optional, default `400` |

`NEXT_PUBLIC_NFT_CONTRACT_ADDRESS` is the **COA**. `DeployAll` deploys a new COA;
keep the old address in the app unless you mean to switch, because vouchers are
bound to the contract they were signed for.

## 7. Prove one sale reaches the chain

1. On staging, complete a test checkout through delivery and release the escrow
   (admin release, or the buyer confirms receipt).
2. Check the queue on the Chain writes page (Physical Wall admin console > Blockchain Admin > Chain writes; needs the `blockchain_admin` role), or with SQL: `select kind, status, attempts, last_error, tx_hash from chain_outbox order by created_at;`
   - two rows per order item: `artwork_register`, `settlement`, both `pending`.
3. Trigger the worker instead of waiting 5 minutes:
   `curl -H "Authorization: Bearer $CRON_SECRET" https://<staging>/api/cron/chain-outbox`
   - expect `{"submitted": ...}`; `skipped: "chain not configured"` means a variable
     from step 6 is missing.
4. Run it again after a few blocks. Rows go `pending -> submitted -> confirmed`
   (confirmation depth is 3 blocks).
5. Confirm on chain: `cast call <ArtworkRegistry> "exists(uint256)(bool)" <tokenId>`
   (`tokenId` is in the row's payload) and `cast call <RevenueDistributor> "getSettlement(bytes32)" <saleId>`.

A settlement can fail once with `UnknownArtwork` if it is submitted before its
`artwork_register` is mined; it retries with backoff and succeeds. Anything still
`dead` is a real problem: read `last_error`.

### Event indexer

`/api/cron/chain-indexer` (every 5 minutes) reads confirmed logs from the registry and
distributor and writes `provenance_events` rows (`registered`, `settled`,
`transferred`, `metadata_updated`, `status_changed`). It reads only blocks 3 deep, keeps
its place in `chain_index_cursor`, and re-reading a block inserts nothing (unique on
`tx_hash, log_index`). After step 4:

1. `curl -H "Authorization: Bearer $CRON_SECRET" https://<staging>/api/cron/chain-indexer`
   - expect `{"inserted": 2, ...}` for one sale; `skipped: "chain not configured"` means
     `CHAIN_INDEX_START_BLOCK` or an address is missing.
2. `select event_type, tx_hash, log_index from provenance_events where log_index is not null;`
3. Only tokens the outbox registered are indexed (it maps the token back to the artwork
   through the outbox row); other tokens are skipped, and `skipped` counts them.

## 8. Stop / roll back

| Situation | Action |
|---|---|
| Stop new chain writes now | Set `CHAIN_OUTBOX_ENABLED=false` (rows already queued stay; the worker keeps draining them unless you also unset `CHAIN_OPERATOR_KMS_KEY_ID` / `CHAIN_OPERATOR_PRIVATE_KEY`). |
| Stop everything on chain | Pauser (the Safe) calls `pause()` on each proxy. All Phase 1 writes revert while paused. |
| Bad contract logic | Schedule an upgrade (`scheduleUpgrade`), wait the 2-day timelock, `upgradeToAndCall`. On testnet it is usually faster to redeploy and update the addresses. |
| Leaked operator key | Safe revokes `OPERATOR_ROLE` on every proxy and grants it to a new address; rotate `CHAIN_OPERATOR_PRIVATE_KEY`, or for KMS disable the key and create a new one. |

## Known gaps (do not treat as mainnet-ready)

- The KMS signer is unit tested and sends real transactions through a local node with a KMS-shaped signer, but it has not been run against a real AWS KMS key.
- The indexer reads a fixed 3-block depth and does not detect a deeper reorg; fine on Base, revisit before mainnet.
- The Chain writes page (Blockchain Admin console) shows the queue, the indexer block and wiring, and can retry a dead write. It cannot pause the pipeline (that is still the `CHAIN_OUTBOX_ENABLED` setting) and has not been looked at in a browser.
- Settlement is primary-sale only, with `wallOwnerBps` = 0 (decided 2026-12-09: wall owners earn
  the booking fee only at launch; no sales share; resale deferred). Reasons: marketplace orders
  carry no wall attribution (`order_items` has no slot), the venue share rate is still the
  placeholder `cpol_venue_rev_v1` = 2000 bps ("confirm before launch"), a scan cannot attribute a
  buyer (migration 0095 removed visitor data), and the app has no resale listing flow. Before
  enabling a wall share: a fee line in checkout, a venue payout, then `wallOwnerBps` on chain.
  Buyer ownership transfer is wired for buyers with a linked wallet only (`ownership_transfer`
  outbox kind, queued with the sale; key `transfer:<orderItemId>`). A buyer without one leaves the
  artwork with the artist's pseudonym owner. Any signed-in user can link a wallet through the
  wallet-link route (stored in `"user".wallet_address`, migration 0097; an artist's profile keeps its
  copy). There is no buyer-facing screen for it yet, only the API and the artist panel. A transfer has
  no on-chain "already applied" revert, so it relies on the idempotency key alone. Run end to end on a
  local Anvil with the real contracts (register, transfer, settle, then indexed as `transferred`).
- Slither, a 10,000-call Echidna run, a manual upgrade-layout diff and a gas table are in
  `contracts/SLITHER.md`. Aderyn, the 100,000-call Echidna run and an external audit are not done.
- This runbook has not been executed against Base Sepolia. The commands match
  what ran on a local Anvil node; the testnet-specific parts (explorer
  verification, Safe, faucet) are untested.
