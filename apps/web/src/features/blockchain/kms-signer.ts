import {
  hashMessage,
  hashTypedData,
  hexToBytes,
  keccak256,
  getAddress,
  recoverAddress,
  serializeSignature,
  serializeTransaction,
  toHex,
  type Address,
  type Hex,
  type LocalAccount,
} from "viem";
import { toAccount } from "viem/accounts";

/**
 * A viem account whose private key lives in a KMS/HSM and never leaves it (Phase 0
 * D-6). KMS returns a DER-encoded ECDSA signature over a 32-byte digest and a DER
 * public key; Ethereum needs (r, s, recovery id) and an address. This file is the
 * translation and nothing else, so it is pure and unit tested against a known key.
 * The AWS call itself is in kms-signer-aws.ts.
 *
 * Three KMS quirks handled here:
 *  - the signature is DER, with variable-length r and s;
 *  - s can come back "high"; Ethereum (EIP-2) rejects it, so s becomes n - s;
 *  - there is no recovery id, so both are tried and the one that recovers the
 *    key's own address is used.
 */
export interface KmsSigner {
  /** DER SubjectPublicKeyInfo of the secp256k1 key. */
  publicKey(): Promise<Uint8Array>;
  /** DER ECDSA signature over the 32-byte digest (already hashed; KMS must not hash again). */
  signDigest(digest: Uint8Array): Promise<Uint8Array>;
}

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export function addressFromSpki(spki: Uint8Array): Address {
  // An uncompressed secp256k1 point (0x04 || X || Y) is the last 65 bytes of the SPKI.
  if (spki.length < 65 || spki[spki.length - 65] !== 0x04) throw new Error("KMS key is not an uncompressed secp256k1 public key");
  const xy = spki.slice(spki.length - 64);
  return getAddress(`0x${keccak256(xy).slice(-40)}`); // EIP-55 checksummed, as viem expects
}

/** Reads one DER length at `i`; returns [length, nextIndex]. */
function derLen(b: Uint8Array, i: number): [number, number] {
  const first = b[i];
  if (first < 0x80) return [first, i + 1];
  const n = first & 0x7f;
  let len = 0;
  for (let k = 0; k < n; k++) len = (len << 8) | b[i + 1 + k];
  return [len, i + 1 + n];
}

export function parseDerSignature(der: Uint8Array): { r: bigint; s: bigint } {
  if (der[0] !== 0x30) throw new Error("bad DER signature: no sequence");
  let [, i] = derLen(der, 1);
  const ints: bigint[] = [];
  for (let k = 0; k < 2; k++) {
    if (der[i] !== 0x02) throw new Error("bad DER signature: no integer");
    const [len, start] = derLen(der, i + 1);
    ints.push(BigInt(toHex(der.slice(start, start + len))));
    i = start + len;
  }
  return { r: ints[0], s: ints[1] };
}

const word = (n: bigint): Hex => toHex(n, { size: 32 });

async function signHash(kms: KmsSigner, address: Address, hash: Hex) {
  const { r, s: raw } = parseDerSignature(await kms.signDigest(hexToBytes(hash)));
  const s = raw > N / 2n ? N - raw : raw;
  for (const yParity of [0, 1] as const) {
    const recovered = await recoverAddress({ hash, signature: { r: word(r), s: word(s), yParity } }).catch(() => null);
    if (recovered && recovered.toLowerCase() === address.toLowerCase()) {
      return { r: word(r), s: word(s), yParity, v: BigInt(27 + yParity) };
    }
  }
  throw new Error("KMS signature does not recover to the KMS key's address (wrong key spec or digest handling)");
}

export async function kmsAccount(kms: KmsSigner): Promise<LocalAccount> {
  const address = addressFromSpki(await kms.publicKey());
  return toAccount({
    address,
    async sign({ hash }) {
      return serializeSignature(await signHash(kms, address, hash));
    },
    async signMessage({ message }) {
      return serializeSignature(await signHash(kms, address, hashMessage(message)));
    },
    async signTransaction(transaction, options) {
      const serializer = options?.serializer ?? serializeTransaction;
      const signature = await signHash(kms, address, keccak256(await serializer(transaction)));
      return (await serializer(transaction, signature)) as Hex;
    },
    async signTypedData(typedData) {
      return serializeSignature(await signHash(kms, address, hashTypedData(typedData as never)));
    },
  });
}
