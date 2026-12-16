import { DAILY_COOLDOWN_MS, DAILY_DAYS, DAILY_RESET_MS } from "./constants.js";
import type { PlayerDoc } from "./db.js";

// Daily Reward (client DAILY in config.js) on the SERVER's clock: a claim every DAILY_COOLDOWN_MS,
// walking through DAILY_DAYS rewards; a gap over DAILY_RESET_MS starts again at day 1. The client
// never writes these fields: it asks (`claimDaily`) and only grants the reward on ok.
export interface DailyState {
  lastDaily: number; // epoch ms of the last claim, 0 = never
  dailyStreak: number; // days claimed in a row
}

export function readDaily(doc: Partial<PlayerDoc> | null, now = Date.now()): DailyState {
  const last = Number(doc?.lastDaily);
  const streak = Number(doc?.dailyStreak);
  return {
    lastDaily: Number.isFinite(last) && last > 0 ? Math.min(last, now) : 0,
    dailyStreak: Number.isInteger(streak) && streak > 0 ? streak : 0,
  };
}

// Claims today's reward: its day index (0-based), or -1 while it is still cooling down.
export function claimDaily(s: DailyState, now = Date.now()): number {
  if (now - s.lastDaily < DAILY_COOLDOWN_MS) return -1;
  if (now - s.lastDaily > DAILY_RESET_MS) s.dailyStreak = 0;
  const day = s.dailyStreak % DAILY_DAYS;
  s.dailyStreak++;
  s.lastDaily = now;
  return day;
}
