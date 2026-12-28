import { buildCsp, buildCspReportOnly } from "@artwall/security";
import { describe, expect, it } from "vitest";

// The CSP is built in packages/security and set by src/proxy.ts. Wallet
// connection is the part of it that breaks quietly: a blocked origin only shows
// as a console error on the visitor's phone, so pin the wallet origins here.

function connectSrc(csp: string): string[] {
  return /connect-src ([^;]*)/.exec(csp)?.[1]?.split(" ") ?? [];
}

describe("wallet origins in connect-src", () => {
  it("lets the MetaMask SDK reach its relay, so MetaMask connects from a phone", () => {
    // On a phone browser RainbowKit's MetaMask option uses the MetaMask SDK,
    // which talks to the app through this relay over a websocket only.
    const connect = connectSrc(buildCsp({ nonce: "N" }));
    expect(connect).toContain("wss://metamask-sdk.api.cx.metamask.io");
    expect(connect).toContain("https://metamask-sdk.api.cx.metamask.io");
  });

  it("allows exactly that MetaMask host and no wildcard over metamask.io", () => {
    const metamask = connectSrc(buildCsp({ nonce: "N" })).filter((s) => s.includes("metamask"));
    expect(metamask).toEqual(["https://metamask-sdk.api.cx.metamask.io", "wss://metamask-sdk.api.cx.metamask.io"]);
  });

  it("keeps the same origins in the report-only policy", () => {
    expect(connectSrc(buildCspReportOnly({ nonce: "N" }))).toContain("wss://metamask-sdk.api.cx.metamask.io");
  });

  it("still allows the WalletConnect relay used by the other mobile wallets", () => {
    expect(connectSrc(buildCsp({ nonce: "N" }))).toContain("wss://*.walletconnect.org");
  });
});
