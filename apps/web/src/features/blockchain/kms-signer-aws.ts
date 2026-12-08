import "server-only";

import { GetPublicKeyCommand, KMSClient, SignCommand } from "@aws-sdk/client-kms";

import type { KmsSigner } from "@/features/blockchain/kms-signer";

/**
 * AWS KMS signer. The key must be ECC_SECG_P256K1 with usage SIGN_VERIFY (create it in
 * ap-south-1). Credentials come from the standard AWS chain (env / role), never from this
 * repo. The IAM policy needs only kms:Sign and kms:GetPublicKey on that one key.
 */
export function awsKmsSigner(keyId: string, region: string | undefined = process.env.AWS_REGION): KmsSigner {
  const client = new KMSClient({ region });
  return {
    async publicKey() {
      const r = await client.send(new GetPublicKeyCommand({ KeyId: keyId }));
      if (!r.PublicKey) throw new Error("KMS returned no public key");
      return r.PublicKey;
    },
    async signDigest(digest) {
      const r = await client.send(
        new SignCommand({ KeyId: keyId, Message: digest, MessageType: "DIGEST", SigningAlgorithm: "ECDSA_SHA_256" }),
      );
      if (!r.Signature) throw new Error("KMS returned no signature");
      return r.Signature;
    },
  };
}
