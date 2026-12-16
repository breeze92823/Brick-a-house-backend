// Open Rooms: tells the Bloxity matchmaker which rooms this pod is running, so the game's page can
// list them with a Join button. Legion injects the three variables; without them this does nothing.
import { matchMaker } from "colyseus";

export function installRoomReporter(): void {
  const base = process.env.MATCHMAKER_REPORT_URL?.replace(/\/$/, "");
  const token = process.env.BLOXITY_REPORT_TOKEN;
  const gameId = process.env.BLOXITY_GAME_ID;
  if (!base || !token || !gameId) return;
  const podName = process.env.POD_NAME || process.env.HOSTNAME;

  const tick = async () => {
    try {
      const listings = (await matchMaker.query({})).filter((l: any) => !l.private); // friends' rooms stay unlisted
      const rooms = listings.map((l: any) => ({
        colyseusRoomId: l.roomId,
        name: l.name || undefined,
        clients: l.clients || 0,
        maxClients: l.maxClients || 0,
        locked: !!l.locked,
        private: !!l.private,
        started: !!l.metadata?.started,
        metadata: l.metadata,
      }));
      await fetch(`${base}/${gameId}/rooms`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ podName, players: rooms.reduce((n, r) => n + r.clients, 0), rooms }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Best effort: the directory tolerates gaps.
    }
  };
  void tick();
  setInterval(tick, 2000).unref();
}
