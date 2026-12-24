/**
 * Bible §106: "IP allowlisting" for the admin area.
 *
 * ADMIN_IP_ALLOWLIST is a comma (or whitespace) separated list of addresses
 * and CIDR ranges, IPv4 or IPv6, for example
 * `203.0.113.7, 198.51.100.0/24, 2001:db8:42::/48`.
 *
 *  - Unset or blank: every address is allowed, so nothing changes until the
 *    owner fills it in.
 *  - Set: an admin page or action from any other address is refused.
 *  - An entry that does not parse is skipped and reported. If nothing in a
 *    non-blank value parses, nobody is allowed: a typo must not quietly open
 *    the admin area to the whole internet.
 *
 * Pure: no request. authorize.ts reads the client address (the same trusted
 * header the rate limiter uses) and applies it.
 */

interface Range {
  family: 4 | 6;
  base: bigint;
  prefix: number;
}

export interface IpAllowlist {
  /** "open" = no list configured, allow everyone. */
  kind: "open" | "list";
  ranges: Range[];
  /** Entries that did not parse, for the log. */
  invalid: string[];
}

export function parseIpAllowlist(raw: string | undefined | null): IpAllowlist {
  const entries = (raw ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) return { kind: "open", ranges: [], invalid: [] };

  const ranges: Range[] = [];
  const invalid: string[] = [];
  for (const entry of entries) {
    const range = parseRange(entry);
    if (range) ranges.push(range);
    else invalid.push(entry);
  }
  return { kind: "list", ranges, invalid };
}

/** Read at call time, like adminMfaRequired, so a redeploy or a test can change it. */
export function adminIpAllowlist(env: Record<string, string | undefined> = process.env): IpAllowlist {
  return parseIpAllowlist(env.ADMIN_IP_ALLOWLIST);
}

/** Is this client address allowed? An unknown address is allowed only when there is no list. */
export function ipAllowed(ip: string | null | undefined, list: IpAllowlist): boolean {
  if (list.kind === "open") return true;
  const addr = ip ? parseAddress(ip) : null;
  if (!addr) return false;
  return list.ranges.some((r) => r.family === addr.family && sameNetwork(addr.value, r.base, r.prefix, r.family));
}

function sameNetwork(value: bigint, base: bigint, prefix: number, family: 4 | 6): boolean {
  const width = family === 4 ? 32 : 128;
  const shift = BigInt(width - prefix);
  return value >> shift === base >> shift;
}

function parseRange(entry: string): Range | null {
  const [addrPart, prefixPart, extra] = entry.split("/");
  if (extra !== undefined) return null;
  const addr = parseAddress(addrPart);
  if (!addr) return null;
  const width = addr.family === 4 ? 32 : 128;
  let prefix = width;
  if (prefixPart !== undefined) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    prefix = Number(prefixPart);
    // An IPv4-mapped IPv6 range (::ffff:a.b.c.d/n) is stored as IPv4.
    if (addr.mappedFrom6) prefix -= 96;
    if (prefix < 0 || prefix > width) return null;
  }
  return { family: addr.family, base: addr.value, prefix };
}

interface Address {
  family: 4 | 6;
  value: bigint;
  /** Written as ::ffff:a.b.c.d and folded to IPv4. */
  mappedFrom6?: boolean;
}

/** IPv4 or IPv6 (brackets and a zone id allowed). IPv4-mapped IPv6 comes back as IPv4. */
export function parseAddress(raw: string): Address | null {
  const text = raw.trim().replace(/^\[(.*)\]$/, "$1");
  if (!text) return null;
  if (!text.includes(":")) {
    const v4 = parseIpv4(text);
    return v4 === null ? null : { family: 4, value: v4 };
  }
  const v6 = parseIpv6(text.split("%")[0]);
  if (v6 === null) return null;
  if (v6 >> BigInt(32) === BigInt(0xffff)) {
    return { family: 4, value: v6 & BigInt(0xffffffff), mappedFrom6: true };
  }
  return { family: 6, value: v6 };
}

function parseIpv4(text: string): bigint | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = BigInt(0);
  for (const part of parts) {
    // No leading zeros: "010" is octal to some parsers and decimal to others.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << BigInt(8)) | BigInt(n);
  }
  return value;
}

function parseIpv6(text: string): bigint | null {
  if (!/^[0-9a-fA-F:.]+$/.test(text)) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;

  const groupsOf = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    const pieces = part.split(":");
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (piece.includes(".")) {
        // An embedded IPv4 tail, only as the very last piece.
        if (i !== pieces.length - 1) return null;
        const v4 = parseIpv4(piece);
        if (v4 === null) return null;
        out.push(Number(v4 >> BigInt(16)), Number(v4 & BigInt(0xffff)));
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null;
      out.push(parseInt(piece, 16));
    }
    return out;
  };

  const head = groupsOf(halves[0]);
  const tail = halves.length === 2 ? groupsOf(halves[1]) : [];
  if (!head || !tail) return null;

  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<number>(missing).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }

  let value = BigInt(0);
  for (const g of groups) value = (value << BigInt(16)) | BigInt(g);
  return value;
}
