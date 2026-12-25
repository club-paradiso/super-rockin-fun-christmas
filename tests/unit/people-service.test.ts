// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PeopleCountService, type PeopleDeps, type PeopleResult } from "@/lib/people/service";
import type { PhotoRow } from "@/lib/storage/types";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const bytesOf = (id: string) => new TextEncoder().encode(`picture ${id}`);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function row(id: string, minutesAgo: number, over: Partial<PhotoRow> = {}): PhotoRow {
  return {
    id,
    sessionId: `s-${id}`,
    kioskId: "k1",
    frameId: "film4-cream",
    mime: "image/jpeg",
    bytes: 10,
    contentSha256: sha(bytesOf(id)),
    objectPath: `photos/${id}.jpg`,
    moderationStatus: "NONE",
    deletedAt: null,
    objectDeletedAt: null,
    createdAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    ...over,
  } as PhotoRow;
}

/** Shot "data" is the number of faces the fake counter will report for it. */
function setup(
  photos: PhotoRow[],
  faces: Record<string, (number | "throw")[]>,
  over: Partial<PeopleDeps> = {},
) {
  const stored: PeopleResult[] = [];
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  let reads = 0;
  const deps: PeopleDeps = {
    listPhotos: async (since, before, limit, afterId) =>
      photos
        .filter((p) => p.createdAt >= since && p.createdAt < before && (!afterId || p.id > afterId))
        .sort((a, b) =>
          afterId !== undefined ? a.id.localeCompare(b.id) : b.createdAt.localeCompare(a.createdAt),
        )
        .slice(0, limit),
    getObject: async (path) => {
      reads++;
      const id = path.slice("photos/".length, -".jpg".length);
      return faces[id] ? bytesOf(id) : null;
    },
    prepare: async (data) => {
      const id = new TextDecoder().decode(data).slice("picture ".length);
      const f = faces[id];
      if (!f) return null;
      return f.map((n) => ({ data: new TextEncoder().encode(String(n)) }));
    },
    counter: {
      countShot: async (d) => {
        const v = new TextDecoder().decode(d);
        if (v === "throw") throw new Error("boom");
        return Number(v);
      },
    },
    counted: async () => new Set(),
    record: async (r) => {
      stored.push(r);
    },
    now: () => NOW,
    log: (event, fields) => logs.push({ event, fields }),
    ...over,
  };
  return { service: new PeopleCountService(deps), stored, logs, reads: () => reads };
}

describe("「촬영 인원」 background counting (D150)", () => {
  it("counts each photo once: the fullest shot, newest photos first", async () => {
    const photos = [row("a", 30), row("b", 5), row("c", 10)];
    const { service, stored } = setup(photos, { a: [2, 3, 3, 2], b: [1, 1], c: [0] });
    expect(await service.processDue(2)).toEqual({ counted: 2, skipped: 0 });
    expect(stored.map((r) => [r.photo.id, r.people])).toEqual([
      ["b", 1],
      ["c", 0],
    ]);
    await service.processDue(5);
    await service.processDue(5);
    expect(stored.map((r) => [r.photo.id, r.people, r.shots, r.looked])).toEqual([
      ["b", 1, 2, 2],
      ["c", 0, 1, 1],
      ["a", 3, 4, 4],
    ]);
  });

  it("skips photos the store already has a count for", async () => {
    const { service, stored } = setup(
      [row("a", 1), row("b", 2)],
      { a: [2], b: [1] },
      {
        counted: async () => new Set(["a"]),
      },
    );
    await service.processDue(5);
    expect(stored.map((r) => r.photo.id)).toEqual(["b"]);
  });

  it("never reads a deleted photo, and an unreadable one is not a 0", async () => {
    const photos = [
      row("gone", 1, { moderationStatus: "DELETED" }),
      row("purged", 2, { objectDeletedAt: new Date(NOW).toISOString() }),
      row("noimage", 3),
      row("oldframe", 4, { frameId: "retired" }),
    ];
    const { service, stored, logs, reads } = setup(photos, {});
    expect(await service.processDue(10)).toEqual({ counted: 0, skipped: 2 });
    expect(stored).toEqual([]);
    expect(reads()).toBe(2);
    expect(logs.map((l) => l.fields.reason)).toEqual(["no_image", "no_image"]);
    // Not tried again before `retryAfterMs`.
    expect(await service.processDue(10)).toEqual({ counted: 0, skipped: 0 });
  });

  it("refuses a picture that is not the row's (SHA-256), and an unknown frame", async () => {
    const photos = [row("x", 1, { contentSha256: "0".repeat(64) }), row("y", 2)];
    const { service, stored, logs } = setup(
      photos,
      { x: [1] },
      {
        getObject: async () => bytesOf("y"),
        prepare: async () => null,
      },
    );
    await service.processDue(5);
    expect(stored).toEqual([]);
    expect(logs.map((l) => l.fields.reason).sort()).toEqual(["frame", "integrity"]);
  });

  it("a shot the counter fails on is left out; all shots failing is not a count", async () => {
    const { service, stored, logs } = setup([row("p", 1), row("q", 2)], {
      p: ["throw", 2, "throw"],
      q: ["throw", "throw"],
    });
    await service.processDue(5);
    expect(stored.map((r) => [r.photo.id, r.people, r.looked])).toEqual([["p", 2, 1]]);
    expect(logs.map((l) => [l.fields.photoId, l.fields.reason])).toEqual([["q", "error"]]);
  });

  it("a store that does not take the result leaves the photo for later", async () => {
    let fail = true;
    const { service } = setup(
      [row("a", 1)],
      { a: [1] },
      {
        record: async () => {
          if (fail) throw new Error("down");
        },
      },
    );
    expect(await service.processDue(5)).toEqual({ counted: 0, skipped: 1 });
    fail = false;
    expect(service.skippedSummary()).toEqual({ error: 1 });
  });

  it("a slow or failed model load is no photo's fault: nobody is skipped, the photos wait", async () => {
    let fail = true;
    let loadedAt = -1;
    let tick = 0;
    const counter = {
      ready: async () => {
        tick++;
        if (fail) throw new Error("model_load");
        loadedAt = tick;
      },
      countShot: async (d: Uint8Array) => {
        // The load happens before any shot is looked at.
        expect(loadedAt).toBe(tick);
        return Number(new TextDecoder().decode(d));
      },
    };
    const { service, stored, logs } = setup([row("a", 1)], { a: [2] }, { counter });
    expect(await service.processDue(5)).toEqual({ counted: 0, skipped: 0 });
    expect(logs).toEqual([{ event: "people_count_model_failed", fields: { code: "model_load" } }]);
    fail = false;
    expect(await service.processDue(5)).toEqual({ counted: 1, skipped: 0 });
    expect(stored.map((r) => [r.photo.id, r.people])).toEqual([["a", 2]]);
  });

  it("with a deadline, starts a photo after the first only if its whole time limit fits", async () => {
    const photos = ["a", "b", "c", "d"].map((id, i) => row(id, i + 1));
    const faces = Object.fromEntries(photos.map((p) => [p.id, [1]]));
    let now = NOW;
    const { service, stored } = setup(photos, faces, {
      now: () => now,
      record: async (r) => {
        stored.push(r);
        now += 10_000; // each photo takes 10 s
      },
    });
    // 35 s left: the first photo always starts; after it (25 s left) a second fits (20 s limit),
    // after that (15 s left) none does.
    expect(await service.processDue(4, NOW + 35_000)).toEqual({ counted: 2, skipped: 0 });
    expect(await service.processDue(4)).toEqual({ counted: 2, skipped: 0 });
  });

  it("logs codes and the photo id only: no count of faces, boxes or pixels", async () => {
    const { service, logs } = setup([row("a", 1)], {});
    await service.processDue(5);
    for (const l of logs) expect(Object.keys(l.fields).sort()).toEqual(["photoId", "reason"]);
  });

  it("drains the tail of a timestamp tie without reading expired or deleted objects", async () => {
    const rows = Array.from({ length: 1002 }, (_, i) => row(String(i).padStart(5, "0"), 2));
    const counted = new Set(rows.slice(0, 1000).map((p) => p.id));
    rows.push(row("expired", 3, { retentionExpiresAt: new Date(NOW).toISOString() }));
    rows.push(row("deleted", 4, { deletedAt: new Date(NOW).toISOString() }));
    const { service, stored, reads } = setup(
      rows,
      { "01000": [2], "01001": [3] },
      { counted: async () => counted },
    );
    expect(await service.processDue(4)).toEqual({ counted: 2, skipped: 0 });
    expect(stored.map((r) => r.photo.id)).toEqual(["01000", "01001"]);
    expect(await service.processDue(4)).toEqual({ counted: 0, skipped: 0 });
    expect(reads()).toBe(2);
  });

  it("drains a multi-batch backlog of old photos on consecutive sweeps", async () => {
    const photos = Array.from({ length: 1401 }, (_, i) => row(String(i), 22 * 24 * 60 + i));
    const faces = Object.fromEntries(photos.map((p) => [p.id, [2]]));
    const { service, stored, reads } = setup(photos, faces);
    for (let i = 0; i < 88; i++) await service.processDue(16);
    expect(new Set(stored.map((r) => r.photo.id)).size).toBe(1401);
    expect(reads()).toBe(1401);
  });

  it("retries the last old batch immediately after a missing model is restored", async () => {
    let missing = true;
    const { service, reads } = setup(
      [row("old", 22 * 24 * 60)],
      { old: [2] },
      {
        counter: {
          ready: async () => {
            if (missing) throw new Error("model_missing");
          },
          countShot: async () => 2,
        },
      },
    );
    expect(await service.processDue()).toEqual({ counted: 0, skipped: 0 });
    expect(reads()).toBe(0);
    expect(service.processStatus().modelError).toBe("model_missing");
    missing = false;
    expect(await service.processDue()).toEqual({ counted: 1, skipped: 0 });
    expect(service.processStatus().modelError).toBeNull();
  });

  it("every run looks at the whole lookback: an old photo is counted on the very next run", async () => {
    // 2026-12-21: runs are scheduled (12:00, 22:00) or asked for, and each drains everything; a
    // recent-hours window between full scans once left an old backlog untouched.
    const photos: PhotoRow[] = [];
    let now = NOW;
    const { service, stored } = setup(photos, { old: [2] }, { now: () => now });
    await service.processDue(5);
    photos.push(row("old", 6 * 60)); // e.g. a photo that arrived late from a hub
    now += 60_000;
    await service.processDue(5);
    expect(stored.map((r) => [r.photo.id, r.people])).toEqual([["old", 2]]);
  });
});
