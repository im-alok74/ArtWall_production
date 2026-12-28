import { createCipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  aesCmac,
  computeSunMac,
  decryptPiccData,
  deriveSdmMacSessionKey,
  diversifyTagKey,
  verifySdmCmac,
  verifySunMessage,
} from "@/lib/blockchain/ntag424";

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// NIST SP 800-38B Appendix D.1 official AES-128 CMAC test vectors.
// Key: 2b7e151628aed2a6abf7158809cf4f3c
const NIST_KEY = Buffer.from(hex("2b7e151628aed2a6abf7158809cf4f3c"));
const NIST_PLAINTEXT = hex(
  "6bc1bee22e409f96e93d7e117393172a" +
    "ae2d8a571e03ac9c9eb76fac45af8e51" +
    "30c81c46a35ce411e5fbc1191a0a52ef" +
    "f69f2445df4f9b17ad2b417be66c3710",
);

describe("aesCmac — NIST SP 800-38B Appendix D.1 test vectors", () => {
  it("Example 1: empty message", () => {
    const mac = aesCmac(NIST_KEY, new Uint8Array(0));
    expect(toHex(mac)).toBe("bb1d6929e95937287fa37d129b756746");
  });

  it("Example 2: 16-byte message (Mlen = 128)", () => {
    const mac = aesCmac(NIST_KEY, NIST_PLAINTEXT.slice(0, 16));
    expect(toHex(mac)).toBe("070a16b46b4d4144f79bdd9dd04a287c");
  });

  it("Example 3: 40-byte message (Mlen = 320)", () => {
    const mac = aesCmac(NIST_KEY, NIST_PLAINTEXT.slice(0, 40));
    expect(toHex(mac)).toBe("dfa66747de9ae63030ca32611497c827");
  });

  it("Example 4: 64-byte message (Mlen = 512)", () => {
    const mac = aesCmac(NIST_KEY, NIST_PLAINTEXT.slice(0, 64));
    expect(toHex(mac)).toBe("51f0bebf7e3b9d92fc49741779363cfe");
  });
});

// NXP AN12196, SUN worked example: SDMMetaReadKey and SDMFileReadKey are
// both all-zero, the URL is ...?e=EF963FF7828658A599F3041510671E88&c=94EED9EE65337086
// and the MAC input is empty (SDMMACInputOffset == SDMMACOffset).
describe("NTAG424 SUN, AN12196 worked example", () => {
  const zeroKey = Buffer.alloc(16);
  const piccDataHex = "EF963FF7828658A599F3041510671E88";
  const cmacHex = "94EED9EE65337086";

  it("decrypts picc_data to UID 04DE5F1EACC040 and read counter 61", () => {
    const decoded = decryptPiccData(zeroKey, hex(piccDataHex));
    expect(toHex(decoded.uid)).toBe("04de5f1eacc040");
    expect(decoded.readCounter).toBe(0x3d);
  });

  it("derives KSesSDMFileReadMAC from SV2 = 3CC3 0001 0080 || UID || ctr", () => {
    // Intermediate value, pinned so a regression shows which step broke.
    const sessionMacKey = deriveSdmMacSessionKey(zeroKey, hex("04de5f1eacc040"), 0x3d);
    expect(toHex(sessionMacKey)).toBe("3fb5f6e3a807a03d5e3570ace393776f");
  });

  it("computes the truncated SUN MAC the tag printed (94EED9EE65337086)", () => {
    expect(toHex(computeSunMac(zeroKey, hex("04de5f1eacc040"), 0x3d))).toBe(cmacHex.toLowerCase());
  });

  it("verifySunMessage accepts the example end to end", () => {
    const verdict = verifySunMessage({
      metaReadKey: zeroKey,
      macReadKey: zeroKey,
      piccDataHex,
      cmacHex,
      lastSeenCounter: null,
    });
    expect(verdict).toEqual({ ok: true, uid: "04de5f1eacc040", readCounter: 61 });
  });

  it("rejects the example when one MAC byte is flipped", () => {
    const verdict = verifySunMessage({
      metaReadKey: zeroKey,
      macReadKey: zeroKey,
      piccDataHex,
      cmacHex: "94EED9EE65337087",
      lastSeenCounter: null,
    });
    expect(verdict).toEqual({ ok: false, reason: "bad_cmac" });
  });

  it("rejects the old layout (session key over 3CC3 0001 || UID || ctr, MAC over UID || ctr)", () => {
    // What this module used to compute; a real tap would never match it.
    const uid = hex("04de5f1eacc040");
    const ctr = new Uint8Array([0x3d, 0x00, 0x00]);
    const oldSessionKey = Buffer.from(aesCmac(zeroKey, new Uint8Array([0x3c, 0xc3, 0x00, 0x01, ...uid, ...ctr])));
    const oldFull = aesCmac(oldSessionKey, new Uint8Array([...uid, ...ctr]));
    const oldTruncated = new Uint8Array(8);
    for (let i = 0; i < 8; i++) oldTruncated[i] = oldFull[2 * i + 1];
    expect(verifySdmCmac(zeroKey, uid, 0x3d, oldTruncated)).toBe(false);
  });
});

describe("NTAG424 SDM picc_data decrypt + SUN MAC verify (non-zero keys)", () => {
  const metaReadKey = Buffer.from(hex("00112233445566778899aabbccddeeff"));
  const macReadKey = Buffer.from(hex("ffeeddccbbaa99887766554433221100"));
  const uid = hex("04aabbccddeeff"); // 7 bytes, typical NTAG UID length

  function buildPiccData(counter: number, tagByte = 0xc7): Uint8Array {
    const plain = new Uint8Array(16);
    plain[0] = tagByte; // PICCDataTag: UID + counter mirrored, UID length 7
    plain.set(uid, 1);
    plain[8] = counter & 0xff;
    plain[9] = (counter >> 8) & 0xff;
    plain[10] = (counter >> 16) & 0xff;
    plain.set([0x11, 0x22, 0x33, 0x44, 0x55], 11); // random padding on a real tag
    const cipher = createCipheriv("aes-128-cbc", metaReadKey, Buffer.alloc(16));
    cipher.setAutoPadding(false);
    return new Uint8Array(Buffer.concat([cipher.update(plain), cipher.final()]));
  }

  it("round-trips UID and counter through encrypt/decrypt", () => {
    const decoded = decryptPiccData(metaReadKey, buildPiccData(42));
    expect(toHex(decoded.uid)).toBe(toHex(uid));
    expect(decoded.readCounter).toBe(42);
  });

  it("decodes a three-byte little-endian counter", () => {
    expect(decryptPiccData(metaReadKey, buildPiccData(0x0a0b0c)).readCounter).toBe(0x0a0b0c);
  });

  it("refuses picc_data whose PICCDataTag is not 0xC7", () => {
    expect(() => decryptPiccData(metaReadKey, buildPiccData(1, 0x87))).toThrow();
  });

  it("verifies a MAC for the counter it was computed over and no other", () => {
    const mac = computeSunMac(macReadKey, uid, 7);
    expect(verifySdmCmac(macReadKey, uid, 7, mac)).toBe(true);
    expect(verifySdmCmac(macReadKey, uid, 8, mac)).toBe(false);
    expect(verifySdmCmac(macReadKey, hex("04aabbccddee00"), 7, mac)).toBe(false);
  });

  it("does not accept a MAC made with the raw key instead of the session key", () => {
    const raw = aesCmac(macReadKey, new Uint8Array(0));
    const truncated = new Uint8Array(8);
    for (let i = 0; i < 8; i++) truncated[i] = raw[2 * i + 1];
    expect(verifySdmCmac(macReadKey, uid, 7, truncated)).toBe(false);
  });

  it("rejects an all-0xff MAC", () => {
    expect(verifySdmCmac(macReadKey, uid, 1, new Uint8Array(8).fill(0xff))).toBe(false);
  });

  it("verifySunMessage accepts a fresh counter and rejects a replayed one", () => {
    const piccDataHex = toHex(buildPiccData(9));
    const cmacHex = toHex(computeSunMac(macReadKey, uid, 9));
    const base = { metaReadKey, macReadKey, piccDataHex, cmacHex };
    expect(verifySunMessage({ ...base, lastSeenCounter: 8 })).toEqual({ ok: true, uid: toHex(uid), readCounter: 9 });
    expect(verifySunMessage({ ...base, lastSeenCounter: 9 })).toEqual({ ok: false, reason: "replay" });
  });
});

describe("verifySunMessage — replay and malformed-input rejection", () => {
  const metaReadKey = Buffer.from(hex("00112233445566778899aabbccddeeff"));
  const macReadKey = Buffer.from(hex("ffeeddccbbaa99887766554433221100"));

  it("rejects malformed hex", () => {
    const verdict = verifySunMessage({
      metaReadKey,
      macReadKey,
      piccDataHex: "not-hex",
      cmacHex: "deadbeef",
      lastSeenCounter: null,
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("malformed");
  });

  it("rejects wrong-length picc_data", () => {
    const verdict = verifySunMessage({
      metaReadKey,
      macReadKey,
      piccDataHex: "aabb", // too short
      cmacHex: "0011223344556677",
      lastSeenCounter: null,
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("malformed");
  });

  it("rejects picc_data that does not decrypt to the expected layout", () => {
    // Random ciphertext under these keys decrypts to a PICCDataTag other than 0xC7.
    const verdict = verifySunMessage({
      metaReadKey,
      macReadKey,
      piccDataHex: "00".repeat(16),
      cmacHex: "ff".repeat(8),
      lastSeenCounter: null,
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("malformed");
  });
});

describe("diversifyTagKey — per-tag key diversification (BC-3.10)", () => {
  const master = Buffer.from(hex("00112233445566778899aabbccddeeff"));

  it("produces different keys for different tag UIDs", () => {
    const keyA = diversifyTagKey(master, hex("04aabbccddeeff"), "meta");
    const keyB = diversifyTagKey(master, hex("04aabbccddee00"), "meta");
    expect(toHex(keyA)).not.toBe(toHex(keyB));
  });

  it("produces different keys for meta vs mac purpose on the same tag", () => {
    const uid = hex("04aabbccddeeff");
    const metaKey = diversifyTagKey(master, uid, "meta");
    const macKey = diversifyTagKey(master, uid, "mac");
    expect(toHex(metaKey)).not.toBe(toHex(macKey));
  });

  it("is deterministic for the same (master, uid, purpose)", () => {
    const uid = hex("04aabbccddeeff");
    const k1 = diversifyTagKey(master, uid, "meta");
    const k2 = diversifyTagKey(master, uid, "meta");
    expect(toHex(k1)).toBe(toHex(k2));
  });
});
