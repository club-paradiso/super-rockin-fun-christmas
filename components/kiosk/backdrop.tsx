"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CapturedFrame } from "@/lib/camera/types";
import { compositeBackdrop, type PersonMask } from "@/lib/backdrop/composite";
import { BACKDROPS, getBackdrop } from "@/lib/backdrop/config";
import type { BackdropError, PersonFinder } from "@/lib/backdrop/segmenter";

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
export function useBackdrop(active: boolean) {
  const finderRef = useRef<Promise<PersonFinder> | null>(null);
  const picturesRef = useRef(new Map<string, HTMLImageElement>());
  const masksRef = useRef(new WeakMap<CapturedFrame, MaskResult>());
  const composedRef = useRef(new WeakMap<CapturedFrame, Map<string, CapturedFrame>>());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Off: `ready` below is false whatever was heard before (it is gated on `active`).
    if (!active) return;
    let live = true;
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
            img.onerror = () => reject(new Error(`backdrop picture ${b.id}`));
            img.src = b.url;
          }),
      ),
    );
    void Promise.all([finder, pictures]).then(
      () => live && setReady(true),
      (error: unknown) => {
        // Never silently: the row is not offered, and the console says why.
        console.error("[backdrop] not available", (error as BackdropError)?.code ?? error);
        if (live) setReady(false);
      },
    );
    return () => {
      live = false;
      const held = finderRef.current;
      finderRef.current = null;
      void held?.then((f) => f.dispose()).catch(() => undefined);
    };
  }, [active]);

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
