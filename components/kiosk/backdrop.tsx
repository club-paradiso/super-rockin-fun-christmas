"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CapturedFrame } from "@/lib/camera/types";
import { compositeBackdrop, type PersonMask } from "@/lib/backdrop/composite";
import { BACKDROPS, getBackdrop } from "@/lib/backdrop/config";
import type { BackdropError, PersonFinder } from "@/lib/backdrop/segmenter";
import { boothPerf } from "@/lib/kiosk/perf";

class BackdropPictureError extends Error {
  constructor(readonly id: string) {
    super(`backdrop picture ${id}`);
  }
}

/** "none": the photo has no person to trust; it stays as taken under every backdrop. */
type MaskResult = PersonMask | "none";

/**
 * The booth's side of 「배경 설정」 (lib/backdrop). With the staff switch off for this session
 * (`active` false, the default) nothing is loaded: no model, no picture, no WebGL. With it on,
 * the person finder and the eight pictures are fetched from this server while the booth waits
 * for a guest, and `ready` says whether the choice row may be offered. All or nothing: a row
 * with a picture missing would offer a choice the booth cannot keep.
 *
 * `apply` puts one backdrop behind the people of every shot: the mask of each shot is found
 * once and kept with the shot (so the choice screen and the print use the very same mask), and
 * each composite is kept too, so going back to a backdrop already seen costs nothing.
 */
export function useBackdrop(active: boolean, retryKey: string | null = null) {
  const finderRef = useRef<Promise<PersonFinder> | null>(null);
  const picturesRef = useRef(new Map<string, HTMLImageElement>());
  const masksRef = useRef(new WeakMap<CapturedFrame, MaskResult>());
  const composedRef = useRef(new WeakMap<CapturedFrame, Map<string, CapturedFrame>>());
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
        boothPerf().record("backdrop_load", performance.now() - started);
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
        boothPerf().record(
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

  const apply = useCallback(
    async (frames: readonly CapturedFrame[], backdropId: string): Promise<CapturedFrame[]> => {
      const backdrop = getBackdrop(backdropId);
      const picture = backdrop ? picturesRef.current.get(backdrop.id) : undefined;
      const load = finderRef.current;
      if (!backdrop || !picture || !load) throw new Error("backdrop not ready");
      const finder = await load;
      const out: CapturedFrame[] = [];
      for (const frame of frames) {
        let kept = composedRef.current.get(frame);
        if (!kept) composedRef.current.set(frame, (kept = new Map()));
        const done = kept.get(backdrop.id);
        if (done) {
          out.push(done);
          continue;
        }
        const source = frame.canvas as unknown as CanvasImageSource;
        let mask = masksRef.current.get(frame);
        if (!mask) {
          try {
            mask = finder.find({ source, width: frame.width, height: frame.height });
          } catch (error) {
            if ((error as BackdropError)?.code !== "no-person") throw error;
            mask = "none";
          }
          masksRef.current.set(frame, mask);
        }
        if (mask === "none") {
          out.push(frame);
          continue;
        }
        // Each shot gets its own turn of the event loop: the screen keeps answering.
        await new Promise((r) => setTimeout(r, 0));
        const canvas = compositeBackdrop(
          { source, width: frame.width, height: frame.height },
          mask,
          { source: picture, width: picture.naturalWidth, height: picture.naturalHeight },
          (w, h) => {
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            return c;
          },
        );
        const composed: CapturedFrame = {
          canvas: canvas as unknown as CapturedFrame["canvas"],
          width: frame.width,
          height: frame.height,
          mirrored: frame.mirrored,
          capturedAt: frame.capturedAt,
        };
        kept.set(backdrop.id, composed);
        out.push(composed);
      }
      return out;
    },
    [],
  );

  const shown = active && ready;
  return useMemo(() => ({ ready: shown, apply }), [shown, apply]);
}
