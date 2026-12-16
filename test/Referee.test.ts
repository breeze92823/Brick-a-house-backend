import assert from "assert";
import { __setAdVerifierForTest, checkAd } from "../src/ads.js";
import { buildDone, buildStart, createReferee, report } from "../src/referee.js";
import { addVideo, claim, createVideoState } from "../src/videoItems.js";
import { testServer } from "./server.js";

describe("score checks", () => {
  it("measures playtime itself and caps what is claimed", () => {
    const r = createReferee();
    report(r, { bricks_laid: 1e9, wins: 1e9, playtime: 1e9 }, 1000);
    assert.deepStrictEqual([r.scores.playtime, r.scores.bricks, r.scores.wins], [0, 500, 1]);
    report(r, {}, 1000 + 3_600_000); // a long gap only counts STATS_GAP_MAX_S
    assert.strictEqual(r.scores.playtime, 30);
  });

  it("counts only builds it timed, and not impossibly fast ones", () => {
    const r = createReferee();
    assert.strictEqual(buildDone(r, 0), false); // never started
    buildStart(r, { house: "cottage" }, 0);
    assert.strictEqual(buildDone(r, 2000), false);
    buildStart(r, { house: "villa", difficulty: "hard" }, 0);
    assert.strictEqual(buildDone(r, 60_000), true);
    assert.deepStrictEqual([r.scores.houses, r.scores.wins, r.scores.fastest], [1, 14, 60]);
  });
});

describe("ad checks and video items", () => {
  after(() => __setAdVerifierForTest(null));

  it("accepts a token only for its own placement and player", async () => {
    __setAdVerifierForTest(async () => ({ valid: true, placement: "free-spin", userId: "u1" }));
    assert.strictEqual(await checkAd("t", "free-spin", "u1"), true);
    assert.strictEqual(await checkAd("t", "double-coins", "u1"), false);
    assert.strictEqual(await checkAd("t", "free-spin", "u2"), false);
    assert.strictEqual(await checkAd("", "free-spin", "u1"), false);
  });

  it("grants after enough videos, once for a permanent item", () => {
    const s = createVideoState();
    for (let i = 0; i < 5; i++) assert.ok(addVideo(s, "panda-pal"));
    assert.deepStrictEqual([s.pending["panda-pal"], s.owned], [1, ["panda-pal"]]);
    assert.strictEqual(addVideo(s, "panda-pal"), false);
    claim(s, "panda-pal");
    claim(s, "panda-pal");
    assert.strictEqual(s.pending["panda-pal"], 0);
  });

  it("answers adReward from the verifier", async () => {
    const colyseus = await testServer();
    __setAdVerifierForTest(async (token) => ({ valid: token === "good", placement: "free-spin" }));
    const room = await colyseus.createRoom("world", {});
    const client = await colyseus.connectTo(room, { userId: "guest-ad" });
    const answers: any[] = [];
    client.onMessage("adResult", (m) => answers.push(m));
    client.send("adReward", { rid: 1, token: "bad", placement: "free-spin" });
    client.send("adReward", { rid: 2, token: "good", placement: "free-spin" });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepStrictEqual(answers.sort((a, b) => a.rid - b.rid), [{ rid: 1, ok: false }, { rid: 2, ok: true }]);
  });
});
