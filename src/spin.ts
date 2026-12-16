import { SPIN_EVERY_MS } from "./constants.js";
import { finite, clampNum } from "./sanitize.js";

// The wheel's free spin (client WHEEL): the clock is the server's, so a changed device clock or an
// edited save can't bring it forward. Spins bought with Coins or banked from codes and the prize
// itself are the client's, like the rest of its progress.
export interface SpinState {
  nextFreeSpin: number; // epoch ms, 0 = ready
}

// A saved doc's clock (none = ready). One further ahead than an interval can only be bad: cap it.
export function readSpin(doc: { nextFreeSpin?: unknown } | null, now: number): SpinState {
  return { nextFreeSpin: finite(doc?.nextFreeSpin) ? clampNum(doc.nextFreeSpin as number, now + SPIN_EVERY_MS) : 0 };
}

// Takes the free spin when it is ready, and restarts the clock.
export function claimSpin(s: SpinState, now: number): boolean {
  if (now < s.nextFreeSpin) return false;
  s.nextFreeSpin = now + SPIN_EVERY_MS;
  return true;
}
