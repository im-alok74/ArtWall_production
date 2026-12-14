/**
 * WaaS tiers (Bible §12). Display only: the revenue-share rate a venue
 * actually earns comes from commission policy, never from this file.
 * Its own module because a "use server" file may only export async functions.
 */
export const WAAS_TIERS = ["basic", "pro", "enterprise"] as const;
export type WaasTier = (typeof WAAS_TIERS)[number];

export const WAAS_TIER_LABELS: Record<WaasTier, { name: string; price: string; share: string }> = {
  basic: { name: "Basic", price: "Free", share: "2.5% of sales from your walls" },
  pro: { name: "Pro", price: "Rs 999 a month", share: "5% of sales from your walls" },
  enterprise: { name: "Enterprise", price: "Rs 4,999 a month", share: "8% of sales from your walls" },
};
