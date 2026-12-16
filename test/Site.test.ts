import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { LOBBY_FULL_MS, SITE_REJOIN_MS, SITE_AFK_DROP_MS, SITE_AFK_WARN_MS, SITE_NOBODY, SITE_STACK_MAX } from "../src/constants.js";
import { abandoned, checkIdle, createSite, rejoinSite, lay, leaveSite, rebuild, rewards, setPlan, smash, stackDrop, stackTake, touch } from "../src/site.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

// 12 pieces: layer ends 4, 8, 12; stage 0 = the first layer, stage 1 = the other two.
const PLAN = { pieces: 12, layers: [4, 8, 12], stages: [4, 12] };
const crew = (...ids: string[]) => ids.map((id) => ({ id, name: id.toUpperCase(), key: `key-${id}` }));

function build(...ids: string[]) {
  const { site, rt } = createSite("team1", "villa", "hard", crew(...ids), 0);
  assert.strictEqual(setPlan(site, rt, PLAN), null);
  return { site, rt };
}

describe("site rules", () => {
  it("takes the first valid plan, then only the same one", () => {
    const { site, rt } = createSite("t", "villa", "normal", crew("a"), 0);
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, 0).denied, "plan", "nothing before a plan");
    for (const bad of [
      null,
      { pieces: 0, layers: [], stages: [] },
      { pieces: 12, layers: [4, 4, 12], stages: [12] }, // not increasing
      { pieces: 12, layers: [4, 8, 12], stages: [5, 12] }, // a stage ending mid-layer
      { pieces: 12, layers: [4, 8, 11], stages: [11] }, // doesn't end at `pieces`
      { pieces: 1e6, layers: [1e6], stages: [1e6] },
    ])
      assert.strictEqual(setPlan(site, rt, bad), "plan", JSON.stringify(bad));
    assert.strictEqual(site.phase, "waiting");
    assert.strictEqual(setPlan(site, rt, PLAN), null);
    assert.strictEqual(site.phase, "building");
    assert.strictEqual(setPlan(site, rt, PLAN), null, "a teammate's matching plan is fine");
    assert.strictEqual(setPlan(site, rt, { pieces: 12, layers: [6, 12], stages: [12] }), "plan");
  });

  it("gives a dropped player their slot back on a new session", () => {
    const { site, rt } = build("a");
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, 100).denied, null);
    // The connection drops past the reconnect window: the site waits for them.
    assert.strictEqual(leaveSite(site, rt, "a", 1000, false), false);
    assert.strictEqual(lay(site, rt, "a2", { id: 1 }, 2000).denied, "member");
    assert.strictEqual(rejoinSite(site, rt, "a2", "key-someone-else", 2000), -1);
    assert.strictEqual(rejoinSite(site, rt, "a2", "key-a", 2000), 0);
    assert.deepStrictEqual([...site.owners].slice(1), [0, 0, 0], "the open pieces are theirs again");
    assert.strictEqual(lay(site, rt, "a2", { id: 1 }, 2100).denied, null);
    assert.deepStrictEqual([...site.laid], [0, 1], "nothing laid is lost");
    // Nobody comes back: deleted once SITE_REJOIN_MS has passed.
    leaveSite(site, rt, "a2", 5000, false);
    assert.strictEqual(abandoned(site, rt, 5000 + SITE_REJOIN_MS - 1), false);
    assert.strictEqual(abandoned(site, rt, 5000 + SITE_REJOIN_MS), true);
  });

  it("takes a slot over from a stale session of the same player, never after leaving on purpose", () => {
    const { site, rt } = build("a", "b");
    assert.strictEqual(rejoinSite(site, rt, "a2", "key-a", 0), 0, "the old seat is still listed");
    assert.strictEqual(site.crew[0], "a2");
    assert.strictEqual(leaveSite(site, rt, "b", 0, true), false);
    assert.strictEqual(rejoinSite(site, rt, "b2", "key-b", 0), -1, "b went back to the hub");
    assert.strictEqual(leaveSite(site, rt, "a2", 0, true), true, "nobody left who could come back");
  });

  it("keeps a Team Stack: drops fill it up to the cap, takes pay the droppers back", () => {
    const { site, rt } = build("a", "b");
    assert.strictEqual(stackDrop(site, rt, "zz", { n: 5 }, 0), null, "not a member");
    assert.strictEqual(stackDrop(site, rt, "a", { n: 0 }, 0), null);
    assert.strictEqual(stackDrop(site, rt, "a", { n: "5" }, 0), null);
    assert.strictEqual(stackDrop(site, rt, "a", { n: 6 }, 0), 6);
    assert.strictEqual(stackDrop(site, rt, "b", { n: 4 }, 0), 4);
    assert.strictEqual(site.stack, 10);
    // b takes 8: the oldest 6 are a's (a is paid for them), then 2 of b's own (nobody is paid).
    const r = stackTake(site, rt, "b", { n: 8 }, 0)!;
    assert.strictEqual(r.got, 8);
    assert.deepStrictEqual([...r.helped], [[0, 6]]);
    assert.strictEqual(site.stack, 2);
    assert.strictEqual(stackTake(site, rt, "a", { n: 50 }, 0)!.got, 2, "only what is there");
    assert.strictEqual(stackTake(site, rt, "a", { n: 5 }, 0)!.got, 0);
    for (let i = 0; i < 3; i++) stackDrop(site, rt, "a", { n: 60 }, 0);
    assert.strictEqual(site.stack, SITE_STACK_MAX, "capped");
    assert.strictEqual(stackDrop(site, rt, "a", { n: 5 }, 0), 0, "full");
    site.phase = "done";
    assert.strictEqual(stackDrop(site, rt, "a", { n: 1 }, 0), null, "only while building");
  });

  it("splits every layer of the stage into one run per member", () => {
    const { site } = build("a", "b");
    assert.deepStrictEqual([...site.owners], [0, 0, 1, 1]);
  });

  it("only takes a member's own open pieces of the open stage, then opens the next", () => {
    const { site, rt } = build("a", "b");
    let t = 1000;
    assert.strictEqual(lay(site, rt, "zz", { id: 0 }, (t += 1000)).denied, "member");
    assert.strictEqual(lay(site, rt, "a", { id: 2 }, (t += 1000)).denied, "owner", "b's piece");
    assert.strictEqual(lay(site, rt, "a", { id: 5 }, (t += 1000)).denied, "stage", "the next stage is locked");
    assert.strictEqual(lay(site, rt, "a", { id: 99 }, (t += 1000)).denied, "stage");
    assert.strictEqual(lay(site, rt, "a", { id: 0, kind: 2 }, (t += 1000)).denied, null);
    assert.strictEqual(lay(site, rt, "a", { id: 1 }, t + 10).denied, "fast");
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, (t += 1000)).denied, "laid");
    assert.strictEqual(lay(site, rt, "a", { id: 1 }, (t += 1000)).denied, null);
    assert.strictEqual(lay(site, rt, "b", { id: 2 }, (t += 1000)).denied, null);
    const r = lay(site, rt, "b", { id: 3, kind: 9 }, (t += 1000));
    assert.deepStrictEqual(r, { denied: null, stageDone: 0 });
    assert.strictEqual(site.stage, 1);
    assert.deepStrictEqual([...site.owners], [0, 0, 1, 1, 0, 0, 1, 1], "both layers of stage 1 split");
    assert.deepStrictEqual([...site.laid], [0, 1, 2, 3]);
    assert.deepStrictEqual([...site.laidBy], [0, 0, 1, 1]);
    assert.deepStrictEqual([...site.kinds], [2, 0, 0, 0], "a bad kind lays as plain");
    assert.deepStrictEqual([...site.counts], [2, 2]);
  });

  it("finishes the house and pays by contribution", () => {
    const { site, rt } = build("a", "b");
    let t = 1000;
    for (let id = 0; id < 12; id++) {
      const who = site.owners[id - (site.stage ? 4 : 0)] === 0 ? "a" : "b";
      const r = lay(site, rt, who, { id }, (t += 1000));
      assert.strictEqual(r.denied, null, `piece ${id}`);
      if (id === 11) assert.strictEqual(r.houseDone, true);
    }
    assert.strictEqual(site.phase, "done");
    assert.deepStrictEqual(
      rewards(site).map((r) => [r.sessionId, r.laid, r.full]),
      [
        ["a", 6, true],
        ["b", 6, true],
      ],
    );
  });

  it("gives a light helper a partial reward", () => {
    const { site, rt } = build("a", "b");
    site.counts[0] = 10;
    site.counts[1] = 2;
    for (let i = 0; i < 12; i++) site.laid.push(i);
    const [a, b] = rewards(site);
    assert.strictEqual(a.full, true);
    assert.strictEqual(b.full, false);
    assert.ok(Math.abs(b.share - 2 / (6 * 0.6)) < 0.001);
    void rt;
  });

  it("hands a leaver's open pieces to the others and ends when everyone is gone", () => {
    const { site, rt } = build("a", "b", "c");
    assert.deepStrictEqual([...site.owners], [0, 0, 1, 2]);
    assert.strictEqual(lay(site, rt, "b", { id: 2 }, 1000).denied, null);
    assert.strictEqual(leaveSite(site, rt, "c"), false);
    assert.strictEqual(site.crew[2], "", "the slot stays, empty");
    assert.deepStrictEqual([...site.owners], [0, 0, 1, 0], "c's open piece went to a; b's laid piece keeps its owner");
    assert.strictEqual(lay(site, rt, "c", { id: 3 }, 2000).denied, "member");
    leaveSite(site, rt, "a");
    assert.deepStrictEqual([...site.owners], [1, 1, 1, 1]);
    assert.strictEqual(leaveSite(site, rt, "b"), true);
  });

  it("warns an idle member, then hands their pieces on until they are back", () => {
    const { site, rt } = build("a", "b");
    touch(site, rt, 0, 0);
    touch(site, rt, 1, 0);
    assert.deepStrictEqual(checkIdle(site, rt, SITE_AFK_WARN_MS - 1), { warn: [], dropped: [] });
    touch(site, rt, 0, SITE_AFK_WARN_MS); // a keeps working
    assert.deepStrictEqual(checkIdle(site, rt, SITE_AFK_WARN_MS), { warn: [1], dropped: [] });
    assert.deepStrictEqual(checkIdle(site, rt, SITE_AFK_WARN_MS + 10), { warn: [], dropped: [] }, "warned once");
    touch(site, rt, 0, SITE_AFK_DROP_MS);
    assert.deepStrictEqual(checkIdle(site, rt, SITE_AFK_DROP_MS), { warn: [], dropped: [1] });
    assert.deepStrictEqual([...site.afk], [false, true]);
    assert.deepStrictEqual([...site.owners], [0, 0, 0, 0]);
    // b comes back: out of this stage's split, but in the next one.
    touch(site, rt, 1, SITE_AFK_DROP_MS + 5);
    assert.strictEqual(site.afk[1], false);
    let t = SITE_AFK_DROP_MS + 100;
    for (let id = 0; id < 4; id++) assert.strictEqual(lay(site, rt, "a", { id }, (t += 1000)).denied, null);
    assert.deepStrictEqual([...site.owners], [0, 0, 1, 1, 0, 0, 1, 1]);
  });

  it("never drops a member nobody could take over from", () => {
    const { site, rt } = build("a");
    assert.deepStrictEqual(checkIdle(site, rt, SITE_AFK_DROP_MS * 3).dropped, []);
    assert.deepStrictEqual([...site.owners], [0, 0, 0, 0]);
  });

  it("leaves pieces with nobody when no one is there", () => {
    const { site, rt } = createSite("t", "villa", "normal", [], 0);
    setPlan(site, rt, PLAN);
    assert.deepStrictEqual([...site.owners], [SITE_NOBODY, SITE_NOBODY, SITE_NOBODY, SITE_NOBODY]);
  });

  it("smashes a finished house and rebuilds it", () => {
    const { site, rt } = build("a");
    assert.strictEqual(smash(site, "a"), "phase", "not finished yet");
    let t = 1000;
    for (let id = 0; id < 12; id++) lay(site, rt, "a", { id }, (t += 1000));
    assert.strictEqual(smash(site, "zz"), "member");
    assert.strictEqual(smash(site, "a"), null);
    assert.deepStrictEqual([site.phase, site.smashBy], ["smashed", "a"]);
    assert.strictEqual(rebuild(site, rt, "a", t), null);
    assert.deepStrictEqual([site.phase, site.stage, site.laid.length, site.counts[0], site.rebuilds], ["building", 0, 0, 0, 1]);
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, (t += 1000)).denied, null, "pieces can be laid again");
    assert.strictEqual(rebuild(site, rt, "a", t), "phase", "not while building");
    for (let id = 1; id < 12; id++) lay(site, rt, "a", { id }, (t += 1000));
    assert.strictEqual(rebuild(site, rt, "a", t), null, "BUILD AGAIN without a smash");
    assert.strictEqual(site.rebuilds, 2);
  });
});

describe("site messages", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("opens a site for a started team and builds it together", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Ana" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Ben" });
    await sleep(50);
    let teamId = "";
    a.onMessage("startGame", (m) => (teamId = m.teamId));
    b.onMessage("startGame", () => {});
    a.send("padClaim", { pad: "bungalow" });
    await sleep(50);
    a.send("padConfig", { size: 2 });
    await sleep(50);
    b.send("padJoin", { pad: "bungalow" });
    await sleep(LOBBY_FULL_MS + 400);
    const site = room.state.sites.get(teamId)!;
    assert.ok(site, "the site exists");
    assert.deepStrictEqual([...site.crew], [a.sessionId, b.sessionId]);
    assert.deepStrictEqual([...site.names], ["Ana", "Ben"]);

    const denied: any[] = [];
    b.onMessage("layDenied", (m) => denied.push(m));
    a.send("sitePlan", PLAN);
    b.send("sitePlan", PLAN);
    await sleep(80);
    assert.strictEqual(site.phase, "building");
    b.send("lay", { id: 0 }); // a's piece
    await sleep(80);
    assert.deepStrictEqual(denied, [{ id: 0, reason: "owner" }]);

    const done: any[] = [];
    a.onMessage("siteComplete", (m) => done.push(["a", m]));
    b.onMessage("siteComplete", (m) => done.push(["b", m]));
    for (let id = 0; id < 12; id++) {
      const start = site.stage ? 4 : 0;
      const owner = site.owners[id - start];
      ;(owner === 0 ? a : b).send("lay", { id });
      await sleep(SITE_LAY_GAP);
    }
    await sleep(100);
    assert.strictEqual(site.phase, "done");
    assert.strictEqual(done.length, 2);
    assert.ok(done.every(([, m]) => m.full && m.total === 12 && m.laid === 6));
    assert.strictEqual((b.state as any).sites.get(teamId).laid.length, 12, "the others see every piece");

    a.send("siteLeave", {});
    b.send("siteLeave", {});
    await sleep(80);
    assert.strictEqual(room.state.sites.size, 0, "an empty site is dropped");
  });
});

const SITE_LAY_GAP = 90;
