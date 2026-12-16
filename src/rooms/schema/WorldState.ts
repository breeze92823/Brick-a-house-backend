import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room. Durable progress lives in Mongo (src/db.ts).
// To sync something new about a player, add a field here and accept it in a WorldRoom message.
export const PlayerState = schema(
  {
    username: t.string().default(""), // client-reported Bloxity displayName/username, not validated
    signedIn: t.boolean().default(false), // has a Bloxity id: only signed-in players are saved
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none), for the lobby window
    // Presence (presence.ts, `pose` / `loadout` / `setAvatar`): what the others draw in the world.
    x: t.float64().default(0), // feet position
    y: t.float64().default(0),
    z: t.float64().default(0),
    yaw: t.float32().default(0), // heading, rad
    speed: t.float32().default(0), // m/s, drives the run animation
    world: t.string().default(""), // the world the player is in ("" = hub, "site-<teamId>" = a build site)
    emote: t.string().default(""), // Bloxity emote id being played, "" = none
    uid: t.string().default(""), // verified Bloxity id ("" = guest): matches chat lines and friends
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, skin }, "" = default
    pet: t.string().default(""), // equipped pet id (client PETS), "" = none
    carry: t.string().default(""), // carried bricks, bottom up: a letter = plain clay shade, 1..3 = shiny kind
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// A team forming on a hub build pad (lobby.ts), keyed by pad id in `lobbies`. The first player on a
// free pad is the host; others join once the host has picked a mode.
export const LobbyState = schema(
  {
    pad: t.string().default(""), // pad id (LOBBY_PADS)
    host: t.string().default(""), // host's sessionId
    hostName: t.string().default(""),
    hostPfp: t.string().default(""),
    phase: t.string().default("configuring"), // "configuring" (host picking) | "open" (joinable, counting down)
    difficulty: t.string().default("normal"), // LOBBY_DIFFICULTIES
    size: t.uint8().default(1), // team size the host picked, 1..pad max
    friendsOnly: t.boolean().default(false),
    members: t.array("string"), // sessionIds, host first
    startsAt: t.float64().default(0), // server ms: when it starts ("open"), or when an idle host times out ("configuring")
  },
  "LobbyState",
);
export type LobbyState = SchemaType<typeof LobbyState>;

// A team's shared build site (site.ts), keyed by teamId in `sites`. Pieces are the house plan's
// original indices (the client generates the plan from the house seed); `stageEnds` / the
// server's layer ends come from the first `sitePlan` a member sends.
export const SiteState = schema(
  {
    id: t.string().default(""), // teamId (startGame)
    house: t.string().default(""), // pad id
    difficulty: t.string().default("normal"),
    phase: t.string().default("waiting"), // "waiting" (no plan yet) | "building" | "done" | "smashed"
    crew: t.array("string"), // sessionIds in team order; "" once that member has left
    names: t.array("string"), // display names, kept after a member leaves (for the end panel)
    afk: t.array("boolean"), // per crew slot: idle (shown to the team) until active again
    counts: t.array("uint16"), // per crew slot: pieces laid this build
    pieces: t.uint16().default(0), // total pieces in the plan
    stageEnds: t.array("uint16"), // piece index each stage ends at (exclusive), last = pieces
    stage: t.uint16().default(0), // current stage (== stageEnds.length once done)
    owners: t.array("uint8"), // unused, always empty: anyone may lay any open piece (kept so older clients still decode)
    laid: t.array("uint16"), // piece ids in the order they were laid
    laidBy: t.array("uint8"), // crew slot per laid piece
    kinds: t.array("uint8"), // brick kind per laid piece (0 plain .. 3 rainbow)
    rebuilds: t.uint8().default(0), // how many times this team smashed and rebuilt
    smashBy: t.string().default(""), // sessionId that swung the wrecking ball
    stack: t.uint16().default(0), // plain bricks on the Team Stack pallet by the house (stackDrop / stackTake)
    aims: t.array("int16"), // per crew slot: the open piece id that member is aiming at (-1 = none; `siteAim`), drawn in their colour by teammates
  },
  "SiteState",
);
export type SiteState = SchemaType<typeof SiteState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    lobbies: t.map(LobbyState), // keyed by pad id
    sites: t.map(SiteState), // keyed by teamId
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
