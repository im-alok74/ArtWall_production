import { describe, expect, it, vi, afterEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/physical-wall/actions/shared", () => ({ newId: (p: string) => `${p}_x` }));
vi.mock("@/lib/db", () => ({ getSql: () => ({}) }));

import { prepareCall } from "@/features/blockchain/outbox-calls";
import { buildSaleChainWrites, buildTransferWrite, pseudonymAddress, saleIdFor, splitBps, tokenIdFor, type SaleItem } from "@/features/blockchain/sale-chain";
import { enqueueSaleChainWrites } from "@/features/blockchain/sale-chain-enqueue";

const ITEM: SaleItem = {
  orderItemId: "oi_1", artworkId: "art_1", sellerId: "user-1", title: "Dusk",
  unitPricePaise: 1_200_000, platformFeePaise: 240_000, curatorFeePaise: 60_000,
};
const A = { artworkRegistry: "0x00000000000000000000000000000000000000a1", revenueDistributor: "0x00000000000000000000000000000000000000b2" } as const;

describe("ids", () => {
  it("are deterministic and distinct", () => {
    expect(tokenIdFor("art_1")).toBe(tokenIdFor("art_1"));
    expect(tokenIdFor("art_1")).not.toBe(tokenIdFor("art_2"));
    expect(tokenIdFor("art_1")).not.toBe("0");
    expect(saleIdFor("oi_1")).toMatch(/^0x[0-9a-f]{64}$/);
    expect(pseudonymAddress("user-1")).toMatch(/^0x[0-9a-f]{40}$/);
    expect(pseudonymAddress("user-1")).not.toBe(pseudonymAddress("user-2"));
  });
});

describe("splitBps", () => {
  it("always sums to 10000, artist takes the rounding remainder", () => {
    expect(splitBps(ITEM)).toEqual({ platformBps: 2000, artistBps: 7500, wallOwnerBps: 0, curatorBps: 500, originalArtistBps: 0 });
    const odd = splitBps({ unitPricePaise: 333_333, platformFeePaise: 66_667, curatorFeePaise: 1 });
    expect(odd.platformBps + odd.artistBps + odd.curatorBps).toBe(10_000);
  });
});

describe("buildSaleChainWrites", () => {
  it("returns register then settlement, both accepted by the worker's call builder", () => {
    const [reg, sale] = buildSaleChainWrites(ITEM, 400);
    expect(reg.kind).toBe("artwork_register");
    expect(sale.kind).toBe("settlement");
    expect(reg.idempotencyKey).toBe(`artwork:${tokenIdFor("art_1")}`);
    expect(sale.idempotencyKey).toBe(`sale:${saleIdFor("oi_1")}`);
    expect(prepareCall(reg.kind, reg.payload, A).functionName).toBe("registerArtwork");
    expect(prepareCall(sale.kind, sale.payload, A).functionName).toBe("recordSettlement");
  });
  it("same item twice gives identical keys (replay is a no-op)", () => {
    expect(buildSaleChainWrites(ITEM, 400).map((w) => w.idempotencyKey)).toEqual(buildSaleChainWrites(ITEM, 400).map((w) => w.idempotencyKey));
  });
});

describe("enqueueSaleChainWrites", () => {
  afterEach(() => vi.unstubAllEnvs());
  const row = { id: "oi_1", artwork_id: "art_1", seller_id: "user-1", title_snapshot: "Dusk", unit_price_paise: 1_200_000, platform_fee_paise: 240_000, curator_fee_paise: 60_000 };

  it("does nothing and touches no table while disabled", async () => {
    const query = vi.fn();
    expect(await enqueueSaleChainWrites({ query } as never, "so_1")).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it("when enabled, inserts register + settlement per item with idempotent upserts", async () => {
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    const query = vi.fn(async (text: string, params: unknown[] = []) => {
      void params;
      return text.includes("from order_items") ? { rows: [row] } : { rows: [{ id: "cob_x" }] };
    });
    expect(await enqueueSaleChainWrites({ query } as never, "so_1")).toBe(2);
    const inserts = query.mock.calls.filter((c) => (c[0] as string).includes("insert into chain_outbox"));
    expect(inserts).toHaveLength(2);
    expect(inserts[0][0]).toContain("on conflict (idempotency_key)");
    expect((inserts[0][1] as string[])[2]).toBe("artwork_register");
    expect((inserts[1][1] as string[])[2]).toBe("settlement");
  });

  it("queues a transfer to the buyer's linked wallet, and nothing when the buyer has none", async () => {
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    const wallet = "0x00000000000000000000000000000000000000d4";
    const mk = (w: string | null) =>
      vi.fn(async (text: string, params: unknown[] = []) => {
        void params;
        if (text.includes("from order_items")) return { rows: [row] };
        if (text.includes("artist_profiles")) return { rows: w ? [{ wallet_address: w }] : [] };
        return { rows: [{ id: "cob_x" }] };
      });
    const withWallet = mk(wallet);
    expect(await enqueueSaleChainWrites({ query: withWallet } as never, "so_1")).toBe(3);
    const kinds = withWallet.mock.calls.filter((c) => (c[0] as string).includes("insert into chain_outbox")).map((c) => (c[1] as string[])[2]);
    expect(kinds).toEqual(["artwork_register", "settlement", "ownership_transfer"]);
    expect(await enqueueSaleChainWrites({ query: mk(null) } as never, "so_1")).toBe(2);
  });

  it("transfer write is deterministic and maps to transferOwnership on the registry", () => {
    const wallet = "0x00000000000000000000000000000000000000d4";
    const w = buildTransferWrite("oi_1", "art_1", wallet);
    expect(w).toEqual(buildTransferWrite("oi_1", "art_1", wallet));
    expect(w.idempotencyKey).toBe("transfer:oi_1");
    const c = prepareCall(w.kind, w.payload, { artworkRegistry: "0x00000000000000000000000000000000000000a1", revenueDistributor: "0x00000000000000000000000000000000000000b2" });
    expect(c.functionName).toBe("transferOwnership");
    expect(c.args).toEqual([BigInt(tokenIdFor("art_1")), wallet]);
    expect(() => buildTransferWrite("oi_1", "art_1", "not-an-address")).toThrow();
  });
});
