"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CapturedFrame } from "@/lib/camera/types";
import { compositeBackdrop, type PersonMask, type SizedSource } from "@/lib/backdrop/composite";
import { BACKDROP_CONFIG, BACKDROPS, getBackdrop } from "@/lib/backdrop/config";
import type { BackdropError, PersonFinder } from "@/lib/backdrop/segmenter";
import { boothPerf } from "@/lib/kiosk/perf";

class BackdropPictureError extends Error {
  constructor(readonly id: string) {
    super(`backdrop picture ${id}`);
  }
}

/** "none": the photo has no person to trust; it stays as taken under every backdrop. */
type MaskResult = PersonMask | "none";

/** How a load or a photo went, for the speed log (codes and milliseconds only). */
export type BackdropRecord = (
  code:
    | "backdrop_load"
    | "backdrop_mask"
    | "backdrop_fail_init"
    | "backdrop_fail_timeout"
    | "backdrop_fail_picture",
  ms: number,
) => void;

const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

/** One turn of the event loop: the screen keeps answering between two photos. */
const yieldToScreen = () => new Promise((r) => setTimeout(r, 0));

/**
 * The page's side of 「배경 설정」 (lib/backdrop), for the booth and for the phone page
 * (「내 사진으로 참여하기」). With the staff switch off (`active` false, the default) nothing is
 * loaded: no model, no picture. With it on, the person finder and the pictures are fetched from
 * this server, and `ready` says whether the choice row may be offered. All or nothing: a row
 * with a picture missing would offer a choice the page cannot keep.
 *
 * A photo is known by its picture (`source`, a canvas that never changes). Its person mask is
 * found once and kept (so the choice screen and the print use the very same mask), and so are
 * the last composites (`keptPerPhoto`), so going back to the backdrop just seen costs nothing. `prepare` finds the
 * masks ahead, one photo per turn of the event loop, while the guest is still looking: the
 * first backdrop they touch then only has to be drawn.
 */
export function useBackdrop(
  active: boolean,
  retryKey: string | null = null,
  record: BackdropRecord = (code, ms) => boothPerf().record(code, ms),
) {
  const finderRef = useRef<Promise<PersonFinder> | null>(null);
  const picturesRef = useRef(new Map<string, HTMLImageElement>());
  const masksRef = useRef(new WeakMap<object, Promise<MaskResult>>());
  const composedRef = useRef(new WeakMap<object, Map<string, HTMLCanvasElement | null>>());
  const recordRef = useRef(record);
  useEffect(() => {
    recordRef.current = record;
  }, [record]);
  const [ready, setReady] = useState(false);
  /** Where loading stands; read in effects without re-running them. */
  const loadRef = useRef<"idle" | "loading" | "ready">("idle");
  /** Bumped when the switch goes off: an answer from before is not this page's any more. */
  const generationRef = useRef(0);

  // Off (or the page going away): the finder is let go, and a later "on" loads it again.
  useEffect(() => {
    if (!active) return;
    return () => {
      generationRef.current += 1;
      loadRef.current = "idle";
      const held = finderRef.current;
      finderRef.current = null;
      masksRef.current = new WeakMap();
      void held?.then((f) => f.dispose()).catch(() => undefined);
    };
  }, [active]);

  // Load while the booth waits for a guest. A failure is never final (a network moment, a
  // device under memory pressure): it is tried again when the next guest starts (`retryKey`),
  // and the row turns up as soon as a try succeeds. Each try is in the speed log: how long a
  // load took, or which way it failed (lib/kiosk/perf.ts, codes and milliseconds only).
  useEffect(() => {
    // Off: `ready` below is false whatever was heard before (it is gated on `active`).
    if (!active || loadRef.current !== "idle") return;
    loadRef.current = "loading";
    const generation = generationRef.current;
    const started = performance.now();
    const finder = (finderRef.current ??= import("@/lib/backdrop/segmenter").then((m) =>
      m.createPersonFinder(),
    ));
    const pictures = Promise.all(
      BACKDROPS.map(
        (b) =>
          new Promise<void>((resolve, reject) => {
            if (picturesRef.current.has(b.id)) return resolve();
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
              picturesRef.current.set(b.id, img);
              resolve();
            };
            img.onerror = () => reject(new BackdropPictureError(b.id));
            img.src = b.url;
          }),
      ),
    );
    void Promise.all([finder, pictures]).then(
      () => {
        if (generation !== generationRef.current) return;
        loadRef.current = "ready";
        recordRef.current("backdrop_load", performance.now() - started);
        setReady(true);
      },
      (error: unknown) => {
        if (generation !== generationRef.current) return;
        // Never silently: the row is not offered, the console says why, the speed log counts it.
        const code =
          error instanceof BackdropPictureError
            ? "picture"
            : ((error as BackdropError)?.code ?? "init-failed");
        console.error("[backdrop] not available", code, error);
        recordRef.current(
          code === "picture"
            ? "backdrop_fail_picture"
            : code === "init-timeout"
              ? "backdrop_fail_timeout"
              : "backdrop_fail_init",
          performance.now() - started,
        );
        // The next try loads the finder again (the pictures that came are kept).
        if (finderRef.current === finder) finderRef.current = null;
        void finder.then((f) => f.dispose()).catch(() => undefined);
        loadRef.current = "idle";
        setReady(false);
      },
    );
  }, [active, retryKey]);

  /** The mask of one photo: found once, the same promise for everyone who asks. */
  const maskOf = useCallback((photo: SizedSource): Promise<MaskResult> => {
    const key = photo.source as object;
    const known = masksRef.current.get(key);
    if (known) return known;
    const load = finderRef.current;
    if (!load) return Promise.reject(new Error("backdrop not ready"));
    const found = load.then(async (finder) => {
      const started = performance.now();
      try {
        const mask = await finder.find(photo);
        recordRef.current("backdrop_mask", performance.now() - started);
        return mask;
      } catch (error) {
        if ((error as BackdropError)?.code === "no-person") return "none" as const;
        throw error;
      }
    });
    masksRef.current.set(key, found);
    // A failure is not kept: the next ask tries again.
    found.catch(() => {
      if (masksRef.current.get(key) === found) masksRef.current.delete(key);
    });
    return found;
  }, []);

  /**
   * Find the masks of these photos ahead, one per turn of the event loop. Returns a function that
   * stops it (a photo already being looked at finishes; its mask is kept).
   */
  const prepare = useCallback(
    (photos: readonly SizedSource[]): (() => void) => {
      let stopped = false;
      void (async () => {
        for (const photo of photos) {
          await yieldToScreen();
          if (stopped || !finderRef.current) return;
          try {
            await maskOf(photo);
          } catch {
            return; // `apply` says why, if the guest asks for a backdrop.
          }
        }
      })();
      return () => {
        stopped = true;
      };
    },
    [maskOf],
  );

  /**
   * Each photo with one backdrop behind its people, in order: a new canvas, or null where the
   * photo has no person (it stays as taken). Rejects when the backdrop cannot be put in.
   */
  const composite = useCallback(
    async (
      photos: readonly SizedSource[],
      backdropId: string,
    ): Promise<(HTMLCanvasElement | null)[]> => {
      const backdrop = getBackdrop(backdropId);
      const picture = backdrop ? picturesRef.current.get(backdrop.id) : undefined;
      if (!backdrop || !picture || !finderRef.current) throw new Error("backdrop not ready");
      const out: (HTMLCanvasElement | null)[] = [];
      for (const photo of photos) {
        const key = photo.source as object;
        let kept = composedRef.current.get(key);
        if (!kept) composedRef.current.set(key, (kept = new Map()));
        const done = kept.get(backdrop.id);
        if (done !== undefined) {
          // The most recently used goes last (the one kept longest).
          kept.delete(backdrop.id);
          kept.set(backdrop.id, done);
          out.push(done);
          continue;
        }
        const mask = await maskOf(photo);
        if (mask === "none") {
          kept.set(backdrop.id, null);
          out.push(null);
          continue;
        }
        await yieldToScreen();
        const canvas = compositeBackdrop(
          photo,
          mask,
          { source: picture, width: picture.naturalWidth, height: picture.naturalHeight },
          canvasOf,
        );
        kept.set(backdrop.id, canvas);
        // Only the last few backdrops of each photo are kept: a guest leafing through all of
        // them would otherwise hold every composite (4 shots × 15 on a 2 GB tablet). The mask,
        // the costly part, is always kept; a composite is redrawn from it in a moment.
        while (kept.size > BACKDROP_CONFIG.keptPerPhoto) kept.delete(kept.keys().next().value!);
        out.push(canvas);
      }
      return out;
    },
    [maskOf],
  );

  /** The same composite is always the same shot object (the screen's caches key on it). */
  const framesRef = useRef(new WeakMap<HTMLCanvasElement, CapturedFrame>());

  /** The booth's shots with one backdrop: a shot with no person is handed back as it was. */
  const apply = useCallback(
    async (frames: readonly CapturedFrame[], backdropId: string): Promise<CapturedFrame[]> => {
      const canvases = await composite(frames.map(frameSource), backdropId);
      return frames.map((frame, i) => {
        const canvas = canvases[i];
        if (!canvas) return frame;
        let made = framesRef.current.get(canvas);
        if (!made) {
          made = {
            canvas: canvas as unknown as CapturedFrame["canvas"],
            width: frame.width,
            height: frame.height,
            mirrored: frame.mirrored,
            capturedAt: frame.capturedAt,
          };
          framesRef.current.set(canvas, made);
        }
        return made;
      });
    },
    [composite],
  );
  const prepareFrames = useCallback(
    (frames: readonly CapturedFrame[]) => prepare(frames.map(frameSource)),
    [prepare],
  );

  const shown = active && ready;
  return useMemo(
    () => ({ ready: shown, apply, composite, prepare, prepareFrames }),
    [shown, apply, composite, prepare, prepareFrames],
  );
}

/** A booth shot as the finder reads it: its canvas is the photo's identity. */
function frameSource(frame: CapturedFrame): SizedSource {
  return {
    source: frame.canvas as unknown as CanvasImageSource,
    width: frame.width,
    height: frame.height,
  };
}
