import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WallImageCache,
  IMAGE_LIMITS,
  preloadQueue,
  type ImageDemand,
  type ImageSnapshot,
} from "@/lib/wall/image-cache";
import { WALL_CONFIG } from "@/config/wall";
import { emptySchedule, photosOnWall, stepSchedule } from "@/lib/wall/scheduler";
import { DEFAULT_PRIORITY } from "@/lib/wall/priority";

const ids = Array.from({ length: 320 }, (_, i) => "image" + i);
function demand(eligible: string[] = ids): ImageDemand {
  return {
    eligible,
    now: Date.now(),
    ordering: "fair",
    priority: DEFAULT_PRIORITY,
    schedule: emptySchedule(4),
    taken: new Map(),
    showNow: new Set(),
    debut: new Set(),
  };
}

function setup() {
  vi.useFakeTimers();
  const urls = new Set<string>();
  let seq = 0;
  const decode = vi.fn(async () => {});
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 600;
      naturalHeight = 1800;
      decode = decode;
      removeAttribute() {}
    },
  );
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const url = "blob:demo" + seq++;
    urls.add(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    urls.delete(url);
  });
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response("fixture"),
  );
  vi.stubGlobal("fetch", request);
  let view: ImageSnapshot = { images: new Map(), failed: 0, pending: 0 };
  const cache = new WallImageCache((snapshot) => {
    view = snapshot;
  });
  return { cache, urls, request, decode, read: () => view };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("wall image lifecycle", () => {
  it("uses staff order and reaches beyond the front of the feed", () => {
    const d = demand();
    d.showNow = new Set(["image311"]);
    d.debut = new Set(["image299"]);
    expect(preloadQueue(d, new Set(["image0"])).slice(0, 3)).toEqual([
      "image311",
      "image299",
      "image1",
    ]);
    d.ordering = "newest";
    d.now = Date.UTC(2026, 11, 20, 2);
    d.taken = new Map(ids.map((id, i) => [id, d.now - i * 1000]));
    expect(preloadQueue(d, new Set())).toContain("image319");
  });
  it("keeps waiting past draws rather than refetching a random queue on every turn", () => {
    const d = demand();
    d.ordering = "newest";
    d.now = Date.UTC(2026, 11, 20, 2);
    d.taken = new Map(ids.map((id) => [id, d.now - 86400000]));
    const waiting = new Set(ids.slice(0, IMAGE_LIMITS.ahead));
    expect(preloadQueue(d, new Set(), waiting)).toEqual([...waiting]);
    d.showNow = new Set(["image304"]);
    expect(preloadQueue(d, new Set(), waiting)[0]).toBe("image304");
  });

  it("loads and shows the tail of a 32-photo cloud feed at a 60 second pace", async () => {
    const { cache, read, request } = setup();
    const d = demand(ids.slice(0, 32));
    d.ordering = "newest";
    d.now = Date.UTC(2026, 11, 20, 2);
    d.taken = new Map(d.eligible.map((id, i) => [id, d.now - 86400000 - i * 5000]));
    const seen = new Set<string>();
    for (let i = 0; i < 3600; i++) {
      cache.update(d);
      if (read().pending) await vi.advanceTimersByTimeAsync(1);
      d.schedule = stepSchedule(d.schedule, {
        ...d,
        ready: new Set(read().images.keys()),
        timings: { ...WALL_CONFIG, visibleMs: 60000 },
        createdAt: d.taken,
        seed: 42,
      });
      for (const id of photosOnWall(d.schedule)) seen.add(id);
      d.now += 1000;
    }
    expect(request).toHaveBeenCalledTimes(32);
    expect(seen).toEqual(new Set(d.eligible));
    cache.dispose();
  });
  it("reuses compressed bytes only while continuously allowed and decodes again", async () => {
    const { cache, request, decode, read } = setup();
    const d = demand(ids.slice(0, 60));
    for (let i = 0; i < 4; i++) {
      d.now += 20_000;
      cache.update(d);
      await vi.advanceTimersByTimeAsync(1);
      d.eligible = [...d.eligible.slice(15), ...d.eligible.slice(0, 15)];
    }
    expect(read().images.has("image0")).toBe(false);
    d.now += 20_000;
    cache.update(d);
    await vi.advanceTimersByTimeAsync(1);
    expect(read().images.has("image0")).toBe(true);
    expect(request).toHaveBeenCalledTimes(60);
    expect(decode.mock.calls.length).toBeGreaterThan(60);
    cache.update({ ...d, eligible: [] });
    cache.update({ ...d, eligible: ["image0"], now: d.now + 20000 });
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(61);
    cache.dispose();
  });
  it("bounds speculative traffic and evicts old URLs but keeps an on-screen image pinned", async () => {
    const { cache, urls, read, request } = setup();
    const d = demand();
    cache.update(d);
    await vi.advanceTimersByTimeAsync(1);
    expect(request.mock.calls.length).toBeLessThanOrEqual(IMAGE_LIMITS.ahead);
    const first = read().images.get("image0");
    expect(first).toBeTruthy();
    d.schedule.slots[0] = { photoId: "image0", phase: "VISIBLE", since: 0 };
    for (let i = 1; i <= 10; i++) {
      d.now += 20000;
      d.eligible = ["image0", ...ids.slice(i * 20)];
      cache.update(d);
      await vi.advanceTimersByTimeAsync(1);
      expect(read().images.get("image0")).toBe(first);
      expect(urls.size).toBeLessThanOrEqual(IMAGE_LIMITS.capacity);
    }
    cache.update({ ...d, eligible: [] });
    expect(urls.size).toBe(0);
    expect(read().images.size).toBe(0);
    cache.dispose();
  });
  it("drops withdrawn work even if decode finishes late", async () => {
    const { cache, urls, read, decode } = setup();
    let release!: () => void;
    decode.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    cache.update(demand(["a"]));
    await vi.advanceTimersByTimeAsync(1);
    expect(read().images.size).toBe(0);
    expect(urls.size).toBe(1);
    cache.update(demand([]));
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(read().images.size).toBe(0);
    expect(urls.size).toBe(0);
    cache.dispose();
  });
  it("backs off on corrupt data and stops after the retry budget", async () => {
    const { cache, urls, read, request, decode } = setup();
    decode.mockRejectedValue(new Error("invalid image"));
    for (let i = 0; i < 65; i++) {
      cache.update(demand(["bad"]));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(request).toHaveBeenCalledTimes(1 + IMAGE_LIMITS.retryDelays.length);
    expect(read().failed).toBe(1);
    expect(urls.size).toBe(0);
    cache.dispose();
  });
  it("aborts a stalled image without delaying another one and revokes on unmount", async () => {
    const { cache, urls, read, request } = setup();
    request.mockImplementationOnce(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new Error("timeout")));
        }),
    );
    cache.update(demand(["slow", "ok"]));
    await vi.advanceTimersByTimeAsync(10);
    expect(read().images.has("ok")).toBe(true);
    await vi.advanceTimersByTimeAsync(IMAGE_LIMITS.timeout);
    expect(read().failed).toBe(1);
    expect(read().pending).toBe(0);
    cache.dispose();
    expect(urls.size).toBe(0);
  });
});
