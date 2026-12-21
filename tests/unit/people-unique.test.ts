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
