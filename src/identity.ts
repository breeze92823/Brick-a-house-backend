// Who a connection really is. The client's `userId` is never trusted: it sends its Bloxity token and
// Bloxity says whose it is (https://docs.bloxity.io/#html5, "Server identity"). No token, a bad
// one or an unreachable API = a guest, who is never saved, ranked or awarded anything.
import { BLOXITY_API_URL, GAME_SLUG } from "./constants.js";

export type Verifier = (token: string, claimedId: string) => Promise<string>;

const bloxityVerify: Verifier = async (token) => {
  if (!token) return "";
  try {
    const res = await fetch(`${BLOXITY_API_URL}/v1/auth/game-token/verify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ gameSlug: GAME_SLUG }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return "";
    const data = (await res.json()) as { valid?: boolean; user?: { _id?: unknown } };
    const id = data?.valid === false ? "" : data?.user?._id;
    return typeof id === "string" ? id : "";
  } catch (err) {
    console.warn("[identity] token verify failed", err);
    return "";
  }
};

let verifier = bloxityVerify;

export const verifyUser = (token: unknown, claimedId: unknown): Promise<string> =>
  verifier(typeof token === "string" ? token : "", typeof claimedId === "string" ? claimedId : "");

// Test-only seam: tests have no Bloxity tokens.
export function __setVerifierForTest(fake: Verifier | null): void {
  verifier = fake ?? bloxityVerify;
}
