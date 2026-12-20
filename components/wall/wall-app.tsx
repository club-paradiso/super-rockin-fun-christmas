"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { WALL_CONFIG } from "@/config/wall";
import { ENTRANCE_ASSETS, ENTRANCE_TIMING } from "@/config/wall-entrance";
import { DEFAULT_WALL_THEME, getWallTheme } from "@/config/wall-themes";
import { fitTheme, wallPhotoShadow } from "@/lib/wall/themes";
import { entranceDoneMs, playableEffect } from "@/lib/wall/entrance";
import { planWallFit } from "@/lib/wall/fit";
import { framedPhotoFrame, MOBILE_FRAME_ID } from "@/config/mobile";
import {
  PHONE_CARD,
  framedPhotoBox,
  isStripShape,
  phoneCardBox,
  stripPairBoxes,
  wallLayout,
  type Rect,
} from "@/lib/wall/layout";
import { PRIORITY_FIELDS, resolvePriority, type WallPriority } from "@/lib/wall/priority";
import {
  emptySchedule,
  photosOnWall,
  slotPhotos,
  stepSchedule,
  type WallSchedule,
} from "@/lib/wall/scheduler";
import { wallScreenState, type WallFeed } from "@/lib/wall/states";
import { msUntilDaily, shouldReload } from "@/lib/wall/watchdog";
import { WallEntrance } from "./entrance";
import { Clip, WallScene } from "./wall-scene";
import { WallFullscreenButton, useFullscreenButton } from "./fullscreen-button";
import { enterWallFullscreen } from "@/lib/wall/fullscreen";
import { WallCheck } from "./wall-check";

const RELOAD_KEY = "ftl-wall-reloaded-at";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** Does this screen ask for less motion? Then no entrance effect is played (D133). */
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(REDUCED_MOTION);
      media?.addEventListener?.("change", changed);
      return () => media?.removeEventListener?.("change", changed);
    },
    () => window.matchMedia?.(REDUCED_MOTION).matches ?? false,
    () => false,
  );
}

/**
 * Reload the page, remembering when, so the watchdog never loops faster than once a minute.
 * Only when the server answers: a reload while the hub cannot be reached leaves the browser's own
 * "cannot connect" page, which nothing brings back (and inside a show program nobody sees why).
 * False = not reloaded; the caller tries again later.
 */
let reloading = false;
async function reloadPage(): Promise<boolean> {
  if (reloading) return false;
  reloading = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(window.location.href, {
      method: "HEAD",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    reloading = false;
  }
  try {
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage unavailable: the reload still helps.
  }
  window.location.reload();
  return true;
}

interface ScreenSize {
  width: number;
  height: number;
}

/**
 * The wall's own size in CSS px, kept current through everything that changes it: window resizes,
 * entering and leaving fullscreen, the window moving to another monitor, rotation, the iPad/phone
 * address bar (visual viewport). Measured
 * on the wall element itself, once per animation frame at most, and only set when it changed.
 * A host that draws the page off screen may not run animation frames (lib/wall/embed.ts), so a
 * short timer measures when the frame does not come, and a slow one catches a size change that
 * sent no event at all: the wall must never keep the shape of a size it no longer has.
 * Null until mounted, so the server render and the first client render agree.
 */
function useScreenSize(ref: React.RefObject<HTMLElement | null>): ScreenSize | null {
  const [size, setSize] = useState<ScreenSize | null>(null);
  useEffect(() => {
    let raf = 0;
    let timer = 0;
    const read = () => {
      if (raf) cancelAnimationFrame(raf);
      if (timer) window.clearTimeout(timer);
      raf = 0;
      timer = 0;
      const el = ref.current;
      const rect = el?.getBoundingClientRect();
      const width = Math.round(rect?.width || window.innerWidth);
      const height = Math.round(rect?.height || window.innerHeight);
      setSize((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    const schedule = () => {
      if (raf || timer) return;
      raf = requestAnimationFrame(read);
      timer = window.setTimeout(read, 250);
    };
    read();
    const slow = window.setInterval(schedule, 2_000);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    if (ref.current) observer?.observe(ref.current);
    window.addEventListener("resize", schedule);
    window.addEventListener("orientationchange", schedule);
    document.addEventListener("fullscreenchange", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (timer) window.clearTimeout(timer);
      window.clearInterval(slow);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
      document.removeEventListener("fullscreenchange", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [ref]);
  return size;
}

/**
 * The media wall. Polls /api/wall/feed, keeps eligible images in memory (object URLs) and lets
 * the pure scheduler decide what enters and leaves, in the hub's fair rotation order. Anything
 * the server stops listing disappears on the same render; after WALL_CONFIG.offlineGraceMs
 * without a successful poll every cached photo is dropped, because the wall can no longer learn
 * about hides or deletions.
 *
 * The page needs no enrollment (D86). The feed says who this screen is: an enrolled venue
 * `display` also sends a heartbeat and reports each photo it puts up (/api/wall/shown, the
 * exposure log the rotation is built on); the `public` audience only reads. The feed also names
 * the background theme (D85), so staff change it for every screen at once.
 */
export function WallApp({
  canvas = null,
  lite = false,
  initialTheme = DEFAULT_WALL_THEME,
  embed = false,
  check = false,
  minPhotos = 0,
}: {
  /** ?photos=N: hang at least this many on this screen (0 = the fit decides). */
  minPhotos?: number;
  /** Inside another program's web view (?embed=1, lib/wall/embed.ts): no fullscreen, no frame watchdog. */
  embed?: boolean;
  /** Staff check (?check=1): numbers over the wall. */
  check?: boolean;
  /** The LED's input size (WALL_CANVAS / ?canvas=); null = this screen. The scene is fitted into it. */
  canvas?: { width: number; height: number } | null;
  /** Low-spec mode: fades only, fewer photos. */
  lite?: boolean;
  /** The theme at page load; the feed takes over from the first poll. */
  initialTheme?: string;
}) {
  const mainRef = useRef<HTMLElement>(null);
  const viewport = useScreenSize(mainRef);
  // 전체화면: the button, a double-click or F go in; only Escape (the browser's own) comes out.
  // Inside another program fullscreen is that program's: no button, no key, no double-click.
  const showFullscreenButton = useFullscreenButton(!embed);
  useEffect(() => {
    if (embed) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey)
        enterWallFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embed]);
  const [feed, setFeed] = useState<WallFeed | null>(null);
  // Screen-adaptive fit (D110): the wall measures the screen it is on (or the LED's input size,
  // WALL_CANVAS / ?canvas=) and lib/wall/fit.ts picks the theme's cut (D91), the run of slots and
  // the scale that hang the photos as large as this screen allows, the picture covering the screen.
  const themeId = feed?.theme ?? initialTheme;
  const shape = canvas ?? viewport;
  const aspect = shape ? shape.width / shape.height : null;
  const baseTheme = useMemo(() => getWallTheme(themeId), [themeId]);
  // The plan on screen wins near-ties, so resizing a window does not flip between two plans.
  // Kept as state: when a new plan wins it is stored, and the next render confirms it.
  const [planKey, setPlanKey] = useState<string | null>(null);
  const plan = useMemo(
    () =>
      shape
        ? planWallFit(
            baseTheme,
            { width: shape.width, height: shape.height },
            {
              lite,
              prefer: planKey,
              minSlots: minPhotos,
            },
          )
        : null,
    [baseTheme, shape, lite, planKey, minPhotos],
  );
  if (plan && plan.key !== planKey) setPlanKey(plan.key);
  // Before the first measurement: the closest cut, every slot (only for the server render).
  const theme = useMemo(
    () => plan?.theme ?? fitTheme(baseTheme, aspect),
    [plan, baseTheme, aspect],
  );
  const layout = useMemo(
    () => plan?.layout ?? wallLayout(theme.scene, lite ? theme.liteSlots : undefined),
    [plan, theme, lite],
  );
  const slotCount = layout.slots.length;
  const slotsRef = useRef(slotCount);
  // Only an enrolled venue display reports back (heartbeat, exposure log).
  const isDisplay = feed?.audience === "display";

  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map());
  const [schedule, setSchedule] = useState<WallSchedule>(() => emptySchedule(0));
  // The scene decides how many photos hang at once; the next tick starts a fresh line if the
  // shape changed (lib/wall/scheduler.ts works on a fixed number of slots).
  useEffect(() => {
    slotsRef.current = slotCount;
  }, [slotCount]);

  // Frames drawn since the last heartbeat (frame rate for /admin → 키오스크).
  const frames = useRef({ count: 0, since: 0 });

  // Watchdog (docs/ARCHITECTURE.md 1.8): reload if drawing stalls or an error escapes, at most
  // once a minute; plus one planned reload a day.
  useEffect(() => {
    let lastFrameAt = Date.now();
    let errored = false;
    let raf = 0;
    const frame = () => {
      lastFrameAt = Date.now();
      frames.current.count++;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const onError = () => {
      errored = true;
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onError);
    const check = setInterval(() => {
      let lastReloadAt: number | null = null;
      try {
        lastReloadAt = Number(sessionStorage.getItem(RELOAD_KEY)) || null;
      } catch {}
      if (
        shouldReload({
          now: Date.now(),
          lastFrameAt,
          visible: document.visibilityState === "visible",
          errored,
          lastReloadAt,
          stallMs: WALL_CONFIG.watchdog.stallMs,
          minReloadGapMs: WALL_CONFIG.watchdog.minReloadGapMs,
          watchFrames: !embed,
        })
      )
        void reloadPage();
      errored = false;
    }, 2_000);
    // The planned reload waits for the server: tried again every minute until it answers.
    let daily = setTimeout(
      function planned() {
        void reloadPage().then((done) => {
          if (!done) daily = setTimeout(planned, 60_000);
        });
      },
      msUntilDaily(new Date(), WALL_CONFIG.watchdog.dailyReloadAt),
    );
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(check);
      clearTimeout(daily);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onError);
    };
  }, [embed]);

  const fresh = lastOkAt !== null && now - lastOkAt <= WALL_CONFIG.offlineGraceMs;
  const eligible = useMemo(
    () => (fresh && feed?.mode === "live" ? feed.photos.map((p) => p.id) : []),
    [fresh, feed],
  );
  const allowed = useMemo(() => new Set(eligible), [eligible]);
  // Plain phone photos (D66, no frame) hang as a card instead of a strip; framed ones (D93) do not.
  const phonePhotos = useMemo(
    () =>
      new Set(
        feed?.mode === "live"
          ? feed.photos.filter((p) => p.frameId === MOBILE_FRAME_ID).map((p) => p.id)
          : [],
      ),
    [feed],
  );
  // Booth photos by frame: a frame that is not a 1:3 strip hangs wider (D77).
  const photoFrames = useMemo(
    () => new Map(feed?.mode === "live" ? feed.photos.map((p) => [p.id, p.frameId]) : []),
    [feed],
  );
  const showNow = useMemo(
    () => new Set(fresh && feed?.mode === "live" ? feed.showNow : []),
    [fresh, feed],
  );
  // 「등장 효과」 (D133): the entrance of each show-now photo and debut, as the server gave it.
  // None in low-spec mode or with reduced motion: those walls keep the plain hang and fade.
  const reducedMotion = useReducedMotion();
  const effects = useMemo(
    () =>
      new Map<string, string>(
        fresh && feed?.mode === "live" && !lite && !reducedMotion
          ? Object.entries(feed.effects ?? {})
          : [],
      ),
    [fresh, feed, lite, reducedMotion],
  );
  useEffect(() => {
    if (lite || reducedMotion) return;
    // The light's two pictures, fetched ahead so the first flight does not start blank.
    for (const src of Object.values(ENTRANCE_ASSETS)) new Image().src = src;
  }, [lite, reducedMotion]);
  // The public audience cannot acknowledge a show-now request (it only reads, D86): this wall
  // remembers which asking it has already put up (photo id → the time staff asked) and does
  // not treat it as urgent again. An enrolled display reports instead and the server clears it.
  const showNowAt = useMemo(
    () =>
      fresh && feed?.mode === "live" && feed.audience === "public" ? (feed.showNowAt ?? {}) : null,
    [fresh, feed],
  );
  const served = useRef(new Map<string, string>());
  // Tall strips may hang two to a slot (up to `maxPhotos`), never in low-spec mode.
  const stripShape = theme.scene.strip;
  const pairable = useMemo(() => {
    if (lite || feed?.mode !== "live") return new Set<string>();
    return new Set(
      feed.photos
        .filter((p) => {
          if (p.frameId === MOBILE_FRAME_ID) return false;
          const f = framedPhotoFrame(p.frameId);
          return isStripShape({ width: f.outputWidth, height: f.outputHeight }, stripShape);
        })
        .map((p) => p.id),
    );
  }, [feed, lite, stripShape]);
  // Just approved, never shown: the wall makes room for them (lib/wall/scheduler.ts). D131: only
  // photos that became eligible while this page was watching. What the first live feed already
  // held was approved before the page opened (a reload, the daily reload, the show program
  // restarted): on the cloud and the public wall every photo of the last 30 minutes would
  // otherwise count as a debut, fill every place, and a photo approved now could not push any of
  // them out, so it waited a whole turn.
  const knownAtStart = useRef<ReadonlySet<string> | null>(null);
  if (knownAtStart.current === null && fresh && feed?.mode === "live")
    knownAtStart.current = new Set(feed.photos.map((p) => p.id));
  const debut = useMemo(() => {
    if (!fresh || feed?.mode !== "live") return new Set<string>();
    const before = knownAtStart.current;
    return new Set((feed.debut ?? []).filter((id) => !before?.has(id)));
  }, [fresh, feed]);

  // What is on screen right now, and what went up since the last report (read by the poller).
  const onWallRef = useRef<string[]>([]);
  const unreported = useRef<string[]>([]);
  useEffect(() => {
    const ids = photosOnWall(schedule);
    for (const slot of schedule.slots) {
      if (slot.phase !== "ENTER") continue;
      for (const id of slotPhotos(slot))
        if (!onWallRef.current.includes(id))
          unreported.current = [...unreported.current, id].slice(-50);
    }
    onWallRef.current = ids;
  }, [schedule]);

  // Feed polling.
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A display asks every `pollMs`, the public audience every `publicPollMs` (it is told which
    // it is by the answer; until then, the display pace).
    let pace: number = WALL_CONFIG.pollMs;
    const next = () => {
      if (!stopped) timer = setTimeout(() => void poll().finally(next), pace);
    };
    async function poll() {
      // Only one request may be active. A slow earlier poll must never overwrite
      // a newer PAUSE WALL or SHOW HOLDING SCREEN response.
      if (stopped || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), WALL_CONFIG.pollTimeoutMs);
      try {
        const q = new URLSearchParams();
        if (onWallRef.current.length) q.set("on", onWallRef.current.join(","));
        if (slotsRef.current) q.set("slots", String(slotsRef.current));
        const res = await fetch(`/api/wall/feed?${q}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (stopped) return;
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as WallFeed;
        if (stopped) return;
        pace = body.audience === "public" ? WALL_CONFIG.publicPollMs : WALL_CONFIG.pollMs;
        setFeed(body);
        setOnline(true);
        setLastOkAt(Date.now());
        // The public audience never reports: the server would refuse it anyway.
        if (body.audience === "display") void report();
        else unreported.current = [];
      } catch {
        if (!stopped) setOnline(false);
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
    }
    /** Exposure report. Unsent entries are kept (max 50) and retried with the next poll. */
    async function report() {
      const shown = unreported.current;
      try {
        const res = await fetch("/api/wall/shown", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ shown, onWall: onWallRef.current }),
        });
        if (res.ok) unreported.current = unreported.current.slice(shown.length);
      } catch {
        // Retried after the next successful poll.
      }
    }
    void poll().finally(next);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  // Heartbeat, so staff can see the display in /admin → 키오스크, with its frame rate and (in
  // Chromium) JS memory: the numbers a long run is judged by (docs/ARCHITECTURE.md 1.8).
  useEffect(() => {
    if (!isDisplay) return;
    frames.current = { count: 0, since: Date.now() };
    const beat = () => {
      const t = Date.now();
      const { count, since } = frames.current;
      frames.current = { count: 0, since: t };
      const seconds = (t - since) / 1000;
      const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      return fetch("/api/kiosk/heartbeat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          queueDepth: 0,
          camera: "unknown",
          frameRate: seconds >= 1 ? Math.round((count / seconds) * 10) / 10 : null,
          memoryMb: heap ? Math.round(heap.usedJSHeapSize / 1_048_576) : null,
        }),
      }).catch(() => undefined);
    };
    void beat();
    const id = setInterval(beat, WALL_CONFIG.heartbeatMs);
    return () => clearInterval(id);
  }, [isDisplay]);

  // Image cache: load what is newly eligible (one at a time), release what is not.
  const loading = useRef(new Set<string>());
  const allowedNow = useRef(allowed);
  useEffect(() => {
    allowedNow.current = allowed;
  }, [allowed]);
  // A download that outlives one feed poll is still kept (a just-approved photo must not wait
  // for the next poll to be fetched again); only leaving the page throws it away.
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setImages((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const [id, url] of prev) {
          if (!allowed.has(id)) {
            URL.revokeObjectURL(url);
            next.delete(id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      for (const id of eligible) {
        if (cancelled) return;
        if (images.has(id) || loading.current.has(id)) continue;
        loading.current.add(id);
        try {
          const res = await fetch(`/api/wall/photos/${id}/image`, { cache: "no-store" });
          if (!res.ok) continue;
          const blob = await res.blob();
          // Eligibility can change while the request is in flight. Never cache a
          // withdrawn photo, even if React schedules this state update later.
          if (unmounted.current || !allowedNow.current.has(id)) continue;
          const url = URL.createObjectURL(blob);
          setImages((prev) => {
            if (unmounted.current || !allowedNow.current.has(id) || prev.has(id)) {
              URL.revokeObjectURL(url);
              return prev;
            }
            return new Map(prev).set(id, url);
          });
        } catch {
          // Network hiccup: the next feed poll retries.
        } finally {
          loading.current.delete(id);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // `images` is read only to skip work already done; reacting to it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, allowed]);

  // Scheduler tick.
  // Staff pace (D92). An older server that sends none keeps the built-in timing.
  const visibleMs = feed?.pace?.visibleMs ?? WALL_CONFIG.visibleMs;
  // Staff priority (D125): what the feed says; a missing or unreadable one keeps the last that
  // worked, else the defaults, and says so on the console (never silently).
  const lastPriority = useRef<WallPriority | null>(null);
  const priority = useMemo(() => {
    const resolved = resolvePriority(feed?.priority, lastPriority.current);
    if (resolved.problems.length || (feed && !feed.priority))
      console.warn(
        "[wall] priority",
        feed?.priority ? resolved.problems : "missing",
        resolved.source,
      );
    if (!resolved.problems.length && feed?.priority) lastPriority.current = resolved.value;
    return resolved.value;
  }, [feed]);
  const taken = useMemo(
    () => new Map((feed?.photos ?? []).map((p) => [p.id, Date.parse(p.createdAt)])),
    [feed],
  );
  const pace = {
    eligible,
    images,
    showNow,
    showNowAt,
    effects,
    debut,
    pairable,
    ordering: feed?.ordering ?? "fair",
  } as const;
  // Where the places hang, for the scheduler: it fills the wall from its middle (D136).
  const places = useMemo(() => layout.slots.map((slot) => slot.x), [layout]);
  const latest = useRef({ ...pace, visibleMs, priority, taken, places });
  useEffect(() => {
    latest.current = { ...pace, visibleMs, priority, taken, places };
  });
  // One seed per page load: two walls on the cloud do not show the same photos in step.
  const seedRef = useRef(0);
  const stepRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    seedRef.current = (Date.now() ^ Math.floor(Math.random() * 2 ** 31)) >>> 0;
    const step = () => {
      const t = Date.now();
      setNow(t);
      // Read outside the updater, which must stay pure: the askings this wall already put up.
      const asked = latest.current.showNowAt;
      const showNow = asked
        ? new Set([...latest.current.showNow].filter((id) => served.current.get(id) !== asked[id]))
        : latest.current.showNow;
      setSchedule((prev) => {
        const s = prev.slots.length === slotsRef.current ? prev : emptySchedule(slotsRef.current);
        return stepSchedule(s, {
          now: t,
          eligible: latest.current.eligible,
          ready: new Set(latest.current.images.keys()),
          timings: { ...WALL_CONFIG, visibleMs: latest.current.visibleMs },
          ordering: latest.current.ordering,
          showNow,
          effects: latest.current.effects,
          debut: latest.current.debut,
          pairable: latest.current.pairable,
          places: latest.current.places,
          priority: latest.current.priority,
          createdAt: latest.current.taken,
          seed: seedRef.current,
        });
      });
    };
    stepRef.current = step;
    const id = setInterval(step, WALL_CONFIG.tickMs);
    return () => {
      stepRef.current = null;
      clearInterval(id);
    };
  }, []);
  // A show-now photo that goes up on the public wall is served: mark that asking, once, when the
  // photo enters because of it. A photo already hanging (or leaving) when staff asked is not
  // served by that: it comes back for the asking when it has left. Askings the feed no longer
  // lists are forgotten (declared before the extra step below, which reads `served`).
  const markedEntries = useRef(new Set<string>());
  useEffect(() => {
    if (!showNowAt) {
      served.current.clear();
      markedEntries.current.clear();
      return;
    }
    for (const id of [...served.current.keys()])
      if (showNowAt[id] === undefined) served.current.delete(id);
    const entering = new Set<string>();
    for (const slot of schedule.slots) {
      if (!slot.photoId || !slot.asked || slot.phase !== "ENTER") continue;
      const entry = `${slot.photoId}:${slot.since}`;
      entering.add(entry);
      const at = showNowAt[slot.photoId];
      if (at !== undefined && !markedEntries.current.has(entry))
        served.current.set(slot.photoId, at);
    }
    markedEntries.current = entering;
  }, [schedule, showNowAt]);
  // D131: a just-approved photo whose picture has arrived does not wait for the next tick. One
  // extra step only when a debut or show-now image becomes ready; the 1 s tick stays the pace.
  const urgentReady = useMemo(() => {
    const ids: string[] = [];
    for (const id of images.keys()) if (debut.has(id) || showNow.has(id)) ids.push(id);
    return ids.sort().join(",");
  }, [images, debut, showNow]);
  useEffect(() => {
    if (!urgentReady) return;
    latest.current = { ...latest.current, images, debut, showNow };
    stepRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urgentReady]);

  const screen = wallScreenState({
    booted: feed !== null,
    online,
    maintenance: feed !== null && feed.mode !== "live",
    approvedCount: eligible.length,
  });

  // The stage is what the plan was made for: the LED's input size with ?canvas= / WALL_CANVAS
  // (letterboxed into this monitor, to preview the LED), else this screen.
  const stage = canvas ?? viewport;
  const preview =
    canvas && viewport
      ? Math.min(viewport.width / canvas.width, viewport.height / canvas.height)
      : 1;
  const banded = plan
    ? {
        x: plan.bands.left + plan.bands.right > 0.5,
        y: plan.bands.top + plan.bands.bottom > 0.5,
      }
    : null;
  const hasBands = !!banded && (banded.x || banded.y);
  // The 2× picture only where the screen shows the scene enlarged (a 16:9 TV), never in low-spec
  // mode: it costs four times the memory.
  const hiDpi =
    !lite &&
    !!plan &&
    plan.scale * preview * (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1) >
      1.05;
  // Screen-relative text unit: what the scene unit was on the 3840 × 1080 LED (1.08 px), shrinking
  // with the screen, never so small a portrait screen cannot read it, never wider than the screen.
  const unit = stage
    ? Math.min(
        Math.max(
          Math.min(stage.height, stage.width * (1080 / 3840)),
          Math.min(stage.width, stage.height) * 0.9,
        ) / 1000,
        stage.width / 1100,
      )
    : 1;
  // The "empty wall" note where the theme puts it, kept on screen when the picture is cropped.
  const emptyTop =
    plan && stage
      ? Math.min(
          Math.max(plan.offset.y + plan.scale * theme.emptyTextY, stage.height * 0.06),
          stage.height * 0.86,
        )
      : 0;

  return (
    <main
      ref={mainRef}
      data-testid="wall"
      data-wall-state={screen}
      data-wall-mode={feed?.mode ?? "boot"}
      data-wall-audience={feed?.audience ?? "unknown"}
      data-fit={plan?.key ?? ""}
      data-fit-scale={plan ? plan.scale.toFixed(4) : ""}
      data-fit-coverage={plan ? plan.coverage.toFixed(4) : ""}
      data-wall-embed={embed ? "1" : undefined}
      data-wall-show-ms={visibleMs}
      data-wall-priority={PRIORITY_FIELDS.map((f) => priority[f]).join("/")}
      style={{ background: theme.fallbackColor }}
      className={`wall-stage relative h-dvh w-full overflow-hidden ${showFullscreenButton ? "cursor-default" : "cursor-none"}`}
      onDoubleClick={embed ? undefined : () => enterWallFullscreen()}
    >
      {viewport && stage && plan && (
        <div
          data-testid="wall-stage-box"
          className="absolute overflow-hidden"
          style={{
            left: (viewport.width - stage.width * preview) / 2,
            top: (viewport.height - stage.height * preview) / 2,
            width: stage.width,
            height: stage.height,
            transform: preview === 1 ? undefined : `scale(${preview})`,
            transformOrigin: "0 0",
            background: theme.fallbackColor,
          }}
        >
          {hasBands && !lite && (
            // The same picture, blurred and dimmed, behind the bands the photos could not avoid.
            // eslint-disable-next-line @next/next/no-img-element -- static, same-origin, works offline
            <img
              key={theme.background}
              src={theme.background}
              alt=""
              aria-hidden
              data-testid="wall-ambient"
              className="wall-ambient absolute inset-0 h-full w-full object-cover"
            />
          )}
          <div
            className="absolute"
            style={{
              left: plan.offset.x,
              top: plan.offset.y,
              width: layout.width,
              height: layout.height,
              transform: `scale(${plan.scale})`,
              transformOrigin: "0 0",
            }}
          >
            <WallScene
              theme={theme}
              aspect={aspect}
              layout={layout}
              lite={lite}
              still={reducedMotion}
              feather={banded}
              mark={plan.mark}
              hiDpi={hiDpi}
            >
              {schedule.slots.map((slot, i) => {
                const place = layout.slots[i];
                const url =
                  slot.photoId && allowed.has(slot.photoId) ? images.get(slot.photoId) : null;
                if (!place || !slot.photoId || !slot.phase || !url) return null;
                if (phonePhotos.has(slot.photoId)) {
                  const card = phoneCardBox(place, theme.wideMax);
                  const cardScale = card.width / PHONE_CARD.width;
                  return (
                    <figure
                      key={`${i}-${slot.photoId}`}
                      data-testid="wall-photo"
                      data-photo-id={slot.photoId}
                      data-phase={slot.phase}
                      data-kind="phone"
                      className="absolute"
                      style={{
                        left: card.x,
                        top: place.y,
                        width: card.width,
                        height: card.height + (card.y - place.y),
                        transform: `rotate(${place.tilt}deg)`,
                        transformOrigin: "50% 0",
                      }}
                    >
                      <div
                        className={`relative h-full w-full ${slot.phase === "EXIT" ? "wall-photo-exit" : "wall-photo-enter"}`}
                      >
                        <Clip theme={theme} slot={i} />
                        <div
                          className="absolute inset-x-0 bottom-0 flex flex-col bg-(--wall-card)"
                          style={{
                            top: card.y - place.y,
                            padding: `${PHONE_CARD.margin * cardScale}px ${PHONE_CARD.margin * cardScale}px 0`,
                            boxShadow: wallPhotoShadow("box"),
                          }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- blob: URL from our server */}
                          <img
                            src={url}
                            alt=""
                            data-testid="wall-photo-image"
                            className="w-full bg-(--wall-card-mat) object-contain"
                            style={{ height: PHONE_CARD.photoHeight * cardScale }}
                          />
                          <p
                            className="flex flex-1 items-center justify-center text-(--wall-card-ink)"
                            role="img"
                            aria-label="STUDIO SHALOM"
                          >
                            <span
                              className="wall-logo-mark"
                              style={{ width: 102 * cardScale, height: 24 * cardScale }}
                            />
                          </p>
                        </div>
                      </div>
                    </figure>
                  );
                }
                // A phone photo put in a booth frame (D93) hangs exactly like that booth frame.
                const hung = (id: string, box: Rect, originX: number, src: string) => {
                  const frame = framedPhotoFrame(photoFrames.get(id) ?? "");
                  // 「등장 효과」 (D133): one photo arriving alone, until it starts to leave.
                  const fx =
                    slot.fx && !slot.partner && slot.phase !== "EXIT"
                      ? playableEffect(slot.fx, frame)
                      : null;
                  const padTop = box.y - place.y;
                  return (
                    <figure
                      key={`${i}-${id}`}
                      data-testid="wall-photo"
                      data-photo-id={id}
                      data-phase={slot.phase}
                      data-frame-id={frame.id}
                      data-pair={slot.partner ? "" : undefined}
                      data-entrance={fx?.effect}
                      className="absolute"
                      style={{
                        // The light crosses the photos already hanging.
                        zIndex: fx ? 3 : undefined,
                        left: box.x,
                        top: place.y,
                        width: box.width,
                        height: box.height + (box.y - place.y),
                        transform: `rotate(${place.tilt}deg)`,
                        // A pair turns as one, about the slot's clip.
                        transformOrigin: `${originX - box.x}px 0`,
                      }}
                    >
                      <div
                        className={`relative h-full w-full ${slot.phase === "EXIT" ? "wall-photo-exit" : fx ? `wall-photo-fx wall-photo-fx-${fx.effect}` : "wall-photo-enter"}`}
                        style={
                          {
                            transformOrigin: `${originX - box.x}px 0`,
                            ...(fx && {
                              "--fx-fly": `${ENTRANCE_TIMING.flyMs}ms`,
                              "--fx-done": `${entranceDoneMs(fx.effect, fx.bands?.length)}ms`,
                            }),
                          } as React.CSSProperties
                        }
                      >
                        <Clip theme={theme} slot={i} />
                        {/* Object URL of bytes from our own server; next/image cannot optimise blob: URLs. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={src}
                          alt=""
                          data-testid="wall-photo-image"
                          className="wall-fx-photo h-full w-full object-contain object-top"
                          style={{
                            paddingTop: padTop,
                            filter: wallPhotoShadow("filter"),
                          }}
                        />
                      </div>
                      {fx && (
                        <WallEntrance
                          effect={fx.effect}
                          bands={fx.bands}
                          src={src}
                          padTop={padTop}
                          originX={originX - box.x}
                          unit={theme.scene.strip.width}
                        />
                      )}
                    </figure>
                  );
                };
                const partnerUrl =
                  slot.partner && allowed.has(slot.partner) ? images.get(slot.partner) : null;
                if (slot.partner && partnerUrl) {
                  const [a, b] = stripPairBoxes(place, theme.scene.strip, theme.wideMax);
                  return [
                    hung(slot.photoId, a, place.x, url),
                    hung(slot.partner, b, place.x, partnerUrl),
                  ];
                }
                const frame = framedPhotoFrame(photoFrames.get(slot.photoId) ?? "");
                const box =
                  framedPhotoBox(
                    place,
                    { width: frame.outputWidth, height: frame.outputHeight },
                    theme.wideMax,
                  ) ?? place.box;
                return hung(slot.photoId, box, place.x, url);
              })}
            </WallScene>
          </div>
          {feed?.mode === "holding" ? (
            <div
              data-testid="wall-holding"
              className="absolute inset-0 flex flex-col items-center justify-center bg-(--wall-night)/85 text-center"
              style={{ gap: unit * 30 }}
            >
              <p
                className="text-(--wall-amber)"
                role="img"
                aria-label="STUDIO SHALOM"
                style={{ width: unit * 340, height: unit * 80 }}
              >
                <span className="wall-logo-mark" />
              </p>
              <p className="font-bold text-(--wall-cream)" style={{ fontSize: unit * 64 }}>
                키오스크 점검중입니다.
                <br />
                잠시만 기다려주세요!
              </p>
            </div>
          ) : feed?.mode === "closed" ? (
            <div
              data-testid="wall-closed"
              className="absolute inset-0 flex flex-col items-center justify-center bg-(--wall-night)/70 text-center"
              style={{ gap: unit * 30 }}
            >
              <p className="font-bold text-(--wall-cream)" style={{ fontSize: unit * 60 }}>
                오늘의 미디어월은 여기까지예요
              </p>
              {feed.opensAt && (
                <p className="text-(--wall-amber)" style={{ fontSize: unit * 40 }}>
                  {feed.opensAt}에 다시 불을 밝힐게요
                </p>
              )}
            </div>
          ) : screen === "EMPTY" ? (
            <p
              data-testid="wall-empty"
              className="wall-note absolute"
              style={{ top: emptyTop, fontSize: unit * 40 }}
            >
              사진을 찍고 미디어월에 함께해 주세요
            </p>
          ) : null}
        </div>
      )}

      {!online && (
        <p
          data-testid="wall-offline"
          className="absolute top-[3vh] right-[3vw] text-[1vw] text-(--wall-mist)"
        >
          STAFF · 연결 확인 중
        </p>
      )}
      {showFullscreenButton && <WallFullscreenButton />}
      {check && viewport && (
        <WallCheck
          viewport={viewport}
          canvas={canvas}
          embed={embed}
          fit={plan?.key ?? null}
          places={slotCount}
          minPhotos={minPhotos}
          audience={feed?.audience ?? null}
          mode={feed?.mode ?? null}
          online={online}
          answeredSecondsAgo={
            lastOkAt === null ? null : Math.max(0, Math.round((now - lastOkAt) / 1000))
          }
          eligible={eligible.length}
          loaded={images.size}
          hanging={photosOnWall(schedule).length}
          now={now}
        />
      )}
    </main>
  );
}
