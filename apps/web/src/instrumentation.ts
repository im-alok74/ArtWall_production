/**
 * Next.js runs register() once when a server instance starts. Settings that
 * would break NFC binds (features/blockchain/startup-check.ts) or ArtTag scans
 * (features/art-tags/startup-check.ts) are reported here (logged, admins
 * alerted once) instead of waiting for a user's bind or scan to fail; they
 * never stop the server. Node runtime only: the edge runtime never queues
 * chain writes or verifies a tag.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const alert = async (key: string, subject: string, body: string) => {
    const { alertAdmins } = await import("@/features/physical-wall/notifications");
    await alertAdmins(key, subject, body);
  };
  const { reportChainStartup } = await import("@/features/blockchain/startup-check");
  await reportChainStartup(process.env, alert);
  const { reportTagKeyStartup } = await import("@/features/art-tags/startup-check");
  await reportTagKeyStartup(process.env, alert);
}
