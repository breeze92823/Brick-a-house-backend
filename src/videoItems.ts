// Video items: rewards earned by watching several ads. The progress lives here (and in the player's
// Mongo doc), one step per verified ad token.
import { VIDEO_ITEMS } from "./constants.js";

export interface VideoState {
  progress: Record<string, number>; // id -> ads watched towards the next grant
  pending: Record<string, number>; // id -> grants the client has not collected yet
  owned: string[]; // permanent items earned
}

export function createVideoState(stored?: Partial<VideoState> | null): VideoState {
  return { progress: { ...stored?.progress }, pending: { ...stored?.pending }, owned: [...(stored?.owned ?? [])] };
}

// Items Bloxity (or the dashboard) may retune or switch off: id -> { videos, enabled }.
export type ItemOverrides = Record<string, { videos?: number; enabled?: boolean }>;

export function itemsFor(overrides: ItemOverrides) {
  return VIDEO_ITEMS.filter((i) => overrides[i.id]?.enabled !== false).map((i) => {
    const v = overrides[i.id]?.videos;
    return { ...i, videos: Number.isInteger(v) && v! >= 1 && v! <= 20 ? v! : i.videos };
  });
}

// One verified ad for `id`. False when the item can't be worked on (unknown, off, already owned).
export function addVideo(s: VideoState, id: string, overrides: ItemOverrides = {}): boolean {
  const item = itemsFor(overrides).find((i) => i.id === id);
  if (!item || s.owned.includes(id)) return false;
  s.progress[id] = (s.progress[id] ?? 0) + 1;
  if (s.progress[id] >= item.videos) {
    s.progress[id] = 0;
    s.pending[id] = (s.pending[id] ?? 0) + 1;
    if (item.kind === "permanent") s.owned.push(id);
  }
  return true;
}

export function claim(s: VideoState, id: string): void {
  if (s.pending[id] > 0) s.pending[id] -= 1;
}
