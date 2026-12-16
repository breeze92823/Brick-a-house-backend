import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { LOBBY_FULL_MS, SITE_REJOIN_MS, SITE_AFK_DROP_MS, SITE_AFK_WARN_MS, SITE_STACK_MAX } from "../src/constants.js";
import { abandoned, checkIdle, createSite, rejoinSite, lay, leaveSite, rebuild, rewards, setAim, setPlan, smash, stackDrop, stackTake, touch } from "../src/site.js";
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

  it("shares each member's aim with the team, never as a lock", () => {
    const { site, rt } = build("a", "b");
    assert.deepStrictEqual([...site.aims], [-1, -1]);
    assert.ok(setAim(site, "a", { id: 2 }));
    assert.ok(setAim(site, "b", { id: 2 }), "two members may aim at the same piece");
    assert.deepStrictEqual([...site.aims], [2, 2]);
    assert.strictEqual(lay(site, rt, "b", { id: 2 }, 100).denied, null, "an aim never blocks a teammate");
    for (const bad of [{ id: 99 }, { id: -5 }, { id: 1.5 }, null]) {
      setAim(site, "a", bad);
      assert.strictEqual(site.aims[0], -1, JSON.stringify(bad));
    }
    assert.strictEqual(setAim(site, "zz", { id: 1 }), false, "not a member");
    setAim(site, "a", { id: 3 });
    leaveSite(site, rt, "a", 200);
    assert.strictEqual(site.aims[0], -1, "a leaver's aim is cleared");
  });

  it("gives a dropped player their slot back on a new session", () => {
    const { site, rt } = build("a");
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, 100).denied, null);
    // The connection drops past the reconnect window: the site waits for them.
    assert.strictEqual(leaveSite(site, rt, "a", 1000, false), false);
    assert.strictEqual(lay(site, rt, "a2", { id: 1 }, 2000).denied, "member");
    assert.strictEqual(rejoinSite(site, rt, "a2", "key-someone-else", 2000), -1);
    assert.strictEqual(rejoinSite(site, rt, "a2", "key-a", 2000), 0);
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

  it("takes any open piece of the open stage from any member, then opens the next", () => {
    const { site, rt } = build("a", "b");
    let t = 1000;
    assert.strictEqual(lay(site, rt, "zz", { id: 0 }, (t += 1000)).denied, "member");
    assert.strictEqual(lay(site, rt, "a", { id: 5 }, (t += 1000)).denied, "stage", "the next stage is locked");
    assert.strictEqual(lay(site, rt, "a", { id: 99 }, (t += 1000)).denied, "stage");
    assert.strictEqual(lay(site, rt, "a", { id: 0, kind: 2 }, (t += 1000)).denied, null);
    assert.strictEqual(lay(site, rt, "a", { id: 1 }, t + 10).denied, "fast");
    assert.strictEqual(lay(site, rt, "a", { id: 0 }, (t += 1000)).denied, "laid");
    assert.strictEqual(lay(site, rt, "b", { id: 1 }, (t += 1000)).denied, null, "anyone lays any piece");
    assert.strictEqual(lay(site, rt, "b", { id: 2 }, (t += 1000)).denied, null);
    const r = lay(site, rt, "a", { id: 3, kind: 9 }, (t += 1000));
    assert.deepStrictEqual(r, { denied: null, stageDone: 0 });
    assert.strictEqual(site.stage, 1);
    assert.strictEqual(site.owners.length, 0, "no piece belongs to anyone");
    assert.deepStrictEqual([...site.laid], [0, 1, 2, 3]);
    assert.deepStrictEqual([...site.laidBy], [0, 1, 1, 0]);
    assert.deepStrictEqual([...site.kinds], [2, 0, 0, 0], "a bad kind lays as plain");
    assert.deepStrictEqual([...site.counts], [2, 2]);
  });

  it("finishes the house and pays by contribution", () => {
    const { site, rt } = build("a", "b");
    let t = 1000;
    for (let id = 0; id < 12; id++) {
      const who = id % 2 ? "b" : "a";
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

  it("keeps a leaver's slot empty and ends when everyone is gone", () => {
    const { site, rt } = build("a", "b", "c");
    assert.strictEqual(lay(site, rt, "b", { id: 2 }, 1000).denied, null);
    assert.strictEqual(leaveSite(site, rt, "c"), false);
    assert.strictEqual(site.crew[2], "", "the slot stays, empty");
    assert.strictEqual(lay(site, rt, "c", { id: 3 }, 2000).denied, "member");
    assert.strictEqual(lay(site, rt, "a", { id: 3 }, 2000).denied, null, "the others lay what is left");
    leaveSite(site, rt, "a");
    assert.strictEqual(leaveSite(site, rt, "b"), true);
  });

  it("warns an idle member, then marks them AFK until they are back", () => {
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
    // b comes back: active again, and can lay straight away.
    touch(site, rt, 1, SITE_AFK_DROP_MS + 5);
    assert.strictEqual(site.afk[1], false);
    assert.strictEqual(lay(site, rt, "b", { id: 0 }, SITE_AFK_DROP_MS + 100).denied, null);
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
    b.send("lay", { id: 5 }); // a later layer: still locked
    await sleep(80);
    assert.deepStrictEqual(denied, [{ id: 5, reason: "stage" }]);

    const done: any[] = [];
    a.onMessage("siteComplete", (m) => done.push(["a", m]));
    b.onMessage("siteComplete", (m) => done.push(["b", m]));
    for (let id = 0; id < 12; id++) {
      ;(id % 2 ? b : a).send("lay", { id });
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
