import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims, signOut: vi.fn() } }),
}));

import { signAdminTimer } from "@/lib/admin-idle";
import { proxy } from "@/proxy";

const request = (path: string) => new NextRequest(`http://localhost:3000${path}`);

describe("proxy: anonymous visitors to /studio", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    getClaims.mockReset();
  });

  it("redirects a definitely-signed-out visitor to sign-in, keeping the deep link", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/studio/orders?tab=paid"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?callbackUrl=%2Fstudio%2Forders%3Ftab%3Dpaid"
    );
  });

  it("still applies the CSP headers to the redirect", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/studio"));

    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(res.headers.get("content-security-policy-report-only")).toBeTruthy();
  });

  it("lets a signed-in visitor through", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } }, error: null });

    const res = await proxy(request("/studio/orders"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not redirect when Supabase cannot tell (an error is not 'signed out')", async () => {
    getClaims.mockResolvedValue({ data: null, error: new Error("JWKS fetch failed") });

    const res = await proxy(request("/studio/orders"));

    expect(res.headers.get("location")).toBeNull();
  });

  it("does not redirect when getClaims throws", async () => {
    getClaims.mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await proxy(request("/studio"));

    expect(res.headers.get("location")).toBeNull();
  });

  it("redirects signed-out visitors from the other sign-in-only pages too", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    // The unit suite runs with the physical wall on (vitest.config.ts env).
    for (const [path, callback] of [
      ["/wallet", "%2Fwallet"],
      ["/curator/apply", "%2Fcurator%2Fapply"],
      ["/physical-wall/admin/orders", "%2Fphysical-wall%2Fadmin%2Forders"],
      ["/physical-wall/bookings", "%2Fphysical-wall%2Fbookings"],
    ] as const) {
      const res = await proxy(request(path));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location")).toBe(`http://localhost:3000/sign-in?callbackUrl=${callback}`);
    }
  });

  it("leaves the public wall and curator pages open to signed-out visitors", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    for (const path of ["/physical-wall", "/physical-wall/a/a1", "/curator/some-gallery"]) {
      const res = await proxy(request(path));
      expect(res.headers.get("location"), path).toBeNull();
    }
  });

  it("leaves public pages alone for signed-out visitors", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/discover"));

    expect(res.headers.get("location")).toBeNull();
  });
});

describe("proxy: admin idle timeout", () => {
  const signOut = vi.fn();
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubEnv("SERVER_SECRET", "test-secret");
    getClaims.mockResolvedValue({ data: { claims: { sub: "admin-1" } }, error: null });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    getClaims.mockReset();
    signOut.mockReset();
  });
  const withCookie = (path: string, value?: string) => {
    const req = request(path);
    if (value !== undefined) req.cookies.set("aw_admin_seen", value);
    return req;
  };

  it("signs out and redirects an admin request with no timer, or a stale one", async () => {
    for (const value of [undefined, String(Date.now()), signAdminTimer(Date.now() - 31 * 60_000)]) {
      const res = await proxy(withCookie("/physical-wall/admin/moderation", value));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/sign-in?callbackUrl=%2Fphysical-wall%2Fadmin%2Fmoderation");
    }
  });

  it("lets a fresh admin request through and refreshes the timer", async () => {
    const res = await proxy(withCookie("/admin", signAdminTimer(Date.now() - 5 * 60_000)));
    expect(res.status).toBe(200);
    expect(res.cookies.get("aw_admin_seen")?.value).toBeTruthy();
  });

  it("does not touch non-admin paths", async () => {
    const res = await proxy(withCookie("/discover"));
    expect(res.status).toBe(200);
  });
});
