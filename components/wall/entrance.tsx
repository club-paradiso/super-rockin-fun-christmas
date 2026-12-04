"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ENTRANCE_ASSETS, ENTRANCE_TIMING, type EntranceEffect } from "@/config/wall-entrance";
import { entranceDoneMs, type CutBand } from "@/lib/wall/entrance";

/**
 * 「등장 효과」 (D133): a light crosses the wall from its lower right corner and the photo comes
 * out of it. This layer sits inside the photo's own figure and draws a copy of the photo for as
 * long as the effect runs; the real photo underneath is held back by CSS (`.wall-photo-fx-*` in
 * app/globals.css) and takes over when the copy is finished, so a script that fails or a browser
 * without Web Animations still ends with the photo on the wall.
 *
 * Transform and opacity only. Nothing here decides which photo is shown.
 */

type Played = Exclude<EntranceEffect, "hang">;

interface Props {
  effect: Played;
  /** 네 컷: the bands to reveal, top to bottom. */
  bands: CutBand[] | null;
  src: string;
  /** The photo's top edge below the figure's (the clip sits on the figure's top edge). */
  padTop: number;
  /** The clip's x inside the figure. */
  originX: number;
  /** One strip width of this scene: the light is sized from it. */
  unit: number;
}

interface Point {
  x: number;
  y: number;
}

/** cubic-bezier(x1, y1, x2, y2) as a function of time, so a path can be sampled by hand. */
function bezierEase(x1: number, y1: number, x2: number, y2: number) {
  const f = (a: number, b: number, t: number) =>
    3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  return (x: number) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const m = (lo + hi) / 2;
      if (f(x1, x2, m) < x) lo = m;
      else hi = m;
    }
    return f(y1, y2, (lo + hi) / 2);
  };
}

const quad = (o: Point, c: Point, t: Point, u: number): Point => ({
  x: (1 - u) * (1 - u) * o.x + 2 * (1 - u) * u * c.x + u * u * t.x,
  y: (1 - u) * (1 - u) * o.y + 2 * (1 - u) * u * c.y + u * u * t.y,
});

const STEPS = 48;
const OPEN_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export function WallEntrance({ effect, bands, src, padTop, originX, unit }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  const count = bands?.length ?? 0;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof el.animate !== "function") return;
    const stage = el.closest<HTMLElement>('[data-testid="wall-stage-box"]');
    const q = (name: string) => el.querySelector<HTMLElement>(`[data-fx="${name}"]`);
    const all = (name: string) => [...el.querySelectorAll<HTMLElement>(`[data-fx="${name}"]`)];
    const running: Animation[] = [];
    const play = (
      target: Element | null,
      frames: Keyframe[],
      duration: number,
      opts: { delay?: number; easing?: string; fill?: FillMode } = {},
    ) => {
      if (!target) return null;
      const a = target.animate(frames, {
        duration,
        delay: opts.delay ?? 0,
        easing: opts.easing ?? "linear",
        fill: opts.fill ?? "both",
      });
      running.push(a);
      return a;
    };

    const T = ENTRANCE_TIMING;
    const FLY = T.flyMs;
    // Where the light comes from: just off the stage's lower right corner, in this figure's own
    // units (the scene is scaled to the screen, so screen pixels are converted back).
    const here = el.getBoundingClientRect();
    const there = (stage ?? el).getBoundingClientRect();
    const k = el.offsetWidth > 0 && here.width > 0 ? here.width / el.offsetWidth : 1;
    const at: Point = { x: originX, y: 0 };
    const from: Point = {
      x: (there.right - here.left) / k + unit * 0.3,
      y: (there.bottom - here.top) / k + unit * 0.25,
    };
    const via: Point = {
      x: at.x + (from.x - at.x) * 0.42,
      y: at.y - Math.max(unit * 1.9, (from.y - at.y) * 0.4),
    };
    const ease = bezierEase(0.35, 0, 0.2, 1);
    const pts: Point[] = [];
    for (let i = 0; i <= STEPS; i++) pts.push(quad(from, via, at, ease(i / STEPS)));
    const speeds = pts.map((_, i) => {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(STEPS, i + 1)]!;
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    const top = Math.max(...speeds, 1e-6);

    // The light: a still glint and a streak that points back along the path and shortens as the
    // light slows, the way a long exposure would.
    play(
      q("head"),
      pts.map((p, i) => {
        const t = i / STEPS;
        return {
          offset: t,
          transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) scale(${(0.55 + 0.45 * Math.min(1, t * 2.2)).toFixed(3)})`,
          opacity: Math.min(1, t * 6),
        };
      }),
      FLY,
    );
    play(q("head"), [{ opacity: 1 }, { opacity: 0 }], 60, { delay: FLY - 30, fill: "forwards" });
    play(
      q("tail"),
      pts.map((p, i) => {
        const a = pts[Math.max(0, i - 1)]!;
        const b = pts[Math.min(STEPS, i + 1)]!;
        const len = Math.max(0.02, speeds[i]! / top);
        return {
          offset: i / STEPS,
          transform: `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) rotate(${Math.atan2(b.y - a.y, b.x - a.x).toFixed(4)}rad) scaleX(${len.toFixed(3)})`,
          opacity: i === STEPS ? 0 : Math.min(1, len * 1.6) * Math.min(1, (i / STEPS) * 10),
        };
      }),
      FLY,
    );
    // Landing: the light sinks into the clip. No flash.
    const land = `translate(${at.x}px, ${at.y}px)`;
    play(
      q("ember"),
      [
        { transform: `${land} scale(1)`, opacity: 1 },
        { transform: `${land} scale(0.62)`, opacity: 0.55, offset: 0.3 },
        { transform: `${land} scale(0.3)`, opacity: 0 },
      ],
      900,
      { delay: FLY - 30, easing: "cubic-bezier(0.2, 0.6, 0.3, 1)", fill: "forwards" },
    );

    if (effect === "carry") {
      // 실려 옴: the photo rides in under the light, small for most of the way, opening up over
      // the last stretch and trailing a little, and the wash clears as it arrives. The real
      // photo takes over on the line and does the swinging (`wall-fx-land`).
      const smooth = (x: number) => x * x * (3 - 2 * x);
      play(
        q("carry"),
        pts.map((p, i) => {
          const t = i / STEPS;
          const lag = Math.min(1, speeds[i]! / top);
          const grow = smooth(Math.max(0, (t - 0.25) / 0.75));
          return {
            offset: t,
            opacity: Math.min(1, t * 6),
            transform: `translate(${(p.x - at.x).toFixed(1)}px, ${(p.y - at.y).toFixed(1)}px) rotate(${(-13 * lag * Math.min(1, t * 4)).toFixed(2)}deg) scale(${(0.09 + 0.91 * grow).toFixed(3)})`,
          };
        }),
        FLY,
      );
      play(
        q("wash"),
        [
          { opacity: 0.95 },
          { opacity: 0.9, offset: 0.5 },
          { opacity: 0.38, offset: 0.8 },
          { opacity: 0 },
        ],
        FLY + 420,
      );
    } else if (effect === "wipe") {
      // 막 열림: the print is uncovered from the clip down, fast off the mark with a long soft
      // arrival. The picture inside trails the opening edge and eases back from enlarged; a
      // hairline of light rides that edge.
      const open = { delay: FLY + T.wipe.delayMs, easing: OPEN_EASE };
      const body = q("body");
      const h = body?.offsetHeight ?? 0;
      // Hidden until it opens: the enlarged picture inside reaches a little past the mask.
      play(q("mask"), [{ opacity: 0 }, { opacity: 1 }], 1, { delay: open.delay });
      play(
        q("mask"),
        [{ transform: "translateY(-101%)" }, { transform: "translateY(0)" }],
        T.wipe.openMs,
        open,
      );
      play(
        q("maskin"),
        [{ transform: "translateY(101%)" }, { transform: "translateY(0)" }],
        T.wipe.openMs,
        open,
      );
      play(
        q("copy"),
        [{ transform: "translateY(-7%) scale(1.16)" }, { transform: "translateY(0) scale(1)" }],
        T.wipe.openMs + T.wipe.settleMs,
        open,
      );
      play(
        q("edge"),
        [{ transform: "translateY(0)" }, { transform: `translateY(${h}px)` }],
        T.wipe.openMs,
        open,
      );
      play(
        q("edge"),
        [
          { opacity: 0 },
          { opacity: 0.85, offset: 0.04 },
          { opacity: 0.4, offset: 0.4 },
          { opacity: 0 },
        ],
        T.wipe.openMs * 0.75,
        { delay: open.delay },
      );
      play(q("leak"), [{ opacity: 0.9 }, { opacity: 0.45, offset: 0.4 }, { opacity: 0 }], 1200, {
        delay: open.delay,
        easing: "ease-out",
      });
    } else {
      // 네 컷: the strip arrives the way it was made, one cut at a time, each with its own small
      // flash, like the booth's shots.
      all("band").forEach((band, i) => {
        const start = FLY + T.cuts.delayMs + i * T.cuts.gapMs;
        play(band, [{ opacity: 0 }, { opacity: 1 }], 70, { delay: start });
        play(
          band.querySelector('[data-fx="flash"]'),
          [{ opacity: 1 }, { opacity: 0.5, offset: 0.25 }, { opacity: 0 }],
          T.cuts.flashMs,
          { delay: start, easing: "ease-out" },
        );
        play(
          band.querySelector("img"),
          [{ transform: "scale(1.09)" }, { transform: "scale(1)" }],
          T.cuts.settleMs,
          { delay: start, easing: OPEN_EASE },
        );
      });
    }

    // The real photo fades in underneath (CSS), then the copy lets go.
    const done = entranceDoneMs(effect, count || undefined);
    play(q("body"), [{ opacity: 1 }, { opacity: 0 }], effect === "carry" ? T.crossMs : 200, {
      delay: effect === "carry" ? done : done + T.crossMs,
      fill: "forwards",
    });
    const finish = window.setTimeout(
      () => setGone(true),
      Math.max(done + T.crossMs + 260, FLY + 900),
    );
    return () => {
      window.clearTimeout(finish);
      for (const a of running) a.cancel();
    };
  }, [effect, count, originX, unit]);

  if (gone) return null;
  const glint = unit * 2.47;
  const streak = { width: unit * 4.47, height: unit * 0.576 };
  return (
    <div
      ref={root}
      aria-hidden
      data-testid="wall-entrance"
      data-effect={effect}
      className="wall-entrance pointer-events-none absolute inset-0"
    >
      <div
        data-fx="body"
        // 막 열림 is cut to the print's own box: the enlarged picture never shows above its top.
        className={`absolute inset-x-0 bottom-0 ${effect === "wipe" ? "overflow-hidden" : ""}`}
        style={{ top: padTop, zIndex: 1 }}
      >
        {effect === "carry" && (
          <div
            data-fx="carry"
            className="absolute inset-0 opacity-0"
            style={{ transformOrigin: `${originX}px ${-padTop}px` }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- the wall's own blob: URL */}
            <img src={src} alt="" className="h-full w-full object-contain object-top" />
            <div data-fx="wash" className="wall-entrance-wash absolute inset-0" />
          </div>
        )}
        {effect === "wipe" && (
          <>
            <div
              data-fx="mask"
              className="absolute inset-0 overflow-hidden opacity-0"
              style={{ transform: "translateY(-101%)" }}
            >
              <div
                data-fx="maskin"
                className="absolute inset-0"
                style={{ transform: "translateY(101%)" }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- the wall's own blob: URL */}
                <img
                  data-fx="copy"
                  src={src}
                  alt=""
                  className="h-full w-full object-contain object-top"
                  style={{ transformOrigin: "50% 0" }}
                />
                <div
                  data-fx="leak"
                  className="wall-entrance-leak absolute inset-x-0 top-0 opacity-0"
                />
              </div>
            </div>
            <div data-fx="edge" className="wall-entrance-edge absolute opacity-0" />
          </>
        )}
        {effect === "cuts" &&
          bands?.map((b, i) => {
            const share = b.to - b.from;
            return (
              <div
                key={i}
                data-fx="band"
                className="absolute inset-x-0 overflow-hidden opacity-0"
                style={{ top: `${b.from * 100}%`, height: `${share * 100 + 0.2}%` }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- the wall's own blob: URL */}
                <img
                  src={src}
                  alt=""
                  className="absolute left-0 w-full max-w-none"
                  style={{
                    top: `${(-b.from / share) * 100}%`,
                    height: `${100 / share}%`,
                    transformOrigin: `50% ${((b.from + b.to) / 2) * 100}%`,
                  }}
                />
                <div data-fx="flash" className="wall-entrance-flash absolute inset-0" />
              </div>
            );
          })}
      </div>
      <div className="absolute top-0 left-0" style={{ zIndex: 4 }}>
        {(["tail", "head", "ember"] as const).map((part) => (
          <div key={part} data-fx={part} className="absolute top-0 left-0 h-0 w-0 opacity-0">
            {part === "tail" ? (
              [1, 0.6].map((o) => (
                // eslint-disable-next-line @next/next/no-img-element -- static, same-origin
                <img
                  key={o}
                  src={ENTRANCE_ASSETS.streak}
                  alt=""
                  className="absolute max-w-none"
                  style={{
                    width: streak.width,
                    height: streak.height,
                    left: -streak.width * (731 / 760),
                    top: -streak.height / 2,
                    opacity: o,
                  }}
                />
              ))
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- static, same-origin
              <img
                src={ENTRANCE_ASSETS.glint}
                alt=""
                className="absolute max-w-none"
                style={{ width: glint, height: glint, left: -glint / 2, top: -glint / 2 }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
