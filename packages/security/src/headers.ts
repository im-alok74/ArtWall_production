export interface CspOptions {
  nonce: string;
  isDev?: boolean;
  /**
   * Extra connect-src origins. Only the laptop demo uses it, for the local
   * Anvil RPC the wallet code reads receipts from. Each entry must be a plain
   * http(s) origin; anything else is dropped so a bad env value cannot widen
   * the policy with a wildcard or a keyword.
   */
  extraConnect?: readonly string[];
}

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

// Third parties the app really talks to: Razorpay checkout, Cloudinary, WalletConnect/wagmi, Base RPC.
//
// MetaMask: on a phone browser RainbowKit's MetaMask option goes through the
// MetaMask SDK (wagmi's metaMask connector), which relays to the MetaMask app
// over a socket.io websocket on its own server. The locked @metamask/sdk 0.33.1
// hardcodes that server as DEFAULT_SERVER_URL in its communication layer, with
// the websocket transport only, so both the https and wss forms are needed.
// Without them mobile MetaMask cannot connect. One exact host, no wildcard.
const METAMASK_SDK_RELAY = "metamask-sdk.api.cx.metamask.io";

const CONNECT = [
  "'self'",
  "https://api.cloudinary.com",
  "https://api.razorpay.com",
  "https://checkout.razorpay.com",
  "https://cdn.razorpay.com",
  "https://lumberjack.razorpay.com",
  "https://*.walletconnect.com",
  "wss://*.walletconnect.com",
  "https://*.walletconnect.org",
  "wss://*.walletconnect.org",
  "https://*.reown.com",
  "wss://*.reown.com",
  "https://*.web3modal.org",
  "https://*.web3modal.com",
  `https://${METAMASK_SDK_RELAY}`,
  `wss://${METAMASK_SDK_RELAY}`,
  "https://sepolia.base.org",
  "https://mainnet.base.org",
].join(" ");

const FRAMES =
  "https://checkout.razorpay.com https://api.razorpay.com https://verify.walletconnect.com https://verify.walletconnect.org";

const squash = (s: string) => s.replace(/\s{2,}/g, " ").trim();

/** Enforced CSP (SEC-2.03). Google OAuth is a top-level redirect, so it needs no directive. */
export function buildCsp({ nonce, isDev = false, extraConnect = [] }: CspOptions): string {
  const connect = [CONNECT, ...extraConnect.filter((o) => ORIGIN.test(o))].join(" ");
  return squash(`
    default-src 'self';
    script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""};
    style-src 'self' 'unsafe-inline';
    img-src 'self' data: blob: https://res.cloudinary.com;
    font-src 'self' data:;
    connect-src ${connect};
    frame-src ${FRAMES};
    object-src 'none';
    base-uri 'self';
    form-action 'self';
    frame-ancestors 'none';
  `);
}

/**
 * Stricter candidate shipped as Content-Security-Policy-Report-Only: drops style
 * 'unsafe-inline' (nonce'd styles only). No upgrade-insecure-requests: browsers
 * ignore it in a report-only policy and log a console error on every page.
 * Violations only show in the browser console until a `report-to` collector exists.
 */
export function buildCspReportOnly(options: CspOptions): string {
  const { nonce } = options;
  return `${buildCsp(options).replace(
    "style-src 'self' 'unsafe-inline'",
    `style-src 'self' 'nonce-${nonce}'`
  )}`;
}

/** Static headers for every response (next.config headers()). */
export const STATIC_SECURITY_HEADERS: readonly { key: string; value: string }[] = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];
