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

  it("tells a session it was replaced by the same account elsewhere", async () => {
    __setVerifierForTest(async (_token, claimed) => claimed);
    const colyseus = await testServer();
    const room = await colyseus.createRoom("world", {});
    const first = await colyseus.connectTo(room, { userId: "twice", token: "t" });
    let replaced = false;
    const left = new Promise<[number, string | undefined]>((r) => first.onLeave((code, reason) => r([code, reason])));
    first.onMessage("replaced", () => (replaced = true));
    await new Promise((r) => setTimeout(r, 100));
    const second = await colyseus.connectTo(room, { userId: "twice", token: "t" });
    const [code, reason] = await left;
    assert.strictEqual(replaced, true);
    assert.strictEqual(code, 4000); // consented: the server forgets the old session at once
    assert.strictEqual(reason, "replaced");
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(room.state.players.get(second.sessionId)?.uid, "twice");
    assert.strictEqual(room.state.players.has(first.sessionId), false);
  });
});
