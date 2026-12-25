"use server";

import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { POST_AUTH_DESTINATION } from "@/config/site";
import { recordSignupConsent } from "@/features/onboarding/record-signup-consent";
import {
  consentStepReturnPath,
  hasSignupConsent,
  SIGNUP_CONSENT_REQUIRED_MESSAGE,
} from "@/features/onboarding/signup-consent";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db/index";
import { user } from "@/lib/db/schema";
import {
  attempt,
  parseInput,
  PreconditionError,
  readSafely,
  type Result,
} from "@/features/physical-wall/actions/shared";

async function getUserId() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) throw new PreconditionError("Sign in first.");
  return session.user.id;
}

const PERSONAS = ["artist", "curator", "buyer"] as const;
export type OnboardingPersona = (typeof PERSONAS)[number];

const personaSchema = z.object({ persona: z.enum(PERSONAS) });

/**
 * Record the one-time "What brings you to ArtWall?" answer.
 *
 * Idempotent on purpose: once set, calling this again (a double submit, a
 * replayed request) just rewrites the same or a later choice rather than
 * erroring — there is no business reason to forbid someone from revisiting
 * /welcome and picking differently before it has routed them anywhere.
 */
export async function setOnboardingPersona(
  raw: z.input<typeof personaSchema>
): Promise<Result<OnboardingPersona>> {
  return attempt("setOnboardingPersona", async () => {
    const input = parseInput(personaSchema, raw);
    const userId = await getUserId();
    await db.update(user).set({ onboardingPersona: input.persona }).where(eq(user.id, userId));
    return input.persona;
  });
}

/** Null means "not yet asked" - see db/migrations/0060_user_onboarding_persona.sql. */
export async function getOnboardingPersona(): Promise<OnboardingPersona | null> {
  return readSafely("getOnboardingPersona", null, async () => {
    const userId = await getUserId();
    const [row] = await db
      .select({ onboardingPersona: user.onboardingPersona })
      .from(user)
      .where(eq(user.id, userId));
    return (row?.onboardingPersona as OnboardingPersona | null) ?? null;
  });
}

const accountConsentSchema = z.object({
  // Only the boolean itself counts: an untouched box, "on" or a missing field
  // is not an affirmative act (Bible §121).
  consent: z.unknown().refine(hasSignupConsent, { error: SIGNUP_CONSENT_REQUIRED_MESSAGE }),
  next: z.string().optional(),
});

/**
 * The consent step (/consent): the signed-in person ticks the account box.
 *
 * Records the `account` consent for the account in the verified session, never
 * for an id sent by the client, against the current notice version. Safe to
 * submit twice: a live consent is left as it is. Returns where to go next, a
 * same-site path only.
 */
export async function giveAccountConsent(raw: {
  consent: unknown;
  next?: string;
}): Promise<Result<string>> {
  return attempt("giveAccountConsent", async () => {
    const input = parseInput(accountConsentSchema, raw);
    const userId = await getUserId();
    await recordSignupConsent(userId);
    return consentStepReturnPath(input.next) ?? POST_AUTH_DESTINATION;
  });
}
