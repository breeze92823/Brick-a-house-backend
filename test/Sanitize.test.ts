import assert from "assert";

import { CURRENCY_MAX } from "../src/constants.js";
import { sanitizeProgress } from "../src/sanitize.js";

describe("sanitizeProgress", () => {
  it("rejects non-objects and bounds numbers", () => {
    assert.strictEqual(sanitizeProgress(null), null);
    assert.strictEqual(sanitizeProgress([1]), null);
    const out: any = sanitizeProgress({ coins: 1e40, wins: -5, playtime: NaN, bricksLaid: 3.7, toss: "yes", hack: "x" })!;
    assert.strictEqual(out.coins, CURRENCY_MAX);
    assert.strictEqual(out.wins, 0);
    assert.strictEqual(out.playtime, undefined);
    assert.strictEqual(out.bricksLaid, 3);
    assert.strictEqual(out.toss, undefined);
    assert.ok(!("hack" in out));
  });

  it("keeps well-formed ids, pets and upgrade levels", () => {
    const out: any = sanitizeProgress({
      tools: ["hand", "scoop", "scoop", "Bad Id!", 7],
      tool: "scoop",
      trowel: null,
      machine: "Bad Id!",
      upgrades: { speed: 2.9, "bad id": 1, jump: "x" },
      pets: [{ uid: "fox-1", id: "fox" }, { uid: "fox-1", id: "panda" }, { uid: "Bad Id!", id: "fox" }, "x"],
    })!;
    assert.deepStrictEqual(out.tools, ["hand", "scoop"]);
    assert.strictEqual(out.tool, "scoop");
    assert.strictEqual(out.trowel, null);
    assert.strictEqual(out.machine, undefined);
    assert.deepStrictEqual(out.upgrades, { speed: 2 });
    assert.deepStrictEqual(out.pets, [{ uid: "fox-1", id: "panda" }]);
  });
});
