import type { CanvasLike } from "@/lib/canvas";
import { afterEach, expect, it, vi } from "vitest";
import type { CapturedFrame } from "@/lib/camera/types";
import { PreviewSources } from "@/lib/looks/preview";

afterEach(() => vi.restoreAllMocks());

it("resamples once per shot and size, keeps the ungraded input and releases only its copies", () => {
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  const output = document.createElement("canvas");
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return this === output ? "graded" : "plain";
  });
  const frame: CapturedFrame = {
    canvas: document.createElement("canvas"),
    width: 1600,
    height: 1200,
    mirrored: false,
    capturedAt: 0,
  };
  const sources = new PreviewSources();
  const grade = vi.fn((input: CanvasLike) => (input === output ? null : output));
  expect(sources.url(frame, undefined, 0, 280)).toBe("plain");
  expect(sources.url(frame, grade, 0, 280)).toBe("graded");
  expect(sources.url(frame, grade, 0, 480)).toBe("graded");
  expect(sources.url(frame, () => null, 0, 480)).toBeNull();
  expect(sources.url(frame, grade, 0, 480)).toBe("graded");
  expect(sources.url({ ...frame }, grade, 1, 480)).toBe("graded");
  expect(drawImage).toHaveBeenCalledTimes(3);
  const copies = grade.mock.calls.map(([input]) => input);
  expect(copies.map((c) => [c.width, c.height])).toEqual([
    [280, 210],
    [480, 360],
    [480, 360],
    [480, 360],
  ]);
  expect(copies[1]).toBe(copies[2]);
  expect(copies[1]).not.toBe(copies[3]);
  sources.clear();
  expect(copies.every((c) => !c.width && !c.height)).toBe(true);
  expect(frame.canvas.width).toBeGreaterThan(0);
  expect(output.width).toBeGreaterThan(0);
});
