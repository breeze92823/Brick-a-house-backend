import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest, type PlayerDoc } from "../src/db.js";
import { SPIN_EVERY_MS } from "../src/constants.js";
import { claimSpin, readSpin } from "../src/spin.js";
import { testServer } from "./server.js";
import { fakePlayers, sleep } from "./fakePlayers.js";

describe("spin wheel", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("gives one free spin per interval and caps a bogus saved clock", () => {
    const s = readSpin(null, 1000);
    assert.ok(claimSpin(s, 1000));
    assert.ok(!claimSpin(s, 1000 + SPIN_EVERY_MS - 1));
    assert.ok(claimSpin(s, 1000 + SPIN_EVERY_MS));
    assert.strictEqual(readSpin({ nextFreeSpin: 1e18 }, 5000).nextFreeSpin, 5000 + SPIN_EVERY_MS);
  });

  it("stores the clock, so a save can't bring the next spin forward", async () => {
    const fake = fakePlayers([{ _id: "s1", coins: 5, savedAt: 1, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "s1" });
    const got: any[] = [];
    c.onMessage("progress", () => {});
    c.onMessage("saved", () => {});
    c.onMessage("spinResult", (m: any) => got.push(m));
    fake.release();
    await sleep(150);
    c.send("claimSpin");
    c.send("claimSpin");
    await sleep(200);
    assert.deepStrictEqual(got.map((r) => [r.ok, r.reason]), [[true, undefined], [false, "none"]]);
    const next = (fake.docs.get("s1") as any).nextFreeSpin;
    assert.strictEqual(next, got[0].nextFreeSpin);
    assert.strictEqual(fake.docs.get("s1")?.coins, 5, "the rest of the save is untouched");

    c.send("saveProgress", { coins: 6, nextFreeSpin: 0 });
    await sleep(150);
    assert.strictEqual((fake.docs.get("s1") as any).nextFreeSpin, next);
  });

  it("lets a guest spin without saving anything", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "guest-q" });
    let res: any = null;
    c.onMessage("noProgress", () => {});
    c.onMessage("spinResult", (m: any) => (res = m));
    fake.release();
    await sleep(150);
    c.send("claimSpin");
    await sleep(150);
    assert.ok(res?.ok);
    assert.strictEqual(fake.docs.size, 0);
  });
});
