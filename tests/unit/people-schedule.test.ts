import { describe, expect, it } from "vitest";
import { lastSlot, nextSlot, scheduleLabel, slotLabel } from "@/lib/people/schedule";

/** 「촬영 인원」 runs at 12:00 and 22:00 Korean time (2026-12-21, a user decision). */
const kst = (iso: string) => Date.parse(`${iso}+09:00`);

describe("people count schedule (12:00 · 22:00 KST)", () => {
  it("names the schedule", () => {
    expect(scheduleLabel()).toBe("12:00 · 22:00");
  });

  it("the last and next slot around any time of day", () => {
    expect(lastSlot(kst("2026-12-21T09:12:00"))).toBe(kst("2026-12-20T22:00:00"));
    expect(nextSlot(kst("2026-12-21T09:12:00"))).toBe(kst("2026-12-21T12:00:00"));
    expect(lastSlot(kst("2026-12-21T12:00:00"))).toBe(kst("2026-12-21T12:00:00"));
    expect(nextSlot(kst("2026-12-21T12:00:00"))).toBe(kst("2026-12-21T22:00:00"));
    expect(lastSlot(kst("2026-12-21T23:30:00"))).toBe(kst("2026-12-21T22:00:00"));
    expect(nextSlot(kst("2026-12-21T23:30:00"))).toBe(kst("2026-12-22T12:00:00"));
    // Just after midnight Korean time is still the evening before in UTC.
    expect(lastSlot(kst("2026-12-22T00:30:00"))).toBe(kst("2026-12-21T22:00:00"));
  });

  it("the vercel.json crons are those hours in UTC", async () => {
    const { readFileSync } = await import("node:fs");
    const crons = (
      JSON.parse(readFileSync("vercel.json", "utf8")) as {
        crons: { path: string; schedule: string }[];
      }
    ).crons
      .filter((c) => c.path === "/api/cron/people-count")
      .map((c) => c.schedule);
    expect(crons).toEqual(["0 3 * * *", "0 13 * * *"]);
  });

  it("says the slot as staff read it", () => {
    const now = kst("2026-12-21T09:12:00");
    expect(slotLabel(nextSlot(now), now)).toBe("오늘 12:00");
    expect(slotLabel(lastSlot(now), now)).toBe("어제 22:00");
    const late = kst("2026-12-21T23:00:00");
    expect(slotLabel(nextSlot(late), late)).toBe("내일 12:00");
  });
});
