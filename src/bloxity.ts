// The server half of the Bloxity integrations that need the report token: badges, player stats and
// game events (https://docs.bloxity.io/#html5). Legion injects BLOXITY_REPORT_TOKEN and
// BLOXITY_GAME_ID; without them (local dev, tests) everything here does nothing.
//
// The numbers behind stats and badges come from the client's `stats` message: progress lives in the
// browser, so like the rest of this game they are bounded here but not proven.
import { BADGES, BLOXITY_API_URL, BOARDS, EVENT_KNOBS, GAME_SLUG, STATS, VIDEO_ITEMS } from "./constants.js";
import type { Scores } from "./referee.js";
import type { ItemOverrides } from "./videoItems.js";

const TOKEN = process.env.BLOXITY_REPORT_TOKEN || "";
const GAME_ID = process.env.BLOXITY_GAME_ID || "";
export const reporting = () => !!(TOKEN && GAME_ID);

export type Stats = Record<string, number>;

async function call(path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${BLOXITY_API_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

// --- Player stats: batched, sent every minute -----------------------------
const pending = new Map<string, Stats>(); // user id -> latest values

export async function flushStats(): Promise<void> {
  if (!reporting() || !pending.size) return;
  const batch = [...pending].slice(0, 200);
  for (const [id] of batch) pending.delete(id);
  try {
    await call(`/v1/games/${GAME_ID}/stats`, {
      definitions: STATS.map(({ key, label, type }, i) => ({ key, label, type, sortOrder: i })),
      players: batch.map(([id, values]) => ({ userId: `legion_${id}`, values })),
    });
  } catch (err) {
    console.warn("[bloxity] stats report failed", err);
    for (const [id, values] of batch) if (!pending.has(id)) pending.set(id, values);
  }
}

// --- Badges ---------------------------------------------------------------
const owned = new Map<string, Set<string>>(); // user id -> badge keys held

// Every join (badge or not: it also counts players).
export async function loadBadges(userId: string): Promise<void> {
  if (!reporting() || !userId) return;
  try {
    const res = await call(`/v1/game-badges/hosted/${GAME_ID}/owned`, { userIds: [`legion_${userId}`] });
    const keys = res?.owned?.[`legion_${userId}`] ?? res?.owned?.[userId] ?? [];
    owned.set(userId, new Set(keys));
  } catch (err) {
    console.warn("[bloxity] badges owned failed", err);
  }
}

async function award(userId: string, values: Stats): Promise<void> {
  const have = owned.get(userId);
  if (!have) return; // not loaded yet: the next `stats` message tries again
  const earned = BADGES.filter((b) => !have.has(b.key) && (values[b.stat] ?? 0) >= b.atLeast);
  if (!earned.length) return;
  for (const b of earned) have.add(b.key);
  try {
    await call(`/v1/game-badges/hosted/${GAME_ID}/award`, {
      awards: earned.map((b) => ({ userId: `legion_${userId}`, key: b.key })),
    });
  } catch (err) {
    for (const b of earned) have.delete(b.key);
    console.warn("[bloxity] badge award failed", err);
  }
}

// Checked scores (referee.ts) -> player stats, badges and leaderboards.
export function recordScores(userId: string, sc: Scores): void {
  if (!reporting() || !userId) return;
  const values: Stats = { houses_built: sc.houses, bricks_laid: sc.bricks, wins: sc.wins, pets_hatched: sc.pets, playtime: Math.floor(sc.playtime) };
  pending.set(userId, values);
  void award(userId, values);
  for (const b of BOARDS) {
    const score = Math.floor(sc[b.key]);
    if (score > 0) ranked.set(`${b.id}:${userId}`, { board: b.id, userId: `legion_${userId}`, score });
  }
}

// --- Leaderboards: batched --------------------------------------------------
const ranked = new Map<string, { board: string; userId: string; score: number }>();

export async function flushScores(): Promise<void> {
  if (!reporting() || !ranked.size) return;
  const batch = [...ranked].slice(0, 200);
  for (const [k] of batch) ranked.delete(k);
  try {
    await call(`/v1/leaderboards/hosted/${GAME_ID}/report`, {
      boards: BOARDS.map(({ key, ...board }) => board),
      scores: batch.map(([, row]) => row),
    });
  } catch (err) {
    console.warn("[bloxity] leaderboard report failed", err);
    for (const [k, row] of batch) if (!ranked.has(k)) ranked.set(k, row);
  }
}

// --- Video items: declared once, then the live config is read every minute ----
let overrides: ItemOverrides = {};
export const itemOverrides = (): ItemOverrides => overrides;

async function pollVideoConfig(): Promise<void> {
  try {
    const res = await call(`/v1/video-rewards/${encodeURIComponent(GAME_SLUG)}`);
    overrides = Object.fromEntries((res?.config?.items ?? []).map((i: any) => [i.id, { videos: i.videos, enabled: i.enabled }]));
  } catch (err) {
    console.warn("[bloxity] video config failed", err); // keep the last good values
  }
}

// --- Game events ----------------------------------------------------------
export type Knobs = Record<string, number>;
let knobs: Knobs = {};
export const eventKnobs = (): Knobs => knobs;

// Retries until it succeeds: a failed declare would leave the feature off for this server's life.
function untilOk(name: string, fn: () => Promise<unknown>): void {
  fn().catch((err) => {
    console.warn(`[bloxity] ${name} failed, retrying in 30 s`, err);
    setTimeout(() => untilOk(name, fn), 30_000).unref();
  });
}

async function pollEvents(onChange: (k: Knobs) => void): Promise<void> {
  try {
    const res = await call(`/v1/game-events/hosted/${GAME_ID}/active?gameSlug=${encodeURIComponent(GAME_SLUG)}`);
    const next: Knobs = {};
    for (const k of EVENT_KNOBS) {
      const v = res?.knobs?.[k.key];
      if (typeof v === "number" && Number.isFinite(v)) next[k.key] = Math.min(k.max, Math.max(k.min, v));
    }
    if (JSON.stringify(next) !== JSON.stringify(knobs)) {
      knobs = next;
      onChange(knobs);
    }
  } catch (err) {
    console.warn("[bloxity] events poll failed", err); // keep the last good values
  }
}

const listeners = new Set<(k: Knobs) => void>();
export function onEventKnobs(fn: (k: Knobs) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let started = false;
// Once per process, from index.ts.
export function startBloxity(): void {
  if (started || !reporting()) return;
  started = true;
  untilOk("badge declare", () =>
    call(`/v1/game-badges/hosted/${GAME_ID}/declare`, {
      gameSlug: GAME_SLUG,
      badges: BADGES.map(({ key, name, description, icon, rarity }) => ({ key, name, description, icon, rarity })),
    }),
  );
  untilOk("event declare", () => call(`/v1/game-events/hosted/${GAME_ID}/declare`, { gameSlug: GAME_SLUG, knobs: EVENT_KNOBS }));
  untilOk("video declare", () => call(`/v1/video-rewards/hosted/${GAME_ID}/declare`, { gameSlug: GAME_SLUG, revive: false, items: VIDEO_ITEMS }));
  void pollVideoConfig();
  setInterval(() => void pollVideoConfig(), 60_000).unref();
  setInterval(() => void flushScores(), 20_000).unref();
  const poll = (): void => void pollEvents((k: Knobs): void => listeners.forEach((fn) => fn(k)));
  poll();
  setInterval(poll, 60_000).unref();
  setInterval(() => void flushStats(), 60_000).unref();
}
