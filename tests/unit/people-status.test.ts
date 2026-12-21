import { describe, expect, it } from "vitest";
import { peopleStatus, type PeopleStatusInput } from "@/lib/people/status";

// 2026-12-20 15:00 in Korea: the 12:00 run is the last one, 22:00 the next.
const NOW = "2026-12-20T06:00:00.000Z";
const base: PeopleStatusInput = {
  enabled: true,
  known: true,
  photos: 10,
  pending: 0,
  oldestPendingAt: null,
  lastCountedAt: "2026-12-20T05:58:00.000Z",
  now: NOW,
  process: { lastRunAt: null, modelError: null, skipped: {} },
};

describe("「촬영 인원」 집계 상태 (D150, 12:00 · 22:00)", () => {
  it("everything counted: ok, with when the last count was stored", () => {
    const s = peopleStatus(base);
    expect(s.level).toBe("ok");
    expect(s.headline).toContain("모든 사진 분석 완료");
    expect(s.lines).toContain("마지막 분석: 2분 전");
  });

  it("a count stored a moment ago with photos left: a run is going on", () => {
    const s = peopleStatus({ ...base, pending: 40, oldestPendingAt: "2026-12-10T00:00:00.000Z" });
    expect(s.level).toBe("working");
    expect(s.headline).toBe("분석 중 · 40장 대기");
  });

  it("photos taken since the last run wait for the next one: waiting, not stuck", () => {
    const s = peopleStatus({
      ...base,
      pending: 3,
      oldestPendingAt: "2026-12-20T04:00:00.000Z", // 13:00 KST, after the 12:00 run
      lastCountedAt: "2026-12-20T03:20:00.000Z", // the 12:00 run
    });
    expect(s.level).toBe("waiting");
    expect(s.headline).toBe("3장 대기");
    expect(s.lines).toContain("다음 자동 분석: 오늘 22:00 (매일 12:00 · 22:00)");
    expect(s.lines.join("\n")).toContain("「지금 분석」");
  });

  it("photos from before a run that did not happen: stuck, and says which run", () => {
    const s = peopleStatus({
      ...base,
      pending: 5,
      oldestPendingAt: "2026-12-20T01:00:00.000Z", // 10:00 KST
      lastCountedAt: "2026-12-19T13:30:00.000Z", // last night's run
      process: { lastRunAt: null, modelError: null, skipped: { frame: 2 } },
    });
    expect(s.level).toBe("stuck");
    expect(s.headline).toBe("멈춘 것 같아요 · 5장 대기");
    expect(s.lines.join("\n")).toContain("오늘 12:00 자동 분석이 돌지 않은 것 같아요");
    expect(s.lines.join("\n")).toContain("틀을 알 수 없음 2장");
  });

  it("inside the hour a scheduled run may start in, it is not called stuck yet", () => {
    const s = peopleStatus({
      ...base,
      now: "2026-12-20T03:40:00.000Z", // 12:40 KST
      pending: 5,
      oldestPendingAt: "2026-12-20T01:00:00.000Z",
      lastCountedAt: "2026-12-19T13:30:00.000Z",
    });
    expect(s.level).toBe("waiting");
  });

  it("a model that cannot load is stuck at once, and says so", () => {
    const s = peopleStatus({
      ...base,
      pending: 2,
      oldestPendingAt: "2026-12-20T05:00:00.000Z",
      lastCountedAt: null,
      process: { lastRunAt: NOW, modelError: "model_missing", skipped: {} },
    });
    expect(s.level).toBe("stuck");
    expect(s.lines[0]).toBe("아직 분석된 사진이 없어요.");
    expect(s.lines.join("\n")).toContain("모델 파일이 서버에 없음");
  });

  it("off, unreadable and empty say so", () => {
    expect(peopleStatus({ ...base, enabled: false }).level).toBe("off");
    expect(peopleStatus({ ...base, known: false }).level).toBe("unknown");
    const empty = peopleStatus({ ...base, photos: 0 });
    expect(empty.level).toBe("empty");
    expect(empty.lines).toEqual(["사진은 매일 12:00 · 22:00에 자동으로 분석돼요."]);
  });
});
