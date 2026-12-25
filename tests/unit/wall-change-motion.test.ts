import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WALL_FIT } from "@/lib/wall/fit";
import { WALL_CONFIG } from "@/config/wall";

/**
 * D151: on 2026-12-20 the ordinary entrance and exit were flattened until a change of photos on
 * the wall could not be seen. These read the stylesheet, so it cannot happen quietly again.
 */
const css = readFileSync("app/globals.css", "utf8");

/** The keyframes of an animation: position (0–100) → its declarations. */
function keyframes(name: string) {
  const body = css.match(new RegExp(`@keyframes ${name} \\{\\n([\\s\\S]*?)\\n\\}`))?.[1];
  if (!body) throw new Error(`no @keyframes ${name}`);
  return [...body.matchAll(/^ {2}(from|to|[\d.]+%) \{([^}]*)\}/gm)].map(([, at, text]) => ({
    at: at === "from" ? 0 : at === "to" ? 100 : parseFloat(at!),
    opacity: Number(text!.match(/opacity: ([\d.]+)/)?.[1] ?? NaN),
    y: Number(text!.match(/translateY\((-?[\d.]+)%\)/)?.[1] ?? 0),
    deg: Number(text!.match(/rotate\((-?[\d.]+)deg\)/)?.[1] ?? 0),
  }));
}

/** The animation shorthand of a rule (the first one with this exact selector). */
function animation(selector: string) {
  const at = css.indexOf(`\n${selector} {`);
  const rule = css.slice(at, css.indexOf("}", at));
  const [, name, seconds] = rule.match(/animation: ([\w-]+) ([\d.]+)s/)!;
  return { name, ms: Number(seconds) * 1000 };
}

describe("a change of photos is seen (D151, D152)", () => {
  it("the new photo falls in from well above, from nothing, and ends at rest", () => {
    expect(animation(".wall-photo-enter").name).toBe("wall-hang");
    const frames = keyframes("wall-hang");
    expect(frames[0]).toMatchObject({ at: 0, opacity: 0 });
    expect(frames[0]!.y).toBeLessThanOrEqual(-25);
    expect(frames.at(-1)).toMatchObject({ at: 100, opacity: 1, y: 0, deg: 0 });
  });

  it("the old photo is gone before its place is given away", () => {
    const exit = animation(".wall-photo-exit");
    expect(exit.name).toBe("wall-unclip");
    expect(exit.ms).toBeLessThanOrEqual(WALL_CONFIG.exitMs);
    expect(keyframes("wall-unclip").at(-1)!.opacity).toBe(0);
    const lite = animation(".wall-lite .wall-photo-exit");
    expect(lite.ms).toBeLessThanOrEqual(WALL_CONFIG.exitMs);
    expect(keyframes(lite.name!).at(-1)!.opacity).toBe(0);
  });

  it("is the original swing (D152): 5° at first, dying away, never past the fit envelope", () => {
    expect(animation(".wall-photo-enter").ms).toBe(3200);
    const swings = keyframes("wall-hang")
      .slice(1)
      .map((f) => Math.abs(f.deg));
    expect(swings[0]).toBe(5);
    for (let i = 1; i < swings.length; i++) expect(swings[i]!).toBeLessThan(swings[i - 1]!);
    for (const f of [...keyframes("wall-hang"), ...keyframes("wall-unclip")])
      expect(Math.abs(f.deg)).toBeLessThanOrEqual(WALL_FIT.swingDeg);
  });
});
