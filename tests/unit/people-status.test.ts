import { describe, expect, it } from "vitest";
import { peopleStatus, type PeopleStatusInput } from "@/lib/people/status";

const NOW = "2026-12-20T12:00:00.000Z";
const base: PeopleStatusInput = {
  enabled: true,
  known: true,
  photos: 10,
  pending: 0,
  oldestPendingAt: null,
  lastCountedAt: "2026-12-20T11:58:00.000Z",
  now: NOW,
  process: { lastRunAt: null, modelError: null, skipped: {} },
};

describe("「촬영 인원」 집계 상태 (D150)", () => {
  it("everything counted: ok, with when the last count was stored", () => {
    const s = peopleStatus(base);
    expect(s.level).toBe("ok");
    expect(s.headline).toContain("모든 사진 분석 완료");
    expect(s.lines).toContain("마지막 분석: 2분 전");
  });

  it("photos just taken are waiting: working, not stuck", () => {
    const s = peopleStatus({ ...base, pending: 3, oldestPendingAt: "2026-12-20T11:57:00.000Z" });
    expect(s.level).toBe("working");
    expect(s.headline).toBe("분석 중 · 3장 대기");
  });

  it("an old backlog that is moving (a count stored lately) is working", () => {
    const s = peopleStatus({ ...base, pending: 40, oldestPendingAt: "2026-12-10T00:00:00.000Z" });
    expect(s.level).toBe("working");
  });

  it("waiting long with no count lately: stuck, and says why this server knows", () => {
    const s = peopleStatus({
      ...base,
      pending: 5,
      oldestPendingAt: "2026-12-20T11:00:00.000Z",
      lastCountedAt: "2026-12-20T10:00:00.000Z",
      process: { lastRunAt: NOW, modelError: "model_missing", skipped: { frame: 2 } },
    });
    expect(s.level).toBe("stuck");
    expect(s.headline).toBe("멈춘 것 같아요 · 5장 대기");
    expect(s.lines.join("\n")).toContain("모델 파일이 서버에 없음");
    expect(s.lines.join("\n")).toContain("틀을 알 수 없음 2장");
    expect(s.lines.join("\n")).toContain("1시간 전 촬영");
  });

  it("never counted anything and photos wait long: stuck, not a crash", () => {
    const s = peopleStatus({
      ...base,
      pending: 2,
      oldestPendingAt: "2026-12-20T11:00:00.000Z",
      lastCountedAt: null,
    });
    expect(s.level).toBe("stuck");
    expect(s.lines[0]).toBe("아직 분석된 사진이 없어요.");
  });

  it("off, unreadable and empty say so", () => {
    expect(peopleStatus({ ...base, enabled: false }).level).toBe("off");
    expect(peopleStatus({ ...base, known: false }).level).toBe("unknown");
    expect(peopleStatus({ ...base, photos: 0 }).level).toBe("empty");
  });
});
