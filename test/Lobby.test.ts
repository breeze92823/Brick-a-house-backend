import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { LobbyState, WorldState } from "../src/rooms/schema/WorldState.js";
import { LOBBY_CONFIG_MS, LOBBY_FULL_MS, LOBBY_JOIN_MS, LOBBY_START_MS } from "../src/constants.js";
import { claim, configure, due, join, leave, lobbyOf } from "../src/lobby.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const HOST = { name: "Ana", pfp: "" };

describe("lobby rules", () => {
  let lobbies: Map<string, LobbyState>;
  beforeEach(() => (lobbies = new Map()));

  it("lets the first player claim a free pad and refuses the rest", () => {
    assert.strictEqual(claim(lobbies, "villa", "a", HOST, 0), null);
    const l = lobbies.get("villa")!;
    assert.deepStrictEqual([l.host, l.hostName, l.phase, l.size, [...l.members]], ["a", "Ana", "configuring", 4, ["a"]]);
    assert.strictEqual(l.startsAt, LOBBY_CONFIG_MS);
    assert.strictEqual(claim(lobbies, "villa", "b", HOST, 0), "taken");
    assert.strictEqual(claim(lobbies, "bungalow", "a", HOST, 0), "busy", "one lobby per player");
    assert.strictEqual(claim(lobbies, "spaceship", "c", HOST, 0), "pad");
    assert.strictEqual(claim(lobbies, "__proto__", "c", HOST, 0), "pad");
  });

  it("only opens for joiners once the host picks a valid mode", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    const l = lobbies.get("villa")!;
    assert.strictEqual(join(lobbies, l, "b", 0, true), "configuring");
    assert.strictEqual(configure(l, "b", { size: 2 }, 0), "host");
    assert.strictEqual(configure(l, "a", { size: 5 }, 0), "size", "above the pad's max");
    assert.strictEqual(configure(l, "a", { size: 0 }, 0), "size");
    assert.strictEqual(configure(l, "a", { difficulty: "insane" }, 0), "difficulty");
    assert.strictEqual(l.phase, "configuring", "a refused pick changes nothing");
    assert.strictEqual(configure(l, "a", { size: 3, difficulty: "hard", friendsOnly: false }, 1000), null);
    assert.deepStrictEqual([l.phase, l.size, l.difficulty, l.startsAt], ["open", 3, "hard", 1000 + LOBBY_START_MS]);
  });

  it("fills up, pushes the countdown back on a join and cuts it when full", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    const l = lobbies.get("villa")!;
    configure(l, "a", { size: 3 }, 0);
    assert.strictEqual(join(lobbies, l, "b", LOBBY_START_MS - 1000, true), null);
    assert.strictEqual(l.startsAt, LOBBY_START_MS - 1000 + LOBBY_JOIN_MS, "pushed back to the join minimum");
    assert.strictEqual(join(lobbies, l, "b", 0, true), "busy");
    assert.strictEqual(join(lobbies, l, "c", 2000, true), null);
    assert.ok(l.startsAt <= 2000 + LOBBY_FULL_MS, "full: starts soon");
    assert.strictEqual(join(lobbies, l, "d", 2000, true), "full");
    assert.strictEqual(configure(l, "a", { size: 2 }, 2000), "size", "can't shrink below the members in");
  });

  it("starts a solo pick on the short countdown", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    configure(lobbies.get("villa")!, "a", { size: 1 }, 0);
    assert.strictEqual(lobbies.get("villa")!.startsAt, LOBBY_FULL_MS);
  });

  it("keeps Friends only lobbies to friends", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    const l = lobbies.get("villa")!;
    configure(l, "a", { size: 4, friendsOnly: true }, 0);
    assert.strictEqual(join(lobbies, l, "b", 0, false), "friends");
    assert.strictEqual(join(lobbies, l, "b", 0, true), null);
  });

  it("frees a member's slot, and dissolves when the host leaves", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    const l = lobbies.get("villa")!;
    configure(l, "a", { size: 4 }, 0);
    join(lobbies, l, "b", 0, true);
    join(lobbies, l, "c", 0, true);
    assert.deepStrictEqual(leave(lobbies, "b"), { lobby: l, dissolved: false });
    assert.deepStrictEqual([...l.members], ["a", "c"]);
    assert.strictEqual(leave(lobbies, "zzz"), null);
    assert.deepStrictEqual(leave(lobbies, "a"), { lobby: l, dissolved: true });
    assert.strictEqual(lobbies.size, 0);
    assert.strictEqual(lobbyOf(lobbies, "c"), undefined);
  });

  it("reports started and timed-out lobbies and frees their pads", () => {
    claim(lobbies, "villa", "a", HOST, 0);
    claim(lobbies, "bungalow", "b", HOST, 0);
    configure(lobbies.get("villa")!, "a", { size: 2 }, 0);
    assert.deepStrictEqual(due(lobbies, LOBBY_START_MS - 1), { started: [], expired: [] });
    const r = due(lobbies, LOBBY_CONFIG_MS);
    assert.deepStrictEqual([r.started.map((l) => l.pad), r.expired.map((l) => l.pad)], [["villa"], ["bungalow"]]);
    assert.strictEqual(lobbies.size, 0);
  });
});

describe("lobby messages", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("gives a contested pad to one player, syncs it and starts the whole team", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Ana" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Ben" });
    await sleep(50);
    const denied: unknown[] = [];
    b.onMessage("padDenied", (m) => denied.push(m));
    a.send("padClaim", { pad: "bungalow" });
    b.send("padClaim", { pad: "bungalow" });
    await sleep(100);
    const l = room.state.lobbies.get("bungalow")!;
    assert.strictEqual(l.host, a.sessionId);
    assert.deepStrictEqual(denied, [{ pad: "bungalow", reason: "taken" }]);
    assert.strictEqual((b.state as any).lobbies.get("bungalow").hostName, "Ana", "the others see who holds it");

    const started: any[] = [];
    a.onMessage("startGame", (m) => started.push(m));
    b.onMessage("startGame", (m) => started.push(m));
    a.send("padConfig", { size: 2, difficulty: "medium", friendsOnly: false });
    await sleep(50);
    b.send("padJoin", { pad: "bungalow" });
    await sleep(LOBBY_FULL_MS + 500);
    assert.strictEqual(started.length, 2, "both members start");
    assert.strictEqual(started[0].teamId, started[1].teamId);
    assert.deepStrictEqual(started[0].members.map((m: any) => m.name), ["Ana", "Ben"]);
    assert.strictEqual(started[0].difficulty, "medium");
    assert.strictEqual(room.state.lobbies.size, 0, "the pad is free again");
  });

  it("dissolves the lobby when the host disconnects", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a" });
    const b = await colyseus.connectTo(room, { userId: "guest-b" });
    await sleep(50);
    const ended: unknown[] = [];
    b.onMessage("lobbyEnded", (m) => ended.push(m));
    a.send("padClaim", { pad: "villa" });
    await sleep(50);
    a.send("padConfig", { size: 4 });
    await sleep(50);
    b.send("padJoin", { pad: "villa" });
    await sleep(50);
    await a.leave(true);
    await sleep(100);
    assert.strictEqual(room.state.lobbies.size, 0);
    assert.deepStrictEqual(ended, [{ pad: "villa", reason: "host" }]);
  });
});
