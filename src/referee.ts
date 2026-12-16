// Server checks on scores. The game is played in the browser, so these are limits, not proof: what
// a player reports is only believed up to what the server's own clock allows.
//  - playtime is measured here (time between the player's `stats` messages)
//  - houses, Wins from houses and the fastest build are timed here (`buildStart` / `buildDone`)
//  - bricks, pets and extra Wins are capped by a rate over the measured playtime
// Leaderboards, badges and player stats only ever see these checked numbers.
import { BRICKS_PER_S, HOUSES, DIFFICULTY_MULT, PLAY_SECONDS_MAX, STATS_GAP_MAX_S, WIN_BONUS_EVERY_S } from "./constants.js";

export interface Scores {
  playtime: number; // s
  houses: number;
  houseWins: number;
  bricks: number;
  wins: number;
  pets: number;
  fastest: number; // s, 0 = none
}
export interface Referee {
  scores: Scores;
  seenAt: number; // ms of the last `stats` message, 0 = none this session
  build: { house: string; difficulty: string; at: number } | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

export function createReferee(stored?: Partial<Scores> | null): Referee {
  const s = (stored ?? {}) as Partial<Scores>;
  return {
    scores: { playtime: num(s.playtime), houses: num(s.houses), houseWins: num(s.houseWins), bricks: num(s.bricks), wins: num(s.wins), pets: num(s.pets), fastest: num(s.fastest) },
    seenAt: 0,
    build: null,
  };
}

// `stats` { bricks_laid, wins, pets_hatched }: the client's claims, clamped. Scores never go down.
export function report(r: Referee, msg: unknown, now: number): Scores {
  const m = (msg && typeof msg === "object" ? msg : {}) as Record<string, unknown>;
  const s = r.scores;
  if (r.seenAt) s.playtime = Math.min(PLAY_SECONDS_MAX, s.playtime + Math.min(STATS_GAP_MAX_S, Math.max(0, now - r.seenAt) / 1000));
  r.seenAt = now;
  const raise = (old: number, claim: unknown, cap: number) => Math.max(old, Math.floor(Math.min(num(claim), cap)));
  s.bricks = raise(s.bricks, m.bricks_laid, 500 + s.playtime * BRICKS_PER_S);
  s.wins = raise(s.wins, m.wins, s.houseWins + 1 + Math.floor(s.playtime / WIN_BONUS_EVERY_S));
  s.pets = raise(s.pets, m.pets_hatched, 3 + s.houses + Math.floor(s.playtime / 30));
  return s;
}

export function buildStart(r: Referee, msg: unknown, now: number): void {
  const m = (msg && typeof msg === "object" ? msg : {}) as { house?: unknown; difficulty?: unknown };
  const house = typeof m.house === "string" && Object.hasOwn(HOUSES, m.house) ? m.house : "";
  const difficulty = typeof m.difficulty === "string" && Object.hasOwn(DIFFICULTY_MULT, m.difficulty) ? m.difficulty : "normal";
  r.build = house ? { house, difficulty, at: now } : null;
}

// True when the build counts: one that was started and took at least the house's minimum time.
export function buildDone(r: Referee, now: number, winsMult = 1): boolean {
  const b = r.build;
  r.build = null;
  if (!b) return false;
  const seconds = (now - b.at) / 1000;
  const h = HOUSES[b.house];
  if (seconds < h.minSeconds) return false;
  const s = r.scores;
  s.houses += 1;
  const wins = Math.max(1, Math.round(h.wins * DIFFICULTY_MULT[b.difficulty] * winsMult));
  s.houseWins += wins;
  s.wins += wins;
  s.fastest = s.fastest ? Math.min(s.fastest, seconds) : seconds;
  return true;
}
