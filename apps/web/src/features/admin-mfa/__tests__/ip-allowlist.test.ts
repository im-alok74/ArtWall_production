import { describe, expect, it } from "vitest";

import { adminIpAllowlist, ipAllowed, parseAddress, parseIpAllowlist } from "@/features/admin-mfa/ip-allowlist";

describe("parseIpAllowlist (Bible §106)", () => {
  it("is open when unset or blank", () => {
    for (const raw of [undefined, null, "", "   ", " , ,\n"]) {
      expect(parseIpAllowlist(raw)).toEqual({ kind: "open", ranges: [], invalid: [] });
    }
    expect(adminIpAllowlist({}).kind).toBe("open");
  });

  it("reads addresses and ranges separated by commas or whitespace", () => {
    const list = parseIpAllowlist("203.0.113.7, 198.51.100.0/24\n2001:db8:42::/48  ::1");
    expect(list.kind).toBe("list");
    expect(list.ranges.map((r) => [r.family, r.prefix])).toEqual([
      [4, 32],
      [4, 24],
      [6, 48],
      [6, 128],
    ]);
    expect(list.invalid).toEqual([]);
  });

  it("skips and reports entries that do not parse", () => {
    const list = parseIpAllowlist(
      "10.0.0.1, 10.0.0.0/33, 256.1.1.1, 10.0.0, 010.0.0.1, 1.2.3.4/x, 1.2.3.4/8/8, fe80::/129, 1:2:3:4:5:6:7:8:9, 1::2::3, gggg::, example.com"
    );
    expect(list.ranges).toHaveLength(1);
    expect(list.invalid).toEqual([
      "10.0.0.0/33",
      "256.1.1.1",
      "10.0.0",
      "010.0.0.1",
      "1.2.3.4/x",
      "1.2.3.4/8/8",
      "fe80::/129",
      "1:2:3:4:5:6:7:8:9",
      "1::2::3",
      "gggg::",
      "example.com",
    ]);
  });

  it("reads ADMIN_IP_ALLOWLIST from the environment", () => {
    expect(adminIpAllowlist({ ADMIN_IP_ALLOWLIST: "192.0.2.1" }).ranges).toHaveLength(1);
  });
});

describe("parseAddress", () => {
  it("reads IPv4 and IPv6 in their usual spellings", () => {
    expect(parseAddress("192.0.2.1")).toEqual({ family: 4, value: BigInt(0xc0000201) });
    expect(parseAddress("::")).toEqual({ family: 6, value: BigInt(0) });
    expect(parseAddress("::1")).toEqual({ family: 6, value: BigInt(1) });
    expect(parseAddress("2001:DB8::1")).toEqual(parseAddress("2001:0db8:0000:0000:0000:0000:0000:0001"));
    expect(parseAddress("[2001:db8::1]")).toEqual(parseAddress("2001:db8::1"));
    expect(parseAddress("fe80::1%eth0")).toEqual(parseAddress("fe80::1"));
    expect(parseAddress("64:ff9b::192.0.2.1")).toEqual(parseAddress("64:ff9b::c000:201"));
  });

  it("folds an IPv4-mapped IPv6 address to IPv4", () => {
    expect(parseAddress("::ffff:192.0.2.1")).toMatchObject({ family: 4, value: BigInt(0xc0000201) });
    expect(parseAddress("::ffff:c000:201")).toMatchObject({ family: 4, value: BigInt(0xc0000201) });
  });

  it("refuses anything else", () => {
    for (const junk of ["", " ", "unknown", "1.2.3", "1.2.3.4.5", "1.2.3.-4", ":::", "1:2:3:4:5:6:7", "::1.2.3.4:5", "12345::"]) {
      expect(parseAddress(junk)).toBeNull();
    }
  });
});

describe("ipAllowed", () => {
  it("allows everyone, unknown addresses included, while the list is open", () => {
    const open = parseIpAllowlist("");
    expect(ipAllowed("203.0.113.9", open)).toBe(true);
    expect(ipAllowed(null, open)).toBe(true);
  });

  it("matches exact addresses and CIDR ranges", () => {
    const list = parseIpAllowlist("203.0.113.7, 198.51.100.0/24, 2001:db8:42::/48, 0.0.0.0/0");
    expect(ipAllowed("203.0.113.7", list)).toBe(true);
    expect(ipAllowed("198.51.100.255", list)).toBe(true);
    expect(ipAllowed("2001:db8:42:ffff::1", list)).toBe(true);
    expect(ipAllowed("2001:db8:43::1", list)).toBe(false);
    // 0.0.0.0/0 covers every IPv4 address but no IPv6 one.
    expect(ipAllowed("8.8.8.8", list)).toBe(true);
    expect(ipAllowed("2606:4700::1", list)).toBe(false);
  });

  it("refuses addresses outside the list, and unknown ones", () => {
    const list = parseIpAllowlist("203.0.113.7, 198.51.100.0/24");
    expect(ipAllowed("203.0.113.8", list)).toBe(false);
    expect(ipAllowed("198.51.101.1", list)).toBe(false);
    expect(ipAllowed(null, list)).toBe(false);
    expect(ipAllowed("unknown", list)).toBe(false);
  });

  it("matches an IPv4-mapped client address against an IPv4 entry, and the other way round", () => {
    expect(ipAllowed("::ffff:198.51.100.20", parseIpAllowlist("198.51.100.0/24"))).toBe(true);
    expect(ipAllowed("198.51.100.20", parseIpAllowlist("::ffff:198.51.100.0/120"))).toBe(true);
  });

  it("lets nobody in when nothing in a non-blank list parses", () => {
    const list = parseIpAllowlist("10.0.0.0/33, not-an-ip");
    expect(list.kind).toBe("list");
    expect(ipAllowed("10.0.0.1", list)).toBe(false);
  });
});
