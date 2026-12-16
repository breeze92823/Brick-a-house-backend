import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { DAILY_COOLDOWN_MS, DAILY_DAYS, DAILY_RESET_MS } from "../src/constants.js";
import { claimDaily, readDaily } from "../src/daily.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

describe("daily reward rules", () => {
  it("walks the streak with a cooldown and restarts after a gap", () => {
    const s = readDaily(null);
    let now = 1_000_000_000_000;
    for (let i = 0; i <= DAILY_DAYS; i++, now += DAILY_COOLDOWN_MS) assert.strictEqual(claimDaily(s, now), i % DAILY_DAYS);
    assert.strictEqual(claimDaily(s, now - 1), -1, "still cooling down");
    assert.strictEqual(claimDaily(s, now + DAILY_RESET_MS), 0, "the streak broke");
    assert.strictEqual(readDaily({ lastDaily: 9e15 }, 500).lastDaily, 500, "a future claim is capped");
  });
});

describe("daily reward room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("stores a claim, refuses a second one and ignores a save's streak", async () => {
    const fake = fakePlayers([{ _id: "d1", lastDaily: Date.now() - DAILY_COOLDOWN_MS - 1000, dailyStreak: 1, savedAt: 1, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "d1" });
    let progress: any = null;
    const results: any[] = [];
    c.onMessage("progress", (m: any) => (progress = m));
    c.onMessage("saved", () => {});
    c.onMessage("dailyResult", (m: any) => results.push(m));
    fake.release();
    await sleep(150);
    assert.strictEqual(progress?.dailyStreak, 1);

    c.send("claimDaily");
    c.send("claimDaily");
    await sleep(150);
    assert.deepStrictEqual(results.filter((r) => r.ok).map((r) => r.day), [1]);
    assert.strictEqual(results.filter((r) => r.reason === "locked").length, 1);
    assert.strictEqual((fake.docs.get("d1") as any).dailyStreak, 2);

    c.send("saveProgress", { coins: 1, dailyStreak: 6, lastDaily: 0 });
    await sleep(150);
    assert.strictEqual((fake.docs.get("d1") as any).dailyStreak, 2);
  });

  it("gives a guest a session-only streak", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    fake.release();
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "guest-q" });
    let result: any = null;
    c.onMessage("noProgress", () => {});
    c.onMessage("dailyResult", (m: any) => (result = m));
    await sleep(150);
    c.send("claimDaily");
    await sleep(150);
    assert.deepStrictEqual([result?.ok, result?.day], [true, 0]);
    assert.strictEqual(fake.docs.size, 0, "a guest is never written");
  });
});
