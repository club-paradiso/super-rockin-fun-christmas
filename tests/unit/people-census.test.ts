// @vitest-environment node
import { describe, expect, it } from "vitest";
import { distinctCaptures } from "@/lib/people/captures";
import { censusTotals, UniqueCounter, type Census } from "@/lib/people/unique";
import { photoRecords } from "@/lib/analytics/photo-records";
import { createMemoryBackend } from "@/lib/storage/memory-backend";
import type { PhotoRow } from "@/lib/storage/types";

function face(x: number) {
  const a = new Float32Array(128);
  a[0] = x;
  a[1] = 1;
  return a;
}

const empty: Census = {
  total: 0,
  snapshot: 1,
  unavailable: 0,
  failed: 0,
  checked: 0,
  partial: 0,
  empty: 0,
  shots: 0,
  appearances: 0,
  attendances: 0,
  unique: 0,
};

describe("same-scope capture census", () => {
  it("counts the union across cuts and repeats only on a different photo", () => {
    const c = new UniqueCounter();
    for (const shot of [[0, 1], [1, 2], [1], [2, 0]]) c.addShot(shot.map(face));
    expect(c.finishPhoto()).toBe(3);
    c.addShot([face(0), face(1)]);
    expect(c.finishPhoto()).toBe(2);
    expect(c.attendances).toBe(5);
    expect(c.count).toBe(3);
    c.clear();
    expect([c.attendances, c.count, c.finishPhoto()]).toEqual([0, 0, 0]);
  });
  it("does not invent a third person when the closest valid match blocks the only other choice", () => {
    for (const shot of [
      [0.23, -0.3],
      [-0.3, 0.23],
    ]) {
      const c = new UniqueCounter();
      c.addShot([face(0), face(0.7)]);
      c.finishPhoto();
      c.addShot(shot.map(face));
      expect(c.finishPhoto()).toBe(2);
      expect(c.count).toBe(2);
      expect(c.attendances).toBe(4);
    }
  });
  it("repeat captures by the same people count once, whatever order the photos come in", () => {
    // A·B, A·B again, A·B·C (two of three are the same), A alone, C·D.
    const photos = [[0, 1], [1, 0], [0, 1, 2], [0], [2, 3]];
    for (const order of [photos, [...photos].reverse()]) {
      const c = new UniqueCounter();
      for (const people of order) {
        c.addShot(people.map(face));
        c.finishPhoto();
      }
      // A photo with nobody in it is not a capture anyone can compare.
      c.addShot([]);
      expect(c.finishPhoto()).toBe(0);
      expect(c.summarize(new Map([["", 5]]))).toMatchObject({
        unique: 4,
        breakdown: { groups: 4, overlapGroups: 3, retakes: 1 },
      });
      c.clear();
      expect(c.summarize(new Map())).toMatchObject({
        unique: 0,
        breakdown: { groups: 0, overlapGroups: 0 },
      });
    }
  });
  it("links captures only when more than half of everyone in them is the same", () => {
    expect(distinctCaptures([])).toBe(0);
    expect(distinctCaptures([[], []])).toBe(0);
    expect(distinctCaptures([[1], [1], [1]])).toBe(1);
    expect(distinctCaptures([[1], [1, 2]])).toBe(2); // exactly half
    expect(
      distinctCaptures([
        [1, 2],
        [2, 3],
      ]),
    ).toBe(2);
    // One of four split into a second person by the comparison: still the same group.
    expect(
      distinctCaptures([
        [1, 2, 3, 4],
        [1, 2, 3, 5],
      ]),
    ).toBe(1);
    // Linked through the middle one, the same answer from either end.
    const chain = [
      [1, 2, 3],
      [1, 2, 3, 4],
      [1, 2, 3, 4, 5],
    ];
    expect(distinctCaptures(chain)).toBe(1);
    expect(distinctCaptures([...chain].reverse())).toBe(1);
  });
  it("distinguishes zero records from missing evidence and only reports supported totals", () => {
    expect(censusTotals(empty)).toEqual({
      records: 0,
      attendances: 0,
      unique: 0,
      incomplete: false,
    });
    for (const part of [
      { unavailable: 2 },
      { total: 2, failed: 2 },
      { total: 2, checked: 2, empty: 2 },
    ])
      expect(censusTotals({ ...empty, ...part })).toEqual({
        records: 2,
        attendances: null,
        unique: null,
        incomplete: true,
      });
    expect(
      censusTotals({
        ...empty,
        total: 3,
        checked: 2,
        failed: 1,
        partial: 1,
        unavailable: 2,
        shots: 6,
        appearances: 11,
        attendances: 7,
        unique: 4,
      }),
    ).toEqual({ records: 5, attendances: 7, unique: 4, incomplete: true });
  });
  it("includes equal timestamps and deleted records, excludes the end instant and detects a real cap", async () => {
    const { photos } = createMemoryBackend();
    const from = new Date("2026-12-20T15:00:00.000Z"),
      to = new Date("2026-12-21T15:00:00.000Z");
    for (let i = 1002; i >= 0; i--) {
      const id = String(i).padStart(8, "0");
      photos.rows.set(id, {
        id,
        createdAt: i === 0 ? to.toISOString() : from.toISOString(),
        moderationStatus: i === 1 ? "DELETED" : "NONE",
      } as PhotoRow);
    }
    const range = { from, to };
    const full = await photoRecords(photos, range, 1002);
    expect(full.rows).toHaveLength(1002);
    expect(new Set(full.rows.map((p) => p.id)).size).toBe(1002);
    expect(full.rows[0]!.moderationStatus).toBe("DELETED");
    expect(full.truncated).toBe(false);
    const cut = await photoRecords(photos, range, 1000);
    expect(cut.rows).toHaveLength(1000);
    expect(cut.truncated).toBe(true);
  });
  it("does not silently treat a broken cursor as a full count", async () => {
    const store = { list: async () => [{ id: "same" } as PhotoRow] };
    await expect(photoRecords(store, { from: new Date(0), to: new Date(1) }, 5)).rejects.toThrow(
      "cursor",
    );
  });
});
