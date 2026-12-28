/**
 * ArtTag keys, checked once when a server starts (src/instrumentation.ts).
 *
 * Without NTAG424_MASTER_KEY_KMS_REF every NFC scan fails its key derivation
 * and the scan page shows "not found" (kms.ts throws, resolveTagScan's
 * readSafely falls back), and without QR_SIGNING_ED25519_SEED no QR ArtTag can
 * be created or verified. Both failures are silent until someone scans, so the
 * gap is reported at boot instead: logged and sent to the admins once. Like the
 * chain check next door (features/blockchain/startup-check.ts) it never stops
 * the server, since the rest of the site still works.
 *
 * Only a production server is checked. `next build` (NEXT_PHASE), dev and the
 * test runs leave these keys unset on purpose, CI included; the laptop demo
 * checks them itself before it starts (scripts/demo/dev.mjs).
 */
import type { Env } from "@/features/blockchain/startup-check";

const KEYS = [
  { name: "NTAG424_MASTER_KEY_KMS_REF", bytes: 16, use: "NFC tag scans cannot be verified and show as not found" },
  { name: "QR_SIGNING_ED25519_SEED", bytes: 32, use: "QR ArtTags cannot be created or verified" },
] as const;

/** Does this environment serve real ArtTag scans? */
export function tagKeysRequired(env: Env): boolean {
  return env.NODE_ENV === "production" && env.NEXT_PHASE !== "phase-production-build";
}

/** One line per missing or malformed key. Never includes the value. */
export function tagKeyProblems(env: Env): string[] {
  if (!tagKeysRequired(env)) return [];
  const problems: string[] = [];
  for (const key of KEYS) {
    const value = env[key.name] ?? "";
    if (value === "") {
      problems.push(`${key.name} is not set: ${key.use}.`);
    } else if (!new RegExp(`^[0-9a-fA-F]{${key.bytes * 2}}$`).test(value)) {
      problems.push(`${key.name} must be ${key.bytes} bytes of hex (${key.bytes * 2} characters): ${key.use}.`);
    }
  }
  return problems;
}

/** Run once at server start: log and alert on a problem, never throw. */
export async function reportTagKeyStartup(
  env: Env,
  alert: (key: string, subject: string, body: string) => Promise<void>,
): Promise<string[]> {
  const problems = tagKeyProblems(env);
  if (problems.length === 0) return problems;
  console.error(JSON.stringify({ level: "alert", key: "art-tag-keys.startup", problems }));
  try {
    await alert(
      `art-tag-keys.startup:${problems.join("|")}`,
      "ArtTag scans are failing: keys missing",
      `${problems.join(" ")} Set the key in the deployment's environment (generate with openssl rand -hex 16 for the NTAG424 key, openssl rand -hex 32 for the QR seed) and never rotate it once tags are out, or every printed tag stops verifying.`,
    );
  } catch (error) {
    console.error("[art-tags] could not alert admins about the tag keys", error);
  }
  return problems;
}
