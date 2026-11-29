import type { ShowRecord } from "./priority";
import { HISTORY_LIMIT } from "./scheduler";

/**
 * The wall's own record for the priority ordering (lib/wall/priority.ts), kept in this browser so a
 * reload (the daily one, the watchdog's) does not show a photo twice in a row or hand a new photo
 * its guaranteed turns again. A convenience only: everything works with it empty, blocked or
 * damaged (a private window, cleared site data). Ids and times, nothing else.
 */
const KEY = "ftl.wallMemory.v1";
/** Older turns and sightings are of no use to the rules (the repeat and ratio windows are short). */
const KEEP_MS = 2 * 24 * 3_600_000;

export interface WallMemory {
  history: ShowRecord[];
  /** When each photo first appeared in this wall's feed (ms). */
  seen: Map<string, number>;
  /** Restored from storage (false: a fresh start). */
  restored: boolean;
}

export function loadWallMemory(nowMs: number): WallMemory {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { history: [], seen: new Map(), restored: false };
    const data = JSON.parse(raw) as { history?: unknown; seen?: unknown };
    const history = Array.isArray(data.history)
      ? data.history.filter(
          (h): h is ShowRecord =>
            !!h &&
            typeof (h as ShowRecord).id === "string" &&
            typeof (h as ShowRecord).at === "number" &&
            nowMs - (h as ShowRecord).at < KEEP_MS &&
            (h as ShowRecord).at <= nowMs + 60_000,
        )
      : [];
    const seen = new Map<string, number>();
    if (Array.isArray(data.seen))
      for (const e of data.seen)
        if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number")
          seen.set(e[0], e[1]);
    return { history: history.slice(-HISTORY_LIMIT), seen, restored: true };
  } catch {
    return { history: [], seen: new Map(), restored: false };
  }
}

export function saveWallMemory(history: readonly ShowRecord[], seen: ReadonlyMap<string, number>) {
  try {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ history: history.slice(-HISTORY_LIMIT), seen: [...seen] }),
    );
  } catch {
    // Storage full or blocked: the wall carries on with its memory in the page.
  }
}

/**
 * Note when each listed photo first appeared. On the very first feed of a fresh start every photo
 * counts from when it was taken (they were all there before this wall looked), so only a photo
 * that appears later, or was taken just now, is new. Forgets photos no longer listed.
 */
export function updateSeen(
  seen: Map<string, number> | null,
  photos: readonly { id: string; createdAt: string }[],
  nowMs: number,
): Map<string, number> {
  const first = !seen;
  const map = seen ?? new Map<string, number>();
  const listed = new Set<string>();
  for (const p of photos) {
    listed.add(p.id);
    if (map.has(p.id)) continue;
    const taken = Date.parse(p.createdAt);
    map.set(p.id, first && Number.isFinite(taken) ? Math.min(taken, nowMs) : nowMs);
  }
  for (const id of [...map.keys()]) if (!listed.has(id)) map.delete(id);
  return map;
}
