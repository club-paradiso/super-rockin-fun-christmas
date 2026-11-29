// @vitest-environment node
import { describe, expect, it } from "vitest";
import { INQUIRY_CONFIG } from "@/config/inquiry";
import { checkMessage, handoffReason, redactLinks } from "@/lib/inquiry/filter";
import { eventEnd, purgeBefore, slotWindow, staffedNow } from "@/lib/inquiry/hours";

const ok = (text: string, opts = {}) => checkMessage(text, opts).ok;
const reason = (text: string, opts = {}) => {
  const r = checkMessage(text, opts);
  return r.ok ? null : r.reason;
};

describe("checkMessage: abuse and spam are refused, ordinary questions are not", () => {
  it("ordinary questions pass, trimmed", () => {
    expect(checkMessage("  몇 시까지 해요?  ")).toEqual({ ok: true, text: "몇 시까지 해요?" });
    for (const t of [
      "인쇄는 안 돼요?",
      "사진 받는 법 알려 주세요",
      "What time do you close?",
      "새끼손가락 걸고 약속하는 포즈도 돼요?",
      "행사의 시발점이 어디예요?",
      "Is there a class for kids?",
      "주차는 어디에 해요?\n\n아이 둘이랑 가요.",
    ])
      expect(ok(t), t).toBe(true);
  });

  it("abuse is refused however it is spaced", () => {
    for (const t of [
      "씨발",
      "씨 발 뭐야",
      "ㅅㅂ",
      "병.신",
      "개새끼야",
      "fuck this",
      "you BITCH",
      "s h i t".replace(/ /g, ""),
    ])
      expect(reason(t), t).toBe("abuse");
  });

  it("empty, too long, held-down keys and repeats are refused", () => {
    expect(reason("   ")).toBe("empty");
    expect(reason("가".repeat(INQUIRY_CONFIG.maxMessageChars + 1))).toBe("too_long");
    expect(ok("가".repeat(INQUIRY_CONFIG.maxMessageChars))).toBe(false); // one key held down
    expect(reason("ㅋ".repeat(40))).toBe("spam");
    expect(reason("안녕하세요", { previous: ["안녕하세요", "안녕하세요"] })).toBe("spam");
    expect(ok("안녕하세요", { previous: ["다른 말", "안녕하세요"] })).toBe(true);
  });

  it("links: only to this site", () => {
    expect(reason("여기 보세요 https://spam.example/win")).toBe("link");
    expect(reason("www.spam.example 들어와")).toBe("link");
    const own = { ownHosts: ["studio-shalom.example"] };
    expect(ok("제 사진 https://studio-shalom.example/p/abc 이에요", own)).toBe(true);
    expect(reason("https://studio-shalom.example.evil.com/p/abc", own)).toBe("link");
  });

  it("control and invisible characters are dropped", () => {
    expect(checkMessage("안​녕\u0007하세요")).toEqual({ ok: true, text: "안녕하세요" });
  });

  it("a pasted photo link never keeps its token", () => {
    const token = "A".repeat(32);
    expect(redactLinks(`https://x.example/p/${token} 이 사진`)).toBe(
      "https://x.example/p/[사진 링크] 이 사진",
    );
    expect(redactLinks("/p/short")).toBe("/p/short");
  });
});

describe("handoffReason: words that always call a person", () => {
  it.each([
    ["미디어월에 올라간 제 사진 지워 주세요", "photo_delete"],
    ["사진 삭제하고 싶어요", "photo_delete"],
    ["화면에서 사진 좀 내려 주세요", "photo_delete"],
    ["삭제해 주세요 방금 찍은 사진", "photo_delete"],
    ["Please delete my photo", "photo_delete"],
    ["can you take my picture down?", "photo_delete"],
    ["I want my photo removed from the wall", "photo_delete"],
    ["부스 화면이 멈췄어요", "incident"],
    ["카메라가 고장 난 것 같아요", "incident"],
    ["지갑을 잃어버렸어요", "incident"],
    ["아이가 넘어져서 다쳤어요", "incident"],
    ["the booth is not working", "incident"],
    ["I lost my phone", "incident"],
    ["너무 불친절해요 불만 있어요", "complaint"],
    ["정말 최악이네요", "complaint"],
    ["I want to complain to a manager", "complaint"],
    ["제 개인정보는 어떻게 되나요", "privacy"],
    ["what about my privacy?", "privacy"],
  ])("%s → %s", (text, want) => {
    expect(handoffReason(text)).toBe(want);
  });

  it("ordinary questions call nobody", () => {
    for (const t of [
      "몇 시까지 해요?",
      "인쇄 돼요?",
      "틀은 뭐가 있어요",
      "사진은 어떻게 받아요?",
      "다시 찍을 수 있어요?",
      "Can I retake a photo?",
      "Where is the booth?",
      "미디어월에는 어떻게 올라가요?",
      "영상도 받을 수 있나요",
    ])
      expect(handoffReason(t), t).toBeNull();
  });

  it("a deletion wins over the anger that comes with it", () => {
    expect(handoffReason("짜증나요 사진 당장 지워 주세요")).toBe("photo_delete");
  });
});

describe("staffed hours and retention dates (Asia/Seoul)", () => {
  const kst = (s: string) => new Date(`${s}+09:00`);
  it("staffed only on event days, not Sundays, 18:00 to 21:00", () => {
    expect(staffedNow(kst("2026-11-30T18:00:00"))).toBe(true); // Monday
    expect(staffedNow(kst("2026-11-30T20:59:00"))).toBe(true);
    expect(staffedNow(kst("2026-11-30T21:00:00"))).toBe(false);
    expect(staffedNow(kst("2026-11-30T17:59:00"))).toBe(false);
    expect(staffedNow(kst("2026-11-29T19:00:00"))).toBe(false); // Sunday
    expect(staffedNow(kst("2026-11-27T19:00:00"))).toBe(false); // before the event
    expect(staffedNow(kst("2026-12-21T19:00:00"))).toBe(true); // a Monday inside the event
    expect(staffedNow(kst("2026-12-25T19:00:00"))).toBe(true); // last day, a Friday
    expect(staffedNow(kst("2026-12-26T19:00:00"))).toBe(false);
  });

  it("nothing is deleted until 30 days after the event; then 30 days after the last message", () => {
    expect(eventEnd().toISOString()).toBe("2026-12-25T15:00:00.000Z");
    expect(purgeBefore(kst("2026-12-25T12:00:00"))).toBeNull();
    expect(purgeBefore(kst("2027-01-24T23:59:59"))).toBeNull();
    // 2027-01-25 00:00 KST: everything from the event is at least 30 days old.
    expect(purgeBefore(kst("2027-01-25T00:00:00"))?.toISOString()).toBe(eventEnd().toISOString());
    expect(purgeBefore(kst("2027-02-10T00:00:00"))?.toISOString()).toBe("2027-01-10T15:00:00.000Z");
  });

  it("an hour block and a whole day", () => {
    expect(slotWindow("2026-12-01", 19)).toEqual({
      since: "2026-12-01T10:00:00.000Z",
      before: "2026-12-01T11:00:00.000Z",
    });
    expect(slotWindow("2026-12-01", null)).toEqual({
      since: "2026-11-30T15:00:00.000Z",
      before: "2026-12-01T15:00:00.000Z",
    });
  });
});
