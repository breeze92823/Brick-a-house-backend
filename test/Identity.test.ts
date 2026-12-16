import assert from "assert";
import { __setVerifierForTest } from "../src/identity.js";
import { testServer } from "./server.js";

describe("bloxity identity", () => {
  before(async () => void (await testServer()));
  after(() => __setVerifierForTest(async (_token, claimed) => claimed));

  const join = async (options: Record<string, string>) => {
    const colyseus = await testServer();
    const room = await colyseus.createRoom("world", {});
    const client = await colyseus.connectTo(room, options);
    await new Promise((r) => setTimeout(r, 100));
    return room.state.players.get(client.sessionId)!;
  };

  it("takes the id from the token, not from the client", async () => {
    __setVerifierForTest(async (token) => (token === "good" ? "real" : ""));
    assert.strictEqual((await join({ userId: "someone-else", token: "good" })).uid, "real");
    const forged = await join({ userId: "someone-else" });
    assert.strictEqual(forged.uid, "");
    assert.strictEqual(forged.signedIn, false);
  });
});
