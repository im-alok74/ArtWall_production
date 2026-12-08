import { describe, expect, it } from "vitest";
import { hexToBytes, hexToBigInt, recoverTransactionAddress, verifyMessage, verifyTypedData, parseGwei, type Hex } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";

import { addressFromSpki, kmsAccount, parseDerSignature, type KmsSigner } from "../kms-signer";

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const KEY: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // anvil account 0, public
const OTHER: Hex = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SPKI_PREFIX = "3056301006072a8648ce3d020106052b8104000a034200";

const derInt = (n: bigint) => {
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  if (parseInt(h.slice(0, 2), 16) >= 0x80) h = `00${h}`; // keep it positive
  return h;
};
const der = (r: bigint, s: bigint) => {
  const body = `02${(derInt(r).length / 2).toString(16).padStart(2, "0")}${derInt(r)}02${(derInt(s).length / 2).toString(16).padStart(2, "0")}${derInt(s)}`;
  return hexToBytes(`0x30${(body.length / 2).toString(16).padStart(2, "0")}${body}`);
};

/** Behaves like AWS KMS: DER out, no recovery id, optionally returns the high-s twin. */
function fakeKms(privateKey: Hex, opts: { highS?: boolean; signWith?: Hex } = {}): KmsSigner {
  const account = privateKeyToAccount(privateKey);
  return {
    async publicKey() {
      return hexToBytes(`0x${SPKI_PREFIX}${account.publicKey.slice(2)}`);
    },
    async signDigest(digest) {
      const sig = await sign({ hash: `0x${Buffer.from(digest).toString("hex")}`, privateKey: opts.signWith ?? privateKey });
      let s = hexToBigInt(sig.s);
      if (opts.highS && s <= N / 2n) s = N - s;
      return der(hexToBigInt(sig.r), s);
    },
  };
}

describe("kmsAccount", () => {
  const address = privateKeyToAccount(KEY).address;

  it("derives the same address as the key itself", async () => {
    expect((await kmsAccount(fakeKms(KEY))).address).toBe(address);
  });

  it("signs messages that verify", async () => {
    const acc = await kmsAccount(fakeKms(KEY));
    const signature = await acc.signMessage({ message: "artwall" });
    expect(await verifyMessage({ address, message: "artwall", signature })).toBe(true);
  });

  it("signs EIP-1559 and legacy transactions that recover to the key", async () => {
    const acc = await kmsAccount(fakeKms(KEY));
    const base = { to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", value: 1n, nonce: 0, gas: 21000n, chainId: 84532 } as const;
    const eip1559 = await acc.signTransaction({ ...base, type: "eip1559", maxFeePerGas: parseGwei("2"), maxPriorityFeePerGas: parseGwei("1") });
    expect(await recoverTransactionAddress({ serializedTransaction: eip1559 as never })).toBe(address);
    const legacy = await acc.signTransaction({ ...base, type: "legacy", gasPrice: parseGwei("2") });
    expect(await recoverTransactionAddress({ serializedTransaction: legacy as never })).toBe(address);
  });

  it("signs typed data that verifies", async () => {
    const acc = await kmsAccount(fakeKms(KEY));
    const typedData = { domain: { name: "ArtWall", version: "1" }, types: { Note: [{ name: "text", type: "string" }] }, primaryType: "Note", message: { text: "hi" } } as const;
    const signature = await acc.signTypedData(typedData);
    expect(await verifyTypedData({ address, ...typedData, signature })).toBe(true);
  });

  it("normalises a high-s signature to low-s (EIP-2) and it still recovers", async () => {
    const acc = await kmsAccount(fakeKms(KEY, { highS: true }));
    const signature = await acc.signMessage({ message: "x" });
    const s = hexToBigInt(`0x${signature.slice(66, 130)}`);
    expect(s <= N / 2n).toBe(true);
    expect(await verifyMessage({ address, message: "x", signature })).toBe(true);
  });

  it("refuses a signature that does not come from the KMS key", async () => {
    const acc = await kmsAccount(fakeKms(KEY, { signWith: OTHER }));
    await expect(acc.signMessage({ message: "x" })).rejects.toThrow(/does not recover/);
  });
});

describe("DER helpers", () => {
  it("parses short integers (leading zeros stripped) and 0x00-padded ones", () => {
    expect(parseDerSignature(der(0x1234n, N - 5n))).toEqual({ r: 0x1234n, s: N - 5n });
  });
  it("rejects a public key that is not an uncompressed point", () => {
    expect(() => addressFromSpki(new Uint8Array(40))).toThrow(/uncompressed/);
  });
});
