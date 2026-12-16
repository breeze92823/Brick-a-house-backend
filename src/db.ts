import { MongoClient, type Collection } from "mongodb";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// The persisted client state: the client's `profile` (save.js), as sent by `saveProgress` (see
// sanitize.ts). Signed-in players only; the client also keeps a copy in localStorage for offline play.
export interface PlayerDoc {
  _id: string; // Bloxity user id -- see WorldRoom.ts (guests are never saved)
  username?: string; // display name as of the last save
  savedAt?: number; // the client's stamp of this save (it detects a save from another device by it)
  coins?: number;
  wins?: number;
  coinsEarned?: number;
  playtime?: number; // s
  bestBuild?: number; // s, 0 = none yet
  spins?: number; // wheel spins taken
  freeSpins?: number; // spins banked (codes, ads)
  cashUntil?: number; // epoch ms the x2 boost runs to
  pets?: SavedPet[];
  equippedPet?: string | null; // a pet uid
  trowels?: string[];
  trowel?: string | null;
  upgrades?: Record<string, number>; // id -> level
  machines?: string[];
  machine?: string;
  classes?: string[];
  className?: string;
  codes?: string[]; // redeemed
  tools?: string[];
  tool?: string;
  holdPlace?: boolean;
  toss?: boolean;
  housesBuilt?: number;
  bricksLaid?: number;
  offerCycle?: number;
  hatched?: number;
  videoOwned?: string[];
  music?: boolean;
  sfx?: boolean;
  rebirths?: number; // rebirths taken (each a permanent coin bonus)
  perfects?: number; // PERFECT lays, all time (quests)
  shinies?: number; // shiny bricks laid, all time (quests)
  dropped?: number; // bricks dropped on a Team Stack, all time (quests)
  stars?: number; // house rating stars earned, all time (quests)
  tutorial?: number; // build-site tutorial steps finished (the client's TUTORIAL.steps length = done)
  questRound?: number[]; // per quest slot: how many quests of that slot were claimed
  questBase?: number[]; // per quest slot: the stat's value when its current quest began
  // Written by the server only, never by saveProgress: the free spin clock (spin.ts) and the daily
  // reward streak (daily.ts).
  nextFreeSpin?: number; // epoch ms
  lastDaily?: number; // epoch ms of the last claim
  dailyStreak?: number; // days claimed in a row
  // Server only: checked scores (referee.ts) and video items (videoItems.ts).
  scores?: import("./referee.js").Scores;
  video?: import("./videoItems.js").VideoState;
  version: number;
  updatedAt: Date;
}

export interface SavedPet {
  uid: string;
  id: string; // client PETS key
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
