// Keep in step with the client's src/config.js by hand.
export const ROOM_MAX_CLIENTS = 20;

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`), relayed so other players can draw it.
export const PFP_MAX_LEN = 512;
// Presence (presence.ts): the Bloxity avatar JSON relayed for the others to draw, and the pose
// bounds (position within +-`xy` m, speed in m/s).
export const AVATAR_MAX_LEN = 3000;
// Carried bricks, one character each (client site/carry.js MAX = 72).
export const CARRY_PATTERN = /^[a-z1-3]{0,72}$/;
export const POSE_BOUNDS = { xy: 5000, speed: 2000 };

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 128 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Upper bounds for saved values (client save.js `profile`), so a forged payload cannot store a
// bogus number. Generous ceilings, not game rules.
export const CURRENCY_MAX = 1e15; // Coins, Wins
export const COUNT_MAX = 1e9; // levels, counters
export const PLAY_SECONDS_MAX = 31_536_000; // ~1 year
export const OWNED_MAX = 256; // ids per owned list (trowels, machines, classes, tools, codes...)
export const PETS_MAX = 1000;

// Daily reward (client DAILY / DAILY_REWARDS): a claim every DAILY_COOLDOWN_MS; a gap longer than
// DAILY_RESET_MS restarts the streak. DAILY_DAYS = the rewards in one cycle.
export const DAILY_DAYS = 7;
export const DAILY_COOLDOWN_MS = 20 * 60 * 60 * 1000;
export const DAILY_RESET_MS = 48 * 60 * 60 * 1000;

// Spin wheel (client WHEEL.freeEveryMinutes): one free spin per interval.
export const SPIN_EVERY_MS = 15 * 60 * 1000;

// Ids from the client's catalogs (pets, tools, trowels, codes...) and its pet uids: slugs, so
// nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// The client's per-browser fallback id for players who are not signed in to Bloxity.
// Guests are never persisted.
export const GUEST_ID_PREFIX = "guest-";

// Team lobbies on the hub's build pads (lobby.ts). Pad ids and team caps match the client's
// BUILD_PADS (id, max: every pad takes Solo..Squad); difficulties match its LOBBY.difficulties ids.
export const LOBBY_PADS: Record<string, { max: number }> = {
  cottage: { max: 4 },
  bungalow: { max: 4 },
  villa: { max: 4 },
  penthouse: { max: 4 },
  mansion: { max: 4 },
  castle: { max: 4 },
};
export const LOBBY_DIFFICULTIES = ["normal", "medium", "hard"] as const;
export type LobbyDifficulty = (typeof LOBBY_DIFFICULTIES)[number];
// The host has this long to pick a mode before the pad frees up again.
export const LOBBY_CONFIG_MS = 45_000;
// Countdown once a mode is picked; a join pushes it back to at least LOBBY_JOIN_MS, and a full
// team (or a solo pick) cuts it to LOBBY_FULL_MS.
export const LOBBY_START_MS = 10_000;
export const LOBBY_JOIN_MS = 5_000;
export const LOBBY_FULL_MS = 3_000;
// How often the room checks lobby timers.
export const LOBBY_TICK_MS = 200;
// Bloxity friend ids a `padJoin` may carry (Friends only lobbies).
export const LOBBY_FRIENDS_MAX = 500;

// Shared build sites (site.ts): one per team that left a pad together, keyed by teamId.
export const SITE_MAX_PIECES = 4000; // a plan bigger than this is refused
export const SITE_MAX_LAYERS = 400;
export const SITE_MAX_STAGES = 400; // the client gates layer by layer: its layer ends are its stages
export const SITE_LAY_MIN_MS = 15; // per member: faster lays are refused. The fastest kit lays every ~25 ms (0.34 s / x4 tool x1.4 class x2.4 machine), so this leaves room for timing jitter while a client still can't finish the house in one burst
export const SITE_KINDS = 4; // brick kinds a lay may carry: 0 plain, 1 gold, 2 diamond, 3 rainbow
export const SITE_SHARED = 255; // owner of a piece anyone in the team may lay (heavy pieces)
export const SITE_NOBODY = 254; // owner of a piece nobody is assigned (no active member)
// Idle members: warned after SITE_AFK_WARN_MS without a lay or `siteBusy`, and their open pieces
// handed to the others after SITE_AFK_DROP_MS (they rejoin the split at the next stage once active).
export const SITE_AFK_WARN_MS = 45_000;
// A member whose connection drops (past the room's reconnect window, or a fresh join on the same
// account) may take their slot back for this long; a site nobody is in is kept that long too.
export const SITE_REJOIN_MS = 180_000;
export const SITE_AFK_DROP_MS = 90_000;
// A member whose share of the laid pieces reaches this fraction of an even split gets the full reward.
export const SITE_FULL_SHARE = 0.6;
// Team Stack (client SITE.stack): the pallet holds at most SITE_STACK_MAX bricks; one drop / take
// moves at most SITE_STACK_MOVE_MAX (a full backpack of the best tool).
export const SITE_STACK_MAX = 80;
export const SITE_STACK_MOVE_MAX = 60;

// --- Bloxity (identity.ts, bloxity.ts) ----------------------------------
export const BLOXITY_API_URL = process.env.BLOXITY_API_URL || "https://api.bloxity.io";
export const GAME_SLUG = process.env.BLOXITY_GAME_SLUG || "brick-a-house";
export const EMOTE_ID_PATTERN = /^[a-f0-9]{24}$/i;

// The player stats shown on Bloxity; keys are permanent and match the client's `stats` message.
export const STATS = [
  { key: "houses_built", label: "Houses built", type: "number", max: 1e9 },
  { key: "bricks_laid", label: "Bricks laid", type: "number", max: 1e9 },
  { key: "wins", label: "Wins", type: "number", max: 1e9 },
  { key: "pets_hatched", label: "Pets hatched", type: "number", max: 1e9 },
  { key: "playtime", label: "Time played", type: "seconds", max: PLAY_SECONDS_MAX },
];

// Badge keys are permanent. `stat` / `atLeast` are this server's award rule.
export const BADGES = [
  { key: "first_house", name: "Home Sweet Home", description: "Finish your first house", icon: "\u{1F3E0}", rarity: "common", stat: "houses_built", atLeast: 1 },
  { key: "ten_houses", name: "Street Builder", description: "Finish 10 houses", icon: "\u{1F3D8}", rarity: "rare", stat: "houses_built", atLeast: 10 },
  { key: "bricks_1000", name: "Thousand Bricks", description: "Lay 1,000 bricks", icon: "\u{1F9F1}", rarity: "uncommon", stat: "bricks_laid", atLeast: 1000 },
  { key: "first_pet", name: "Site Buddy", description: "Hatch a pet", icon: "\u{1F95A}", rarity: "common", stat: "pets_hatched", atLeast: 1 },
  { key: "wins_50", name: "Master Builder", description: "Earn 50 Wins", icon: "\u{1F3C6}", rarity: "epic", stat: "wins", atLeast: 50 },
];

// Game event knobs Bloxity may turn up for a while; the client multiplies its rewards by them.
export const EVENT_KNOBS = [
  { key: "coins_mult", kind: "multiplier", group: "reward", role: "coins", label: "Coins", describe: "Multiplies every Coins reward", min: 1, max: 3, step: 0.5, default: 1, tags: ["generous", "weekend", "any"] },
  { key: "wins_mult", kind: "multiplier", group: "reward", label: "Wins", describe: "Multiplies Wins for finishing a house", min: 1, max: 3, step: 1, default: 1, tags: ["generous", "competitive", "weekend"] },
];

// --- Score checks (referee.ts) -------------------------------------------
// The client's SITE_HOUSES wins, with a floor on how fast each can really be built.
export const HOUSES: Record<string, { wins: number; minSeconds: number }> = {
  cottage: { wins: 1, minSeconds: 10 },
  bungalow: { wins: 2, minSeconds: 15 },
  villa: { wins: 3, minSeconds: 20 },
  penthouse: { wins: 5, minSeconds: 30 },
  mansion: { wins: 8, minSeconds: 45 },
  castle: { wins: 12, minSeconds: 60 },
};
export const DIFFICULTY_MULT: Record<string, number> = { normal: 1, medium: 2.25, hard: 4.5 }; // client LOBBY.difficulties
export const BRICKS_PER_S = 30; // beyond the best tool, class and machine together
export const WIN_BONUS_EVERY_S = 300; // Wins from the wheel and codes: at most one per this much play
export const STATS_GAP_MAX_S = 30; // playtime counted between two `stats` messages (sent every 20 s)

// Leaderboards reported by the server (ids match the client's LEADERBOARDS).
export const BOARDS = [
  { id: "wins", label: "Most Wins", order: "desc", mode: "best", format: "number", reset: "none", key: "wins" },
  { id: "fastest", label: "Fastest Build", order: "asc", mode: "best", format: "time", reset: "none", key: "fastest" },
  { id: "playtime", label: "Most Playtime", order: "desc", mode: "best", format: "time", reset: "none", key: "playtime" },
  { id: "houses", label: "Houses Built", order: "desc", mode: "best", format: "number", reset: "none", key: "houses" },
  { id: "bricks", label: "Bricks Laid", order: "desc", mode: "best", format: "compact", reset: "none", key: "bricks" },
] as const;

// --- Ads (ads.ts, videoItems.ts) -----------------------------------------
export const AD_PLACEMENTS = ["free-spin", "double-coins", "double-house"];
// What each grants is the client's job (config.js VIDEO_GRANTS, same ids). Ids are permanent.
export const VIDEO_ITEMS = [
  { id: "coin-crate", name: "Coin Crate", description: "2,000 Coins", videos: 2, kind: "repeatable", best: false },
  { id: "cash-rush", name: "Cash Rush", description: "Double Coins for 30 minutes", videos: 3, kind: "timed", best: false },
  { id: "panda-pal", name: "Panda Pal", description: "A Panda pet, yours to keep", videos: 5, kind: "permanent", best: true },
];
