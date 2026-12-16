import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import { AD_PLACEMENTS, EMOTE_ID_PATTERN, GUEST_ID_PREFIX, LOBBY_FRIENDS_MAX, LOBBY_TICK_MS, NAME_MAX, SITE_AFK_DROP_MS, SITE_AFK_WARN_MS, PFP_MAX_LEN, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { eventKnobs, flushScores, flushStats, itemOverrides, loadBadges, onEventKnobs, recordScores } from "../bloxity.js";
import { checkAd } from "../ads.js";
import { buildDone, buildStart, createReferee, report, type Referee } from "../referee.js";
import { addVideo, claim as claimVideo, createVideoState, itemsFor, type VideoState } from "../videoItems.js";
import { verifyUser } from "../identity.js";
import { sanitizeProgress } from "../sanitize.js";
import { claimSpin, readSpin, type SpinState } from "../spin.js";
import { claimDaily, readDaily, type DailyState } from "../daily.js";
import { applyAvatar, applyLoadout, applyPose } from "../presence.js";
import { claim, configure, due, join, leave, lobbyOf, type Denied } from "../lobby.js";
import type { LobbyState, SiteState } from "./schema/WorldState.js";
import { abandoned, checkIdle, createSite, lay, leaveSite, rebuild, rejoinSite, rewards, setAim, setPlan, slotOf, smash, stackDrop, stackTake, touch, type Runtime } from "../site.js";

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

function sanitizePfp(raw: unknown): string {
  return typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "";
}

/**
 * Room every client joins via `client.joinOrCreate("world", { userId, username })`. Loads and
 * saves each signed-in player's progress (MongoDB, see db.ts) -- the client keeps no save of its
 * own, so this is the only place progress lives. The game is client-authoritative: no gameplay
 * rules live here, saves are only bounded (sanitize.ts). Full rooms spill into a fresh one
 * automatically (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> user id (Bloxity id). Deliberately NOT part of WorldState: it only gates this
  // room's own Mongo reads/writes. Guests have no entry.
  userIds = new Map<string, string>();

  // teamId -> the site's server-only bookkeeping (site.ts Runtime).
  private siteRt = new Map<string, Runtime>();
  // sessionId -> the id the client joined with (Bloxity or guest id, unverified): only used to give a
  // player back their team slot when they come back on a new session (site.ts rejoinSite).
  private joinKeys = new Map<string, string>();

  // sessionIds that already got a progress/noProgress answer for their current identity.
  private identified = new Set<string>();
  // sessionIds whose current identity's save has been read: only these may write. A save sent
  // before the load answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();
  // sessionId -> free spin clock (spin.ts), set once the session's save has been read. Guests and
  // serverless sessions keep theirs here only (it lasts the connection).
  private spinStates = new Map<string, SpinState>();
  // sessionId -> Daily Reward state (daily.ts), read with the save. Guests and serverless sessions
  // keep theirs here only (like the rest of their progress, it lasts the session).
  private dailies = new Map<string, DailyState>();
  // sessionId -> number of the latest identity check, so a slow answer can't undo a newer one.
  private checks = new Map<string, number>();
  private offEvents: (() => void) | null = null;
  // sessionId -> checked scores / video item progress, read with the save (guests: this session only).
  private referees = new Map<string, Referee>();
  private videos = new Map<string, VideoState>();

  messages = {
    // Debounced push of the client's whole progress. Upserts, so a first save creates the
    // document; answers `saved` { savedAt } once stored.
    saveProgress: async (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      // Display name comes from this connection's own PlayerState, not `msg`.
      if (userId && (await this.store(userId, { ...patch, username: p.username || "Player" }))) {
        client.send("saved", { savedAt: patch.savedAt ?? 0 });
      }
    },
    // `claimDaily`: today's reward on the server's clock. Answers `dailyResult`
    // { ok, day, reason?: "loading" | "locked" | "save", lastDaily, dailyStreak, serverTime };
    // the client only grants the reward on ok.
    claimDaily: async (client: Client) => {
      const s = this.dailies.get(client.sessionId);
      const answer = (ok: boolean, day: number, reason?: string) => client.send("dailyResult", { ok, day, reason, ...s, serverTime: Date.now() });
      if (!s || !this.loaded.has(client.sessionId)) return answer(false, -1, "loading");
      const before = { ...s };
      const day = claimDaily(s);
      if (day < 0) return answer(false, -1, "locked");
      const userId = this.userIds.get(client.sessionId);
      if (userId && getPlayers() && !(await this.store(userId, { ...s }))) {
        Object.assign(s, before); // not stored: not claimed
        return answer(false, -1, "save");
      }
      answer(true, day);
    },
    // `claimSpin`: the wheel's free spin. Answers `spinResult`
    // { ok, reason?: "loading" | "none", nextFreeSpin, serverTime }.
    claimSpin: async (client: Client) => {
      const s = this.spinStates.get(client.sessionId);
      if (!s) return client.send("spinResult", { ok: false, reason: "loading", serverTime: Date.now() });
      const now = Date.now();
      const ok = claimSpin(s, now);
      client.send("spinResult", { ok, reason: ok ? undefined : "none", ...s, serverTime: now });
      const userId = this.userIds.get(client.sessionId);
      if (ok && userId) await this.store(userId, { ...s });
    },
    // Presence (presence.ts): the sender's pose ~10x/s, its equipped gear and its Bloxity look,
    // relayed through the roster so everyone draws them in the world (client remotePlayers.js).
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    loadout: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyLoadout(p, msg);
    },
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    // `emote` { id }: the Bloxity emote the sender is playing ("" = stopped), for the others to see.
    emote: (client: Client, msg: { id?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      const id = msg?.id;
      if (p && typeof id === "string" && (id === "" || EMOTE_ID_PATTERN.test(id))) p.emote = id;
    },
    // `stats` { bricks_laid, wins, pets_hatched } every ~20 s: checked (referee.ts), then fed to
    // Bloxity stats, badges and leaderboards.
    stats: (client: Client, msg: unknown) => {
      const r = this.referees.get(client.sessionId);
      if (!r) return;
      report(r, msg, Date.now());
      this.publish(client.sessionId, r);
    },
    // `buildStart` { house, difficulty } / `buildDone`: the server times every build.
    buildStart: (client: Client, msg: unknown) => {
      const r = this.referees.get(client.sessionId);
      if (r) buildStart(r, msg, Date.now());
    },
    buildDone: (client: Client) => {
      const r = this.referees.get(client.sessionId);
      if (r && buildDone(r, Date.now(), eventKnobs().wins_mult ?? 1)) this.publish(client.sessionId, r);
    },
    // `adReward` { rid, token, placement }: grant only on `adResult` { rid, ok }.
    adReward: async (client: Client, msg: { rid?: unknown; token?: unknown; placement?: unknown }) => {
      const placement = typeof msg?.placement === "string" ? msg.placement : "";
      const ok = AD_PLACEMENTS.includes(placement) && (await checkAd(msg.token, placement, this.userIds.get(client.sessionId) ?? ""));
      client.send("adResult", { rid: msg?.rid, ok });
    },
    // `videoReward` { rid, id, token }: one watched ad towards a video item.
    videoReward: async (client: Client, msg: { rid?: unknown; id?: unknown; token?: unknown }) => {
      const id = typeof msg?.id === "string" ? msg.id : "";
      const userId = this.userIds.get(client.sessionId) ?? "";
      const state = this.videos.get(client.sessionId);
      let ok = !!state && (await checkAd(msg.token, `item-${id}`, userId));
      // Same session and identity still: the token check took a while.
      ok = ok && this.videos.get(client.sessionId) === state && addVideo(state!, id, itemOverrides());
      client.send("adResult", { rid: msg?.rid, ok });
      if (ok) await this.saveVideo(client, state!);
    },
    // `videoClaim` { id }: the client collected a finished item.
    videoClaim: async (client: Client, msg: { id?: unknown }) => {
      const state = this.videos.get(client.sessionId);
      if (!state || typeof msg?.id !== "string") return;
      claimVideo(state, msg.id);
      await this.saveVideo(client, state);
    },
    // Team lobbies on the build pads (lobby.ts). Refusals answer `padDenied` { pad, reason }.
    // `padClaim` { pad }: the first player on a free pad becomes its host.
    padClaim: (client: Client, msg: { pad?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      this.deny(client, msg?.pad, claim(this.state.lobbies, msg?.pad, client.sessionId, { name: p.username || "Player", pfp: p.pfp }, Date.now()));
    },
    // `padConfig` { difficulty, size, friendsOnly }: the host picks the mode; the pad opens.
    padConfig: (client: Client, msg: unknown) => {
      const lobby = lobbyOf(this.state.lobbies, client.sessionId);
      if (!lobby) return this.deny(client, "", "host");
      this.deny(client, lobby.pad, configure(lobby, client.sessionId, msg, Date.now()));
    },
    // `padJoin` { pad, friends?: [Bloxity user id] } joins an open lobby. `friends` is the sender's
    // friend list, checked against the host's account for Friends only lobbies.
    padJoin: (client: Client, msg: { pad?: unknown; friends?: unknown }) => {
      const pad = msg?.pad;
      const lobby = typeof pad === "string" ? this.state.lobbies.get(pad) : undefined;
      if (!lobby) return this.deny(client, pad, "pad");
      const hostId = this.userIds.get(lobby.host) ?? "";
      const friends = Array.isArray(msg?.friends) ? msg.friends.slice(0, LOBBY_FRIENDS_MAX) : [];
      this.deny(client, pad, join(this.state.lobbies, lobby, client.sessionId, Date.now(), !!hostId && friends.includes(hostId)));
    },
    // `padLeave`: step off the pad / press Leave.
    padLeave: (client: Client) => this.leaveLobby(client.sessionId),
    // Shared build site (site.ts): the sender's team site is found by session. Refusals answer
    // `layDenied` { id, reason } (lay) or `siteDenied` { reason } (the rest).
    // `sitePlan` { pieces, layers: [end], stages: [end] }: the plan's shape, sent on arrival.
    sitePlan: (client: Client, msg: unknown) => {
      const s = this.siteOf(client.sessionId);
      if (!s) return client.send("siteDenied", { reason: "member" });
      const reason = setPlan(s.site, s.rt, msg);
      if (reason) client.send("siteDenied", { reason });
    },
    // `lay` { id (plan piece index), kind (0 plain .. 3 rainbow) }.
    lay: (client: Client, msg: { id?: unknown }) => {
      const s = this.siteOf(client.sessionId);
      if (!s) return client.send("layDenied", { id: msg?.id ?? -1, reason: "member" });
      const r = lay(s.site, s.rt, client.sessionId, msg, Date.now());
      if (r.denied) return client.send("layDenied", { id: msg?.id ?? -1, reason: r.denied });
      if (r.houseDone) this.completeSite(s.site);
    },
    // `siteBusy`: the sender is working (grabbing bricks); keeps them out of the idle hand-off.
    siteBusy: (client: Client) => {
      const s = this.siteOf(client.sessionId);
      if (s) touch(s.site, s.rt, slotOf(s.site, client.sessionId), Date.now());
    },
    // `siteAim` { id }: the open piece the sender is aiming at (-1 = none), shown to teammates.
    siteAim: (client: Client, msg: unknown) => {
      const s = this.siteOf(client.sessionId);
      if (s) setAim(s.site, client.sessionId, msg);
    },
    // Team Stack: `stackDrop` { n } answers `stackDropped` { n (accepted), asked }; `stackTake` { n }
    // answers `stackGot` { n }, and each teammate whose bricks were used gets `stackHelped` { n }.
    stackDrop: (client: Client, msg: { n?: unknown }) => {
      const s = this.siteOf(client.sessionId);
      const n = s ? stackDrop(s.site, s.rt, client.sessionId, msg, Date.now()) : null;
      client.send("stackDropped", { n: n ?? 0, asked: Number.isInteger(msg?.n) ? msg.n : 0 });
    },
    stackTake: (client: Client, msg: { n?: unknown }) => {
      const s = this.siteOf(client.sessionId);
      const r = s ? stackTake(s.site, s.rt, client.sessionId, msg, Date.now()) : null;
      client.send("stackGot", { n: r?.got ?? 0 });
      if (s && r) for (const [slot, n] of r.helped) this.sendTo([s.site.crew[slot]], "stackHelped", { n });
    },
    // `siteLeave`: back to the hub. Their open pieces go to the others.
    siteLeave: (client: Client) => this.leaveSites(client.sessionId),
    // `siteRejoin` { teamId }: back on a new session (the connection dropped) while still at the
    // team's build: takes the player's slot back. Refused with `siteDenied` { reason: "gone" }.
    siteRejoin: (client: Client, msg: { teamId?: unknown }) => {
      const site = typeof msg?.teamId === "string" ? this.state.sites.get(msg.teamId) : undefined;
      const rt = site && this.siteRt.get(site.id);
      const key = this.joinKeys.get(client.sessionId) ?? "";
      if (!site || !rt || rejoinSite(site, rt, client.sessionId, key, Date.now()) < 0) return client.send("siteDenied", { reason: "gone" });
      // Any other site this session was in (it can only be in one).
      this.state.sites.forEach((other) => {
        if (other !== site && slotOf(other, client.sessionId) >= 0) this.leaveSites(client.sessionId, true, other.id);
      });
    },
    // `smash` / `rebuild`: the finished house comes down for everyone / a fresh build starts.
    smash: (client: Client) => {
      const s = this.siteOf(client.sessionId);
      const reason = s ? smash(s.site, client.sessionId) : "member";
      if (reason) client.send("siteDenied", { reason });
    },
    rebuild: (client: Client) => {
      const s = this.siteOf(client.sessionId);
      const reason = s ? rebuild(s.site, s.rt, client.sessionId, Date.now()) : "member";
      if (reason) client.send("siteDenied", { reason });
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session). The server answers with progress/noProgress for the new identity.
    identify: (client: Client, msg: { username?: string; userId?: string; pfp?: string; token?: string }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (typeof msg?.username === "string") p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId === "string") void this.authenticate(client, p, msg.token, msg.userId);
    },
  };

  onCreate(options?: { private?: boolean }) {
    // "Play with friends" rooms are reached by invite link only, never by matchmaking.
    if (options?.private === true) void this.setPrivate(true);
    this.offEvents = onEventKnobs((knobs) => this.broadcast("events", { knobs }));
    this.clock.setInterval(() => {
      this.tickLobbies();
      this.tickSites();
    }, LOBBY_TICK_MS);
  }

  onDispose() {
    this.offEvents?.();
    return Promise.all([flushStats(), flushScores()]);
  }

  onJoin(client: Client, options?: { username?: string; userId?: string; token?: string; pfp?: string; pose?: unknown; loadout?: unknown; avatar?: string }) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyLoadout(p, options?.loadout);
    applyAvatar(p, options);
    this.state.players.set(client.sessionId, p);
    if (typeof options?.userId === "string" && options.userId) this.joinKeys.set(client.sessionId, options.userId.slice(0, 128));
    client.send("clock", { serverTime: Date.now() }); // lobby countdowns are in server ms
    client.send("events", { knobs: eventKnobs() });
    void this.authenticate(client, p, options?.token, options?.userId);
  }

  // Asks Bloxity who holds the token; the claimed id alone gives no identity (identity.ts).
  private async authenticate(client: Client, p: PlayerState, token: unknown, claimed: unknown) {
    const check = (this.checks.get(client.sessionId) ?? 0) + 1;
    this.checks.set(client.sessionId, check);
    const guest = typeof claimed !== "string" || !claimed || claimed.startsWith(GUEST_ID_PREFIX);
    const userId = guest ? "" : await verifyUser(token, claimed);
    // Left, or signed in / out again, while Bloxity was answering.
    if (this.state.players.get(client.sessionId) !== p || this.checks.get(client.sessionId) !== check) return;
    this.setUserId(client, p, userId);
    void loadBadges(this.userIds.get(client.sessionId) ?? "");
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything
  // else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    if (code === CloseCode.CONSENTED) {
      this.forgetSession(client.sessionId);
      return;
    }
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      this.forgetSession(client.sessionId, false); // they may still come back on a new session
    }
  }

  // Drops a session's per-connection bookkeeping. `deliberate` = they left on purpose: their team
  // slot is gone for good; otherwise it waits for them (site.ts rejoinSite).
  private forgetSession(sessionId: string, deliberate = true) {
    this.leaveLobby(sessionId);
    this.leaveSites(sessionId, deliberate);
    this.joinKeys.delete(sessionId);
    this.state.players.delete(sessionId);
    this.userIds.delete(sessionId);
    this.identified.delete(sessionId);
    this.loaded.delete(sessionId);
    this.dailies.delete(sessionId);
    this.spinStates.delete(sessionId);
    this.checks.delete(sessionId);
    this.referees.delete(sessionId);
    this.videos.delete(sessionId);
  }

  private deny(client: Client, pad: unknown, reason: Denied | null) {
    if (reason) client.send("padDenied", { pad: typeof pad === "string" ? pad : "", reason });
  }

  private sendTo(sessionIds: Iterable<string>, type: string, msg: unknown) {
    const ids = new Set(sessionIds);
    for (const c of this.clients) {
      if (!ids.has(c.sessionId)) continue;
      try {
        c.send(type, msg);
      } catch {
        // Gone meanwhile.
      }
    }
  }

  // A host leaving dissolves the lobby: the others get `lobbyEnded` { pad, reason: "host" }.
  private leaveLobby(sessionId: string) {
    const left = leave(this.state.lobbies, sessionId);
    if (left?.dissolved) this.sendTo(left.lobby.members.filter((id) => id !== sessionId), "lobbyEnded", { pad: left.lobby.pad, reason: "host" });
  }

  // Countdowns done -> `startGame` { pad, teamId, difficulty, members: [{ id, name }], serverTime }
  // to every member; hosts who never picked -> `lobbyEnded` { pad, reason: "timeout" }.
  private tickLobbies() {
    const now = Date.now();
    const { started, expired } = due(this.state.lobbies, now);
    for (const l of expired) this.sendTo(l.members, "lobbyEnded", { pad: l.pad, reason: "timeout" });
    for (const l of started) {
      for (const id of l.members) this.leaveSites(id) // one site per player
      const start = this.startMessage(l, now);
      const { site, rt } = createSite(start.teamId, l.pad, l.difficulty, start.members, now);
      this.state.sites.set(start.teamId, site);
      this.siteRt.set(start.teamId, rt);
      this.sendTo(l.members, "startGame", { ...start, members: start.members.map(({ id, name }) => ({ id, name })) }); // join keys stay on the server
    }
  }

  private siteOf(sessionId: string): { site: SiteState; rt: Runtime } | null {
    let found: SiteState | undefined;
    this.state.sites.forEach((s) => {
      if (!found && slotOf(s, sessionId) >= 0) found = s;
    });
    const rt = found && this.siteRt.get(found.id);
    return found && rt ? { site: found, rt } : null;
  }

  private leaveSites(sessionId: string, deliberate = true, teamId = "") {
    const s = teamId ? { site: this.state.sites.get(teamId)!, rt: this.siteRt.get(teamId)! } : this.siteOf(sessionId);
    if (!s?.site || !s.rt) return;
    if (leaveSite(s.site, s.rt, sessionId, Date.now(), deliberate)) {
      this.state.sites.delete(s.site.id);
      this.siteRt.delete(s.site.id);
    }
  }

  // The house is up: `siteComplete` { full, share, laid, total, rebuilds } to each member still there.
  private completeSite(site: SiteState) {
    const total = site.laid.length;
    for (const r of rewards(site)) this.sendTo([r.sessionId], "siteComplete", { full: r.full, share: r.share, laid: r.laid, total, rebuilds: site.rebuilds });
  }

  // Idle members: `afkWarn` { seconds } once, then `afkDropped` when they are marked AFK.
  private tickSites() {
    const now = Date.now();
    this.state.sites.forEach((site) => {
      const rt = this.siteRt.get(site.id);
      if (!rt) return;
      if (abandoned(site, rt, now)) {
        this.state.sites.delete(site.id);
        this.siteRt.delete(site.id);
        return;
      }
      const { warn, dropped } = checkIdle(site, rt, now);
      for (const slot of warn) this.sendTo([site.crew[slot]], "afkWarn", { seconds: Math.round((SITE_AFK_DROP_MS - SITE_AFK_WARN_MS) / 1000) });
      for (const slot of dropped) this.sendTo([site.crew[slot]], "afkDropped", {});
    });
  }

  private startMessage(l: LobbyState, now: number) {
    const teamId = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
    const members = l.members.map((id) => ({ id, name: this.state.players.get(id)?.username || "Player", key: this.joinKeys.get(id) ?? "" }));
    return { pad: l.pad, teamId, difficulty: l.difficulty, members, serverTime: now };
  }

  // `raw` is a Bloxity-verified user id, "" for guests (see authenticate).
  // Called from both onJoin and `identify`; answers with progress / noProgress / serverError.
  private setUserId(client: Client, p: PlayerState, raw: string) {
    let userId = raw.slice(0, 128);
    // Guests (client-made `guest-...` ids) get no identity: nothing is loaded or saved for them.
    if (userId.startsWith(GUEST_ID_PREFIX)) userId = "";
    const prev = this.userIds.get(client.sessionId) || "";
    // No change (e.g. a username-only identify) -- but the very first call must still answer.
    if (userId === prev && this.identified.has(client.sessionId)) return;
    this.identified.add(client.sessionId);
    this.loaded.delete(client.sessionId); // no writes until the new identity's save is read
    this.spinStates.delete(client.sessionId); // nor spins
    this.referees.delete(client.sessionId);
    this.videos.delete(client.sessionId);
    p.signedIn = !!userId;
    p.uid = userId;

    if (userId) {
      // Evict any OTHER live session already claiming this account, so one account never has
      // two racing Mongo writers (a crashed tab lingers up to RECONNECT_SECONDS via
      // allowReconnection in onLeave).
      for (const [sid, uid] of this.userIds) {
        if (sid === client.sessionId || uid !== userId) continue;
        this.forgetSession(sid, false); // the same player: their team slot waits for this session (siteRejoin)
        const stale = this.clients.find((c) => c.sessionId === sid);
        if (stale) {
          try {
            // `replaced` tells that tab why, so it waits for its player instead of reconnecting at
            // once and evicting this session in turn (two tabs taking the account back and forth).
            stale.send("replaced", {});
            stale.leave(CloseCode.CONSENTED, "replaced");
          } catch {
            // Already gone -- nothing to clean up.
          }
        }
      }
      this.userIds.set(client.sessionId, userId);
    } else {
      // No identity: stop persisting for this connection. (The client flushes a final
      // saveProgress under the OLD id before sending `identify`.)
      this.userIds.delete(client.sessionId);
    }

    void this.loadProgress(client, userId, p);
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" { signedIn } when there is nothing to load (new account, guest, or Mongo unset).
  // Both carry the server-owned nextFreeSpin / lastDaily / dailyStreak. A failed read sends
  // "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        client.send("serverError", {});
        return;
      }
    }
    // The player may have left, or switched identity again, while the read was in flight.
    if (this.state.players.get(client.sessionId) !== p || (this.userIds.get(client.sessionId) ?? "") !== userId) return;

    this.loaded.add(client.sessionId);
    const now = Date.now();
    const spin = readSpin(doc, now);
    const daily = readDaily(doc, now);
    this.spinStates.set(client.sessionId, spin);
    this.dailies.set(client.sessionId, daily);
    const owned = { ...spin, ...daily, serverTime: now };
    // A doc with no savedAt holds only server fields so far: the client's own copy is the save.
    if (doc?.savedAt === undefined) client.send("noProgress", { signedIn: !!userId, ...owned });
    else client.send("progress", { ...sanitizeProgress(doc), ...owned });

    this.referees.set(client.sessionId, createReferee(doc?.scores));
    const video = createVideoState(doc?.video);
    this.videos.set(client.sessionId, video);
    this.sendVideo(client, video);
  }

  private publish(sessionId: string, r: Referee) {
    const userId = this.userIds.get(sessionId);
    if (!userId) return;
    recordScores(userId, r.scores);
    void this.store(userId, { scores: r.scores });
  }

  private sendVideo(client: Client, s: VideoState) {
    client.send("videoState", { items: itemsFor(itemOverrides()), progress: s.progress, pending: s.pending, owned: s.owned });
  }

  private async saveVideo(client: Client, s: VideoState) {
    this.sendVideo(client, s);
    const userId = this.userIds.get(client.sessionId);
    if (userId) await this.store(userId, { video: s });
  }

  // Upserts fields into a player's doc. True once stored (false: no database or the write failed).
  private async store(userId: string, fields: Partial<PlayerDoc>): Promise<boolean> {
    const players = getPlayers();
    if (!players) return false;
    try {
      await players.updateOne({ _id: userId }, { $set: { ...fields, updatedAt: new Date() }, $setOnInsert: { version: 1 } }, { upsert: true });
      return true;
    } catch (err) {
      console.warn("[WorldRoom] store failed", err);
      return false;
    }
  }
}
