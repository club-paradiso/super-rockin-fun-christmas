// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEED_FAQS } from "@/config/inquiry-faq";
import { HELP_COPY } from "@/lib/inquiry/copy";

/**
 * The FAQ a new deployment starts with (config/inquiry-faq.ts) and the data migration that brings
 * an already-seeded database to the same text must say the same thing: a visitor must not read
 * one answer on a new hub and another on the cloud.
 */
const SQL = readFileSync("supabase/migrations/20261129100000_inquiry_faq_facts.sql", "utf8");
const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;

describe("FAQ facts from the organiser (2026-11-29)", () => {
  it("the migration writes exactly the seed's answers, and only over rows nobody edited", () => {
    for (const id of ["cost", "location", "wall-remove", "qr-missed"]) {
      const faq = SEED_FAQS.find((f) => f.id === id)!;
      expect(faq.answer.ko, id).not.toBe("");
      expect(SQL, id).toContain(`answer_ko = ${quoted(faq.answer.ko)}`);
      expect(SQL, id).toContain(`answer_en = ${quoted(faq.answer.en)}`);
      expect(SQL, id).toContain(`where id = '${id}' and updated_by = 'seed';`);
    }
    // Nothing else is touched, and the abolished entry goes.
    expect(SQL.match(/^update /gm)).toHaveLength(4);
    expect(SQL).toContain("delete from public.inquiry_faqs where id = 'phone-photo';");
    expect(SQL).not.toMatch(/\b(drop|alter|create|truncate)\b/i);
  });

  it("the last day moved to 12-25: the migration writes the seed's period answer, over unedited rows only", () => {
    const end = readFileSync("supabase/migrations/20261129120000_inquiry_event_end.sql", "utf8");
    const faq = SEED_FAQS.find((f) => f.id === "period")!;
    expect(faq.answer.ko).toContain("12월 25일");
    expect(end).toContain(`answer_ko = ${quoted(faq.answer.ko)}`);
    expect(end).toContain(`answer_en = ${quoted(faq.answer.en)}`);
    expect(end).toContain("where id = 'period' and updated_by = 'seed';");
    expect(end.match(/^update /gm)).toHaveLength(1);
    expect(end).not.toMatch(/\b(drop|alter|create|truncate|delete)\b/i);
  });

  it("「내 사진으로 참여하기」 is in no answer; no answer sends a guest to a button that is not there", () => {
    expect(SEED_FAQS.some((f) => f.id === "phone-photo")).toBe(false);
    const all = JSON.stringify(SEED_FAQS.map((f) => [f.question, f.answer]));
    expect(all).not.toMatch(/내 사진으로 참여|photo from your phone/);
    // 상담사 연결 is offered inside 문의하기 only (D129): an answer that names it names 문의하기 too.
    for (const f of SEED_FAQS) {
      if (f.answer.ko.includes("상담사 연결")) expect(f.answer.ko, f.id).toContain("「문의하기」");
      if (f.answer.en.includes("Talk to staff"))
        expect(f.answer.en, f.id).toContain(HELP_COPY.en.toAsk);
    }
  });
});
