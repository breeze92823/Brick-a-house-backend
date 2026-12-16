import {
  SITE_AFK_DROP_MS,
  SITE_AFK_WARN_MS,
  SITE_FULL_SHARE,
  SITE_KINDS,
  SITE_LAY_MIN_MS,
  SITE_MAX_LAYERS,
  SITE_MAX_PIECES,
  SITE_MAX_STAGES,
  SITE_NOBODY,
  SITE_REJOIN_MS,
  SITE_SHARED,
  SITE_STACK_MAX,
  SITE_STACK_MOVE_MAX,
} from "./constants.js";
import { SiteState } from "./rooms/schema/WorldState.js";

// Shared build sites: every member of a team builds the same house, and every one of them must
// help. The server owns which pieces are laid and who may lay which: each layer of the current
// stage is split into one contiguous run per active member (a course is generated walking round
// the walls, so a run is roughly a wall side), a piece is only accepted from its owner, and the
// next stage opens only once every piece of this one is down. A member who leaves (or idles past
// SITE_AFK_DROP_MS) has their open pieces handed to the others, so the house never waits for
// someone who is gone. Pure rules over a SiteState and its private Runtime; WorldRoom.ts wires
// them to messages and its clock, test/Site.test.ts covers them.

// Refusals, sent back as `layDenied` { id, reason } / `siteDenied` { reason }.
export type SiteDenied =
  | "member" // not in this team
  | "plan" // no plan yet, or a malformed one
  | "phase" // not building (done / smashed), or nothing to smash / rebuild
  | "stage" // the piece isn't in the open stage (earlier = laid, later = locked)
  | "laid" // already laid
  | "owner" // someone else's piece
  | "fast"; // faster than SITE_LAY_MIN_MS

// Server-only bookkeeping per site (not synced).
export type Runtime = {
  layerEnds: number[]; // piece index each layer ends at (exclusive)
  laidFlags: Uint8Array; // per piece: 1 once laid
  lastAct: number[]; // per crew slot: last lay / busy ping (server ms)
  lastLay: number[]; // per crew slot: last accepted lay (server ms)
  warned: boolean[]; // per crew slot: got the AFK warning since its last action
  stackBy: number[]; // the Team Stack's bricks by who dropped them (crew slot), oldest first
  keys: string[]; // per crew slot: the member's account key (the id they joined with), to rejoin after a dropped connection
  left: boolean[]; // per crew slot: left on purpose (back to the hub): never rejoined
  emptySince: number; // server ms nobody has been present since (0 = someone is here)
};

export function createSite(id: string, house: string, difficulty: string, crew: { id: string; name: string; key?: string }[], now: number): { site: SiteState; rt: Runtime } {
  const site = new SiteState();
  site.id = id;
  site.house = house;
  site.difficulty = difficulty;
  site.phase = "waiting";
  for (const m of crew) {
    site.crew.push(m.id);
    site.names.push(m.name);
    site.afk.push(false);
    site.counts.push(0);
  }
  const rt: Runtime = { layerEnds: [], laidFlags: new Uint8Array(0), lastAct: crew.map(() => now), lastLay: crew.map(() => 0), warned: crew.map(() => false), stackBy: [], keys: crew.map((m) => m.key ?? ""), left: crew.map(() => false), emptySince: 0 };
  return { site, rt };
}

export const slotOf = (site: SiteState, sessionId: string) => (sessionId ? site.crew.indexOf(sessionId) : -1);
const stageStart = (site: SiteState, s = site.stage) => (s === 0 ? 0 : site.stageEnds[s - 1]);
const present = (site: SiteState) => site.crew.map((id, i) => (id ? i : -1)).filter((i) => i >= 0);
// Who shares the work: present and not idle (everyone present if they all idle).
function activeSlots(site: SiteState): number[] {
  const here = present(site);
  const active = here.filter((i) => !site.afk[i]);
  return active.length ? active : here;
}

const isIncreasing = (a: unknown, last: number, max: number): a is number[] =>
  Array.isArray(a) &&
  a.length > 0 &&
  a.length <= max &&
  a.every((v, i) => Number.isInteger(v) && v > (i ? a[i - 1] : 0)) &&
  a[a.length - 1] === last;

// `sitePlan` { pieces, layers: [end], stages: [end] }: the house plan's shape, from the client
// (it generates the plan from the house seed, so every member sends the same one). The first
// valid one starts the build; a later one must match it.
export function setPlan(site: SiteState, rt: Runtime, msg: unknown): SiteDenied | null {
  const m = (msg ?? {}) as Record<string, unknown>;
  const pieces = m.pieces;
  if (!Number.isInteger(pieces) || (pieces as number) < 1 || (pieces as number) > SITE_MAX_PIECES) return "plan";
  const n = pieces as number;
  if (!isIncreasing(m.layers, n, SITE_MAX_LAYERS) || !isIncreasing(m.stages, n, SITE_MAX_STAGES)) return "plan";
  const layers = m.layers;
  const stages = m.stages;
  if (!stages.every((e) => layers.includes(e))) return "plan"; // a stage ends on a layer end
  if (site.phase !== "waiting") {
    const same = site.pieces === n && rt.layerEnds.length === layers.length && rt.layerEnds.every((e, i) => e === layers[i]) && site.stageEnds.length === stages.length && site.stageEnds.every((e, i) => e === stages[i]);
    return same ? null : "plan";
  }
  site.pieces = n;
  rt.layerEnds = [...layers];
  rt.laidFlags = new Uint8Array(n);
  for (const e of stages) site.stageEnds.push(e);
  site.phase = "building";
  site.stage = 0;
  assignStage(site, rt);
  return null;
}

// Splits every layer of the current stage between the active members: one contiguous run each,
// in crew order. Laid pieces keep their owner (only open pieces matter).
export function assignStage(site: SiteState, rt: Runtime) {
  site.owners.clear();
  if (site.stage >= site.stageEnds.length) return;
  const start = stageStart(site);
  const end = site.stageEnds[site.stage];
  const slots = activeSlots(site);
  const owners = new Array<number>(end - start).fill(SITE_NOBODY);
  let a = start;
  for (const e of rt.layerEnds) {
    if (e <= start) continue;
    const b = Math.min(e, end);
    split(owners, start, a, b, slots, rt);
    a = b;
    if (b >= end) break;
  }
  for (const o of owners) site.owners.push(o);
}

// Owners of the open pieces in [a, b) (absolute ids), shared out in contiguous runs.
function split(owners: number[], start: number, a: number, b: number, slots: number[], rt: Runtime) {
  const open: number[] = [];
  for (let i = a; i < b; i++) if (!rt.laidFlags[i]) open.push(i);
  if (!slots.length) return;
  open.forEach((id, k) => (owners[id - start] = slots[Math.floor((k * slots.length) / open.length)]));
}

// Hands a slot's open pieces in the current stage to the other active members (leave / AFK).
function reassignFrom(site: SiteState, rt: Runtime, slot: number) {
  if (site.phase !== "building" || site.stage >= site.stageEnds.length) return;
  const start = stageStart(site);
  const end = site.stageEnds[site.stage];
  const slots = activeSlots(site).filter((i) => i !== slot);
  const owners = [...site.owners];
  let a = start;
  for (const e of rt.layerEnds) {
    if (e <= start) continue;
    const b = Math.min(e, end);
    const orphans: number[] = [];
    for (let i = a; i < b; i++) if (!rt.laidFlags[i] && owners[i - start] === slot) orphans.push(i);
    orphans.forEach((id, k) => (owners[id - start] = slots.length ? slots[Math.floor((k * slots.length) / orphans.length)] : SITE_NOBODY));
    a = b;
    if (b >= end) break;
  }
  owners.forEach((o, i) => {
    if (site.owners[i] !== o) site.owners[i] = o;
  });
}

// `lay` { id, kind }: the sender lays piece `id`. Returns the refusal, or null when laid.
// `stageDone` / `houseDone` tell the caller what just finished.
export function lay(site: SiteState, rt: Runtime, sessionId: string, msg: unknown, now: number): { denied: SiteDenied | null; stageDone?: number; houseDone?: boolean } {
  const slot = slotOf(site, sessionId);
  if (slot < 0) return { denied: "member" };
  if (site.phase === "waiting") return { denied: "plan" };
  if (site.phase !== "building") return { denied: "phase" };
  const m = (msg ?? {}) as Record<string, unknown>;
  const id = m.id;
  if (!Number.isInteger(id) || (id as number) < 0 || (id as number) >= site.pieces) return { denied: "stage" };
  const piece = id as number;
  if (rt.laidFlags[piece]) return { denied: "laid" };
  const start = stageStart(site);
  if (piece < start || piece >= site.stageEnds[site.stage]) return { denied: "stage" };
  const owner = site.owners[piece - start];
  if (owner !== slot && owner !== SITE_SHARED) return { denied: "owner" };
  if (now - rt.lastLay[slot] < SITE_LAY_MIN_MS) return { denied: "fast" };
  const kind = Number.isInteger(m.kind) && (m.kind as number) >= 0 && (m.kind as number) < SITE_KINDS ? (m.kind as number) : 0;

  rt.laidFlags[piece] = 1;
  rt.lastLay[slot] = now;
  touch(site, rt, slot, now);
  site.laid.push(piece);
  site.laidBy.push(slot);
  site.kinds.push(kind);
  site.counts[slot] = site.counts[slot] + 1;

  // Stage gate: the next stage opens once every piece of this one is down.
  const end = site.stageEnds[site.stage];
  for (let i = start; i < end; i++) if (!rt.laidFlags[i]) return { denied: null };
  const stageDone = site.stage;
  site.stage = site.stage + 1;
  if (site.stage >= site.stageEnds.length) {
    site.phase = "done";
    site.owners.clear();
    return { denied: null, stageDone, houseDone: true };
  }
  assignStage(site, rt);
  return { denied: null, stageDone };
}

// Any action (a lay, or `siteBusy` while grabbing bricks): clears idling. An idle member who comes
// back rejoins the split at the next stage (their old pieces already went to the others).
export function touch(site: SiteState, rt: Runtime, slot: number, now: number) {
  rt.lastAct[slot] = now;
  rt.warned[slot] = false;
  if (site.afk[slot]) site.afk[slot] = false;
}

// A member leaves the site (back to the hub, or gone). Returns true when nobody is left (the
// caller deletes the site).
// A member's session leaves the site. `deliberate` = back to the hub (or another team): the slot is
// gone for good. Otherwise (a dropped connection) the slot waits SITE_REJOIN_MS for the same player
// to come back on a new session (`rejoinSite`), so their house and their share are not lost.
// Returns true when the site should be deleted now (nobody here and nobody can come back).
export function leaveSite(site: SiteState, rt: Runtime, sessionId: string, now = 0, deliberate = true): boolean {
  const slot = slotOf(site, sessionId);
  if (slot < 0) return present(site).length === 0 && !rejoinable(site, rt);
  site.crew[slot] = "";
  if (deliberate) rt.left[slot] = true;
  if (present(site).length === 0) {
    if (!rejoinable(site, rt)) return true;
    rt.emptySince = now;
    return false;
  }
  reassignFrom(site, rt, slot);
  return false;
}

// Someone gone (not on purpose) who could still come back.
const rejoinable = (site: SiteState, rt: Runtime) => site.crew.some((id, i) => !id && !rt.left[i] && !!rt.keys[i]);

// A member back on a new session (their connection dropped and the old seat was lost): `key` is the
// id they joined with. Takes back their slot (also from a stale session of theirs that is still
// listed) and re-splits the open pieces of the current stage. Returns the slot, or -1.
export function rejoinSite(site: SiteState, rt: Runtime, sessionId: string, key: string, now: number): number {
  if (!key || slotOf(site, sessionId) >= 0) return slotOf(site, sessionId);
  const slot = rt.keys.findIndex((k, i) => k === key && !rt.left[i]);
  if (slot < 0) return -1;
  site.crew[slot] = sessionId;
  site.afk[slot] = false;
  rt.emptySince = 0;
  touch(site, rt, slot, now);
  if (site.phase === "building") assignStage(site, rt);
  return slot;
}

// A site nobody came back to within SITE_REJOIN_MS: delete it.
export function abandoned(site: SiteState, rt: Runtime, now: number): boolean {
  return present(site).length === 0 && rt.emptySince > 0 && now - rt.emptySince >= SITE_REJOIN_MS;
}

// Idle checks, from the room clock: `warn` = slots to warn now, `dropped` = slots whose pieces
// were just handed out.
export function checkIdle(site: SiteState, rt: Runtime, now: number): { warn: number[]; dropped: number[] } {
  const warn: number[] = [];
  const dropped: number[] = [];
  if (site.phase !== "building") return { warn, dropped };
  for (const slot of present(site)) {
    if (site.afk[slot]) continue;
    const idle = now - rt.lastAct[slot];
    if (idle >= SITE_AFK_DROP_MS) {
      // Only when someone else can take over: a team left with idlers only keeps its split.
      if (activeSlots(site).filter((i) => i !== slot && !site.afk[i]).length === 0) continue;
      site.afk[slot] = true;
      reassignFrom(site, rt, slot);
      dropped.push(slot);
    } else if (idle >= SITE_AFK_WARN_MS && !rt.warned[slot]) {
      rt.warned[slot] = true;
      warn.push(slot);
    }
  }
  return { warn, dropped };
}

// The finished house's payout per present member: `full` when their share of the laid pieces
// reaches SITE_FULL_SHARE of an even split, else `share` (0..1) of the full reward. The client
// turns this into Wins and Coins (its SITE_HOUSES numbers x the difficulty).
export function rewards(site: SiteState): { sessionId: string; slot: number; laid: number; full: boolean; share: number }[] {
  const here = present(site);
  const total = site.laid.length || 1;
  const fair = total / Math.max(1, here.length);
  return here.map((slot) => {
    const laid = site.counts[slot];
    const share = Math.min(1, laid / (fair * SITE_FULL_SHARE));
    return { sessionId: site.crew[slot], slot, laid, full: share >= 1, share: Math.round(share * 1000) / 1000 };
  });
}

// Team Stack. `stackDrop` { n }: the sender unloads n plain bricks onto the pallet; returns how
// many fit (0..n), or null when refused (not a member / nothing to build). Counts as working.
export function stackDrop(site: SiteState, rt: Runtime, sessionId: string, msg: unknown, now: number): number | null {
  const slot = slotOf(site, sessionId);
  if (slot < 0 || site.phase !== "building") return null;
  const raw = (msg as { n?: unknown } | null)?.n;
  if (!Number.isInteger(raw) || (raw as number) < 1) return null;
  const n = Math.min(raw as number, SITE_STACK_MOVE_MAX, SITE_STACK_MAX - site.stack);
  if (n <= 0) return 0;
  site.stack = site.stack + n;
  for (let i = 0; i < n; i++) rt.stackBy.push(slot);
  touch(site, rt, slot, now);
  return n;
}

// `stackTake` { n }: the sender takes up to n bricks off the pallet (oldest first). Returns how many
// it got and, per other crew slot, how many of theirs were used (they earn helper Coins).
export function stackTake(site: SiteState, rt: Runtime, sessionId: string, msg: unknown, now: number): { got: number; helped: Map<number, number> } | null {
  const slot = slotOf(site, sessionId);
  if (slot < 0 || site.phase !== "building") return null;
  const raw = (msg as { n?: unknown } | null)?.n;
  if (!Number.isInteger(raw) || (raw as number) < 1) return null;
  const got = Math.min(raw as number, SITE_STACK_MOVE_MAX, site.stack);
  const helped = new Map<number, number>();
  if (got <= 0) return { got: 0, helped };
  site.stack = site.stack - got;
  for (const by of rt.stackBy.splice(0, got)) if (by !== slot && site.crew[by]) helped.set(by, (helped.get(by) ?? 0) + 1);
  touch(site, rt, slot, now);
  return { got, helped };
}

// `smash`: any member knocks the finished house down (everyone plays the wrecking ball).
export function smash(site: SiteState, sessionId: string): SiteDenied | null {
  if (slotOf(site, sessionId) < 0) return "member";
  if (site.phase !== "done") return "phase";
  site.phase = "smashed";
  site.smashBy = sessionId;
  return null;
}

// `rebuild`: a fresh build of the same house, once it is finished (BUILD AGAIN) or smashed (the
// client pays its rebuild bonus after a smash).
export function rebuild(site: SiteState, rt: Runtime, sessionId: string, now: number): SiteDenied | null {
  if (slotOf(site, sessionId) < 0) return "member";
  if (site.phase !== "smashed" && site.phase !== "done") return "phase";
  rt.laidFlags.fill(0);
  site.laid.clear();
  site.laidBy.clear();
  site.kinds.clear();
  for (let i = 0; i < site.counts.length; i++) site.counts[i] = 0;
  for (const slot of present(site)) touch(site, rt, slot, now);
  site.rebuilds = Math.min(255, site.rebuilds + 1);
  site.smashBy = "";
  site.stage = 0;
  site.phase = "building";
  assignStage(site, rt);
  return null;
}
