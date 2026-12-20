import { WALL_CONFIG } from "@/config/wall";
import { priorityOrder, seededRandom, type WallPriority } from "./priority";
import { photosOnWall, type WallSchedule } from "./scheduler";

export const IMAGE_LIMITS = {
  capacity: 32,
  ahead: 16,
  parallel: 3,
  // Keep speculative downloads below the venue rate limits, even when
  // the weighted draw changes completely on every scheduler step.
  refillMs: 1_000,
  timeout: 10_000,
  retryDelays: [2_000, 8_000, 30_000],
} as const;

export interface ImageDemand {
  eligible: readonly string[];
  schedule: WallSchedule;
  showNow: ReadonlySet<string>;
  debut: ReadonlySet<string>;
  priority: WallPriority;
  taken: ReadonlyMap<string, number>;
  ordering: "newest" | "fair";
  now: number;
}

/** Predict the next two full walls with a copy of the PRNG. Feeding only
 * the first page of newest ids would permanently starve the older photos. */
export function preloadQueue(d: ImageDemand, blocked: ReadonlySet<string>) {
  const { schedule, eligible, now } = d;
  const onWall = new Set(photosOnWall(schedule));
  const memory = schedule.memory;
  const available = eligible.filter((id) => !blocked.has(id) && !onWall.has(id));
  const urgent = available.filter((id) => d.showNow.has(id));
  const arrivals = available.filter(
    (id) => d.debut.has(id) && schedule.lastShown[id] === undefined,
  );
  const resting = (id: string) =>
    schedule.lastShown[id] !== undefined && now - schedule.lastShown[id]! < WALL_CONFIG.cooldownMs;
  let order = available.filter((id) => !resting(id));
  if (d.ordering === "newest" && eligible.length > IMAGE_LIMITS.capacity) {
    const unavailable = new Set([
      ...onWall,
      ...blocked,
      ...urgent,
      ...arrivals,
      ...available.filter(resting),
    ]);
    order = priorityOrder(
      {
        photos: eligible.map((id) => ({
          id,
          createdAt: d.taken.get(id) ?? Number.NaN,
          publishedAt: memory?.seen[id],
        })),
        nowMs: now,
        settings: d.priority,
        history: {
          recent: memory?.recent ?? [],
          shown: new Map(Object.entries(memory?.shown ?? {})),
          lastShownAt: new Map(Object.entries(schedule.lastShown)),
        },
        random: seededRandom(memory?.seed ?? 1).next,
        unavailable,
        newWindowMs: WALL_CONFIG.debutWindowMs,
      },
      IMAGE_LIMITS.ahead,
    ).map((p) => p.id);
  }
  return [...new Set([...urgent, ...arrivals, ...order])].slice(0, IMAGE_LIMITS.ahead);
}

export interface ImageSnapshot {
  images: ReadonlyMap<string, string>;
  failed: number;
  pending: number;
}

async function loadPhoto(id: string, signal: AbortSignal) {
  const res = await fetch(`/api/wall/photos/${id}/image`, { cache: "no-store", signal });
  if (!res.ok) throw new Error("wall image unavailable");
  const blob = await res.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const img = new Image();
  const abort = () => {
    img.removeAttribute("src");
  };
  try {
    signal.addEventListener("abort", abort, { once: true });
    img.src = url;
    await img.decode();
    signal.throwIfAborted();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("invalid dimensions");
    return url;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** One instance per mounted wall. Only it owns the URLs. React receives immutable
 * snapshots, so no async state updater can resurrect a revoked URL. */
export class WallImageCache {
  private images = new Map<string, string>();
  private loading = new Map<string, AbortController>();
  private failures = new Map<string, { attempts: number; retryAt: number }>();
  private queue: string[] = [];
  private pinned = new Set<string>();
  private last: ImageSnapshot | undefined;
  private stopped = false;
  private credits: number = IMAGE_LIMITS.ahead;
  private refillAt: number | null = null;
  private urgent = new Set<string>();
  private readonly publish: (snapshot: ImageSnapshot) => void;

  constructor(publish: (snapshot: ImageSnapshot) => void) {
    this.publish = publish;
  }

  update(d: ImageDemand) {
    if (this.stopped) return;
    const allowed = new Set(d.eligible);
    this.pinned = new Set(photosOnWall(d.schedule).filter((id) => allowed.has(id)));
    for (const [id, job] of this.loading)
      if (!allowed.has(id)) {
        this.loading.delete(id);
        job.abort();
      }
    for (const id of this.images.keys()) if (!allowed.has(id)) this.drop(id);
    for (const id of this.failures.keys()) if (!allowed.has(id)) this.failures.delete(id);
    const blocked = new Set(
      [...this.failures].filter(([, f]) => f.retryAt > d.now).map(([id]) => id),
    );
    this.queue = [
      ...[...this.pinned].filter((id) => !this.images.has(id) && !blocked.has(id)),
      ...preloadQueue(d, blocked),
    ];
    // Touch visible and predicted entries. Eviction starts at the oldest unused one.
    for (const id of [...this.pinned, ...this.queue]) {
      const url = this.images.get(id);
      if (url) {
        this.images.delete(id);
        this.images.set(id, url);
      }
    }
    this.urgent = new Set([...d.showNow, ...d.debut]);
    if (this.refillAt === null || d.now < this.refillAt) this.refillAt = d.now;
    const refill = Math.floor((d.now - this.refillAt) / IMAGE_LIMITS.refillMs);
    this.credits = Math.min(IMAGE_LIMITS.ahead, this.credits + refill);
    this.refillAt += refill * IMAGE_LIMITS.refillMs;
    this.pump();
  }

  private drop(id: string) {
    const url = this.images.get(id);
    if (url) URL.revokeObjectURL(url);
    this.images.delete(id);
  }

  private pump() {
    if (this.stopped) return;
    for (const id of this.queue) {
      // Leave one lane free for a newly approved photo behind slow downloads.
      const urgent = this.urgent.has(id) || this.pinned.has(id);
      if (this.loading.size >= IMAGE_LIMITS.parallel || this.credits < 1) break;
      if (!urgent && (this.loading.size >= IMAGE_LIMITS.parallel - 1 || this.credits === 1))
        continue;
      if (this.images.has(id) || this.loading.has(id)) continue;
      const job = new AbortController();
      this.loading.set(id, job);
      this.credits--;
      void this.download(id, job);
    }
    const last = this.last;
    if (
      last &&
      last.failed === this.failures.size &&
      last.pending === this.loading.size &&
      last.images.size === this.images.size &&
      [...this.images].every(([id, url]) => last.images.get(id) === url)
    )
      return;
    this.last = {
      images: new Map(this.images),
      failed: this.failures.size,
      pending: this.loading.size,
    };
    this.publish(this.last);
  }

  private async download(id: string, job: AbortController) {
    const timer = setTimeout(() => job.abort(), IMAGE_LIMITS.timeout);
    try {
      const url = await loadPhoto(id, job.signal);
      if (this.loading.get(id) !== job || job.signal.aborted) {
        URL.revokeObjectURL(url);
        return;
      }
      this.images.set(id, url);
      this.failures.delete(id);
      while (this.images.size > IMAGE_LIMITS.capacity) {
        const victim = [...this.images.keys()].find(
          (key) => !this.pinned.has(key) && !this.queue.includes(key),
        );
        if (!victim) break;
        this.drop(victim);
      }
    } catch {
      if (this.loading.get(id) !== job) return;
      const attempts = (this.failures.get(id)?.attempts ?? 0) + 1;
      const delay = IMAGE_LIMITS.retryDelays[attempts - 1] ?? Infinity;
      this.failures.set(id, { attempts, retryAt: Date.now() + delay });
      this.queue = this.queue.filter((key) => key !== id);
    } finally {
      clearTimeout(timer);
      if (this.loading.get(id) === job) {
        this.loading.delete(id);
        this.pump();
      }
    }
  }

  reconnect() {
    this.failures.clear();
  }

  dispose() {
    this.stopped = true;
    for (const job of this.loading.values()) job.abort();
    this.loading.clear();
    for (const id of this.images.keys()) this.drop(id);
    this.failures.clear();
  }
}
