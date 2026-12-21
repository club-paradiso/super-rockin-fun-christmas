// @vitest-environment node
import { describe, expect, it } from "vitest";
import { UniqueCounter } from "@/lib/people/unique";
import { createMemoryBackend } from "@/lib/storage/memory-backend";
import type { PhotoRow } from "@/lib/storage/types";

function vector(n: number) {
  const v = new Float32Array(128);
  v[0] = n;
  v[1] = 1;
  return v;
}

describe("on-demand headcount", () => {
  it("deduplicates across cuts and photos, even when membership changes", () => {
    const counter = new UniqueCounter();
    for (let i = 0; i < 12; i++) counter.addShot([vector(i / 100)]);
    expect(counter.count).toBe(1);
    counter.addShot([vector(0), vector(1)]);
    counter.addShot([vector(1), vector(2)]);
    counter.addShot([]);
    expect(counter.count).toBe(3);
    counter.clear();
    expect(counter.count).toBe(0);
  });

  it("never assigns two faces in one shot to the same group", () => {
    const counter = new UniqueCounter();
    const first = vector(0);
    counter.addShot([first]);
    first.fill(0);
    counter.addShot([vector(0.1), vector(0)]);
    counter.addShot([vector(0), vector(0.1)]);
    expect(counter.count).toBe(2);
  });

  it("limits drift even when the current mean would match", () => {
    const counter = new UniqueCounter();
    for (const n of [0, 0.35, 0.44, 0.6]) counter.addShot([vector(n)]);
    expect(counter.count).toBe(2);
  });

  it("rejects invalid shots without retaining a partial match", () => {
    const counter = new UniqueCounter();
    for (const broken of [vector(NaN), new Float32Array(128), new Float32Array(1)]) {
      expect(() => counter.addShot([vector(1), broken])).toThrow();
      expect(counter.count).toBe(0);
    }
  });

  it("keeps attendance independent of other photos with similar faces", () => {
    const counter = new UniqueCounter();
    counter.addShot([vector(0), vector(0.35)]);
    expect(counter.finishPhoto()).toBe(2);
    counter.addShot([vector(0.15)]);
    counter.addShot([vector(0.22)]);
    expect(counter.finishPhoto()).toBe(1);
    expect(counter.attendances).toBe(3);
    expect(counter.count).toBe(2);
  });

  it("does not force a solo portrait onto a weak or ambiguous previous match", () => {
    for (const initial of [[0], [0, 0.6]]) {
      const counter = new UniqueCounter();
      counter.addShot(initial.map(vector));
      counter.finishPhoto();
      counter.addShot([vector(initial.length === 1 ? 0.46 : 0.3)]);
      counter.finishPhoto();
      expect(counter.count).toBe(initial.length + 1);
    }
  });

  it("does not merge a weak match when the other people in the photo repeat", () => {
    for (const reverse of [false, true]) {
      const photos = [
        [0, 1, 2],
        [0.47, 1, 2],
      ];
      const counter = new UniqueCounter();
      for (const photo of reverse ? photos.reverse() : photos) {
        counter.addShot(photo.map(vector));
        expect(counter.finishPhoto()).toBe(3);
      }
      expect(counter.attendances).toBe(6);
      expect(counter.count).toBe(4);
    }
  });

  it("keeps different people who alternate cuts in one strip separate", () => {
    for (const others of [[], [1]]) {
      const counter = new UniqueCounter();
      for (const n of [0, 0.47, 0, 0.47]) counter.addShot([n, ...others].map(vector));
      expect(counter.finishPhoto()).toBe(2 + others.length);
      expect(counter.count).toBe(2 + others.length);
    }
  });

  it("preserves an exact repeat when a different participant changes", () => {
    for (const gap of [0.3, 0.47]) {
      const counter = new UniqueCounter();
      counter.addShot([vector(0), vector(gap)]);
      counter.finishPhoto();
      counter.addShot([vector(gap), vector(gap + 0.47)]);
      counter.finishPhoto();
      expect(counter.count).toBe(3);
      expect(counter.attendances).toBe(4);
    }
  });

  it("does not chain two weak links to replace one strong match", () => {
    const counter = new UniqueCounter();
    counter.addShot([vector(0), vector(0.56)]);
    counter.finishPhoto();
    counter.addShot([vector(0.47), vector(1.03)]);
    counter.finishPhoto();
    expect(counter.count).toBe(3);
  });

  it("is invariant to the order of photos and cuts, including a bridging sample", () => {
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders) {
      for (const separate of [false, true]) {
        for (const step of [0.26, 0.3]) {
          const counter = new UniqueCounter();
          for (const index of order) {
            counter.addShot([vector(index * step)]);
            if (separate) expect(counter.finishPhoto()).toBe(1);
          }
          const expected = step === 0.26 ? 1 : 2;
          expect(counter.count).toBe(expected);
          if (!separate) expect(counter.finishPhoto()).toBe(expected);
          expect(counter.attendances).toBe(separate ? 3 : expected);
          expect(counter.count).toBe(expected);
          counter.clear();
          expect(counter.count).toBe(0);
        }
      }
    }
  });

  it("gives a repeated four-cut pose only one vote across photos", () => {
    for (const copies of [1, 4]) {
      const counter = new UniqueCounter();
      for (let i = 0; i < copies; i++) counter.addShot([vector(0)]);
      counter.finishPhoto();
      counter.addShot([vector(0.27)]);
      counter.finishPhoto();
      counter.addShot([vector(0.54)]);
      counter.finishPhoto();
      expect(counter.count).toBe(1);
      expect(counter.attendances).toBe(3);
    }
  });

  it("paginates every row once, including ties across full pages", async () => {
    const { photos } = createMemoryBackend();
    const createdAt = "2026-12-20T12:00:00.000Z";
    for (let i = 501; i >= 1; i--) {
      const id = "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
      photos.rows.set(id, { id, createdAt } as PhotoRow);
    }
    const seen: string[] = [];
    for (const size of [250, 250, 1, 0]) {
      const rows = await photos.list({ afterId: seen.at(-1) ?? "", limit: 250, since: createdAt });
      expect(rows).toHaveLength(size);
      seen.push(...rows.map((r) => r.id));
    }
    expect(seen).toEqual([...photos.rows.keys()].sort());
  });
});
