import { COUNT_MAX, CURRENCY_MAX, ID_PATTERN, OWNED_MAX, PETS_MAX, PLAY_SECONDS_MAX } from "./constants.js";
import type { PlayerDoc, SavedPet } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function clampNum(v: number, max: number): number {
  return Math.min(max, Math.max(0, v));
}
export function clampInt(v: number, max: number, min = 0): number {
  return Math.min(max, Math.max(min, Math.floor(v)));
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

// Catalog ids: slug strings, no duplicates, bounded count.
export function sanitizeIds(raw: unknown, max = OWNED_MAX): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isId))].slice(0, max);
}

// Owned pets { uid, id }: slug ids, unique uids, at most PETS_MAX.
export function sanitizePets(raw: unknown): SavedPet[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, SavedPet>();
  for (const p of raw) {
    if (out.size >= PETS_MAX) break;
    if (isObject(p) && isId(p.uid) && isId(p.id)) out.set(p.uid, { uid: p.uid, id: p.id });
  }
  return [...out.values()];
}

// Upgrade levels { id: n }.
function sanitizeLevels(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObject(raw)) return out;
  for (const [id, n] of Object.entries(raw)) {
    if (Object.keys(out).length >= OWNED_MAX) break;
    if (isId(id) && finite(n)) out[id] = clampInt(n, COUNT_MAX);
  }
  return out;
}

// The client's `profile` (save.js), by kind of value. nextFreeSpin, lastDaily and dailyStreak are
// NOT here: the server owns them (spin.ts, daily.ts), so a save can't move them.
const AMOUNTS = ["coins", "wins", "coinsEarned"] as const;
const COUNTS = ["spins", "freeSpins", "housesBuilt", "bricksLaid", "hatched", "rebirths", "perfects", "shinies", "dropped", "stars", "tutorial"] as const;
const QUEST_SLOTS = 3; // client QUESTS: three quests at a time (questRound / questBase per slot)
const FLAGS = ["holdPlace", "toss", "music", "sfx"] as const;
const LISTS = ["trowels", "machines", "classes", "codes", "tools", "videoOwned"] as const;
const PICKS = ["equippedPet", "trowel", "machine", "className", "tool"] as const; // an id, or null = none

// The game is client-authoritative -- no server-side gameplay validation. What IS enforced:
// shape and bounds, so a malformed payload can never corrupt this player's own Mongo document.
// A forged number can only ever affect the sender's own save.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const k of AMOUNTS) if (finite(raw[k])) out[k] = clampNum(raw[k] as number, CURRENCY_MAX);
  for (const k of COUNTS) if (finite(raw[k])) out[k] = clampInt(raw[k] as number, COUNT_MAX);
  for (const k of FLAGS) if (typeof raw[k] === "boolean") out[k] = raw[k];
  for (const k of LISTS) if (raw[k] !== undefined) out[k] = sanitizeIds(raw[k]);
  for (const k of PICKS) if (raw[k] === null || isId(raw[k])) out[k] = raw[k];
  if (finite(raw.playtime)) out.playtime = clampNum(raw.playtime, PLAY_SECONDS_MAX);
  if (finite(raw.bestBuild)) out.bestBuild = clampNum(raw.bestBuild, PLAY_SECONDS_MAX);
  if (finite(raw.cashUntil)) out.cashUntil = clampNum(raw.cashUntil, Date.now() + PLAY_SECONDS_MAX * 1000);
  if (finite(raw.offerCycle)) out.offerCycle = Math.floor(raw.offerCycle);
  if (finite(raw.savedAt)) out.savedAt = clampNum(raw.savedAt, Number.MAX_SAFE_INTEGER);
  if (raw.pets !== undefined) out.pets = sanitizePets(raw.pets);
  if (raw.upgrades !== undefined) out.upgrades = sanitizeLevels(raw.upgrades);
  for (const k of ["questRound", "questBase"] as const) {
    const a = raw[k];
    if (Array.isArray(a)) out[k] = a.slice(0, QUEST_SLOTS).map((v) => (finite(v) ? clampInt(v, COUNT_MAX) : 0));
  }
  return out as Partial<PlayerDoc>;
}
