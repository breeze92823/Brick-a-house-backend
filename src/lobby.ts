import {
  LOBBY_CONFIG_MS,
  LOBBY_DIFFICULTIES,
  LOBBY_FULL_MS,
  LOBBY_JOIN_MS,
  LOBBY_PADS,
  LOBBY_START_MS,
  type LobbyDifficulty,
} from "./constants.js";
import { LobbyState } from "./rooms/schema/WorldState.js";

// Team lobbies on the hub's build pads. The server owns who holds which pad, so two players
// stepping on the same free pad can't both become its host. Pure rules over the room's `lobbies`
// map: WorldRoom.ts wires them to messages and its clock, test/Lobby.test.ts covers them.
//
// Flow: the first player on a free pad `claim`s it ("configuring": the pad shows red to the others
// while the host picks a mode). `configure` opens it ("open": joinable, counting down to
// `startsAt`). Others `join` until it is full. `due` reports lobbies whose countdown ran out
// (start them) and hosts who never picked (free the pad). A host leaving dissolves the lobby; a
// member leaving frees their slot.

// Why a request was refused (sent back as `padDenied` { pad, reason }).
export type Denied =
  | "pad" // unknown pad id
  | "busy" // the sender is already in a lobby
  | "taken" // the pad already has a lobby (claim)
  | "configuring" // the host is still picking (join)
  | "full"
  | "friends" // Friends only, and the sender isn't the host's friend
  | "host" // only the host may do this
  | "size" // team size out of range, or below the members already in
  | "difficulty";

// MapSchema<LobbyState> in the room; any Map works (the tests use plain ones too).
export type Lobbies = {
  get(key: string): LobbyState | undefined;
  set(key: string, value: LobbyState): unknown;
  delete(key: string): unknown;
  forEach(fn: (value: LobbyState, key: string) => void): void;
};

export function lobbyOf(lobbies: Lobbies, sessionId: string): LobbyState | undefined {
  let found: LobbyState | undefined;
  lobbies.forEach((l) => {
    if (!found && l.members.includes(sessionId)) found = l;
  });
  return found;
}

const isFull = (l: LobbyState) => l.members.length >= l.size;

export function claim(lobbies: Lobbies, pad: unknown, sessionId: string, host: { name: string; pfp: string }, now: number): Denied | null {
  if (typeof pad !== "string" || !Object.hasOwn(LOBBY_PADS, pad)) return "pad";
  if (lobbyOf(lobbies, sessionId)) return "busy";
  if (lobbies.get(pad)) return "taken";
  const l = new LobbyState();
  l.pad = pad;
  l.host = sessionId;
  l.hostName = host.name;
  l.hostPfp = host.pfp;
  l.phase = "configuring";
  l.size = LOBBY_PADS[pad].max;
  l.members.push(sessionId);
  l.startsAt = now + LOBBY_CONFIG_MS; // the host's deadline to pick
  lobbies.set(pad, l);
  return null;
}

// The host picks (or changes) the mode: { difficulty, size, friendsOnly }.
export function configure(lobby: LobbyState, sessionId: string, cfg: unknown, now: number): Denied | null {
  if (lobby.host !== sessionId) return "host";
  const c = (cfg ?? {}) as Record<string, unknown>;
  const difficulty = c.difficulty ?? lobby.difficulty;
  const size = c.size ?? lobby.size;
  if (typeof difficulty !== "string" || !LOBBY_DIFFICULTIES.includes(difficulty as LobbyDifficulty)) return "difficulty";
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > LOBBY_PADS[lobby.pad].max || (size as number) < lobby.members.length) return "size";
  lobby.difficulty = difficulty;
  lobby.size = size as number;
  if (typeof c.friendsOnly === "boolean") lobby.friendsOnly = c.friendsOnly;
  if (lobby.phase === "configuring") {
    lobby.phase = "open";
    lobby.startsAt = now + (isFull(lobby) ? LOBBY_FULL_MS : LOBBY_START_MS);
  } else if (isFull(lobby)) {
    lobby.startsAt = Math.min(lobby.startsAt, now + LOBBY_FULL_MS);
  }
  return null;
}

// `friendOk`: the sender listed the host's account among their friends (WorldRoom checks it).
export function join(lobbies: Lobbies, lobby: LobbyState, sessionId: string, now: number, friendOk: boolean): Denied | null {
  if (lobbyOf(lobbies, sessionId)) return "busy";
  if (lobby.phase !== "open") return "configuring";
  if (isFull(lobby)) return "full";
  if (lobby.friendsOnly && !friendOk) return "friends";
  lobby.members.push(sessionId);
  lobby.startsAt = isFull(lobby) ? Math.min(lobby.startsAt, now + LOBBY_FULL_MS) : Math.max(lobby.startsAt, now + LOBBY_JOIN_MS);
  return null;
}

// Takes the sender out of their lobby. A host leaving dissolves it (the caller tells the members
// and deletes nothing else: it is already gone from `lobbies`).
export function leave(lobbies: Lobbies, sessionId: string): { lobby: LobbyState; dissolved: boolean } | null {
  const lobby = lobbyOf(lobbies, sessionId);
  if (!lobby) return null;
  if (lobby.host === sessionId) {
    lobbies.delete(lobby.pad);
    return { lobby, dissolved: true };
  }
  lobby.members.splice(lobby.members.indexOf(sessionId), 1);
  return { lobby, dissolved: false };
}

// Lobbies whose timer ran out, removed from `lobbies`: `started` (countdown done: start the game)
// and `expired` (the host never picked a mode).
export function due(lobbies: Lobbies, now: number): { started: LobbyState[]; expired: LobbyState[] } {
  const started: LobbyState[] = [];
  const expired: LobbyState[] = [];
  lobbies.forEach((l) => {
    if (l.startsAt > now) return;
    (l.phase === "open" ? started : expired).push(l);
  });
  for (const l of [...started, ...expired]) lobbies.delete(l.pad);
  return { started, expired };
}
