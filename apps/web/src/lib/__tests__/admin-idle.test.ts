import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_IDLE_MS,
  adminActionIdleCheckEnabled,
  adminIdleState,
  adminIdleWindowMs,
  configuredAdminIdleMinutes,
  isAdminPath,
  signAdminTimer,
} from "@/lib/admin-idle";

const now = 1_800_000_000_000;
const min = 60_000;

beforeEach(() => {
  vi.stubEnv("SERVER_SECRET", "test-secret");
  vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", "");
});
afterEach(() => vi.unstubAllEnvs());
const at = (t: number) => signAdminTimer(t);

describe("adminIdleState", () => {
  it("is ok when fresh and at 29 minutes", () => {
    expect(adminIdleState(at(now), now)).toBe("ok");
    expect(adminIdleState(at(now - 29 * min), now)).toBe("ok");
  });
  it("is expired at 31 minutes, when missing, unreadable or in the future", () => {
    expect(adminIdleState(at(now - 31 * min), now)).toBe("expired");
    expect(adminIdleState(undefined, now)).toBe("expired");
    expect(adminIdleState("abc", now)).toBe("expired");
    expect(adminIdleState(String(now), now)).toBe("expired"); // unsigned
    expect(adminIdleState(`${now}.deadbeef`, now)).toBe("expired"); // forged
    const old = at(now - 31 * min);
    expect(adminIdleState(`${now}.${old.split(".")[1]}`, now)).toBe("expired"); // fresh time with an old signature
    expect(adminIdleState(at(now + 10 * min), now)).toBe("expired");
  });
  it("uses one 30 minute constant", () => expect(ADMIN_IDLE_MS).toBe(30 * min));
});

describe("isAdminPath", () => {
  it("covers both admin trees and nothing else", () => {
    for (const p of ["/admin", "/admin/users", "/physical-wall/admin", "/physical-wall/admin/moderation"]) expect(isAdminPath(p)).toBe(true);
    for (const p of ["/administrator", "/studio", "/physical-wall", "/artwork/admin"]) expect(isAdminPath(p)).toBe(false);
  });
});

describe("ADMIN_IDLE_TIMEOUT_MINUTES", () => {
  it("is off for empty, 0, negative and junk values", () => {
    for (const raw of [undefined, "", " ", "0", "-5", "abc", "10m", "1.5"]) {
      expect(configuredAdminIdleMinutes(raw)).toBeNull();
      expect(adminActionIdleCheckEnabled(raw)).toBe(false);
      expect(adminIdleWindowMs(raw)).toBe(ADMIN_IDLE_MS); // pages keep the 30 minute rule
    }
  });
  it("takes a whole number of minutes and never goes past 30", () => {
    expect(configuredAdminIdleMinutes("15")).toBe(15);
    expect(configuredAdminIdleMinutes(" 20 ")).toBe(20);
    expect(adminIdleWindowMs("15")).toBe(15 * min);
    expect(adminActionIdleCheckEnabled("15")).toBe(true);
    expect(configuredAdminIdleMinutes("90")).toBe(30);
    expect(adminIdleWindowMs("90")).toBe(ADMIN_IDLE_MS);
  });
  it("a shorter window expires the timer sooner", () => {
    expect(adminIdleState(at(now - 16 * min), now, 15 * min)).toBe("expired");
    expect(adminIdleState(at(now - 14 * min), now, 15 * min)).toBe("ok");
  });
  it("the default window reads the env at call time", () => {
    vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", "10");
    expect(adminIdleState(at(now - 11 * min), now)).toBe("expired");
    vi.stubEnv("ADMIN_IDLE_TIMEOUT_MINUTES", "");
    expect(adminIdleState(at(now - 11 * min), now)).toBe("ok");
  });
});
