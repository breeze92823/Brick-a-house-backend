// Server check of a rewarded ad: the client's showRewarded() hands it a single-use token, and only
// Bloxity can say whether it is real (https://docs.bloxity.io/#html5, "Ad breaks and ads").
import { BLOXITY_API_URL, GAME_SLUG } from "./constants.js";

export interface AdCheck {
  valid: boolean;
  userId?: string | null; // Bloxity account, null for a guest
  placement?: string;
  reason?: string;
}
export type AdVerifier = (token: string) => Promise<AdCheck>;

const bloxityVerify: AdVerifier = async (rewardToken) => {
  try {
    const res = await fetch(`${BLOXITY_API_URL}/v1/ads/reward/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gameSlug: GAME_SLUG, rewardToken }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok ? ((await res.json()) as AdCheck) : { valid: false, reason: "error" };
  } catch (err) {
    console.warn("[ads] verify failed", err);
    return { valid: false, reason: "error" };
  }
};

let verifier = bloxityVerify;

// True only for a real, unused token of this placement watched by this player ("" = guest).
export async function checkAd(token: unknown, placement: string, userId: string): Promise<boolean> {
  if (typeof token !== "string" || !token || token.length > 2048) return false;
  const r = await verifier(token);
  return r.valid === true && r.placement === placement && (!r.userId || r.userId === userId);
}

// Test-only seam.
export function __setAdVerifierForTest(fake: AdVerifier | null): void {
  verifier = fake ?? bloxityVerify;
}
