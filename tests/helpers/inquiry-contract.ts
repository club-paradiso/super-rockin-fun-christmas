import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { InquiryStore } from "@/lib/inquiry/store";
import type { Faq } from "@/lib/inquiry/types";

/**
 * What every 문의 채팅 store must do. The memory store runs it in tests/unit, the Supabase store
 * in tests/integration (`npm run test:supabase`). Conversations are created fresh per test, so
 * the contract can share a database with other tests.
 */
export function inquiryStoreContract(name: string, make: () => Promise<InquiryStore>) {
  const hash = () => (randomUUID() + randomUUID()).replace(/-/g, "");
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
  const start = (store: InquiryStore, nowIso = at(0)) =>
    store.createThread({ id: randomUUID(), tokenHash: hash(), lang: "ko", nowIso });
  const faq = (id: string, sort: number): Faq => ({
    id,
    sort,
    hidden: false,
    question: { ko: `질문 ${id}`, en: `Question ${id}` },
    answer: { ko: "답", en: "Answer" },
    updatedAt: at(0),
    updatedBy: "seed",
  });

  describe(`inquiry store contract: ${name}`, () => {
    it("FAQ: save, replace, order, delete", async () => {
      const store = await make();
      const [a, b, c] = [
        `t-${hash().slice(0, 8)}`,
        `t-${hash().slice(0, 8)}`,
        `t-${hash().slice(0, 8)}`,
      ];
      await store.saveFaq(faq(a, 9001));
      await store.saveFaq(faq(b, 9002));
      await store.saveFaq(faq(c, 9003));
      await store.saveFaq({ ...faq(b, 9002), hidden: true, answer: { ko: "", en: "" } });
      const mine = async () => (await store.listFaqs()).filter((f) => [a, b, c].includes(f.id));
      expect((await mine()).map((f) => f.id)).toEqual([a, b, c]);
      expect((await mine())[1]).toMatchObject({ hidden: true, answer: { ko: "", en: "" } });

      await store.reorderFaqs([c, a], at(5));
      const order = (await store.listFaqs()).map((f) => f.id);
      expect(order.indexOf(c)).toBeLessThan(order.indexOf(a));
      expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));

      for (const id of [a, b, c]) expect(await store.deleteFaq(id)).toBe(true);
      expect(await store.deleteFaq(a)).toBe(false);
      expect(await mine()).toEqual([]);
    });

    it("seeding: all the missing entries in one step, existing ones untouched, nothing on an error", async () => {
      const store = await make();
      const ids = [0, 1, 2, 3].map(() => `t-${hash().slice(0, 8)}`);
      const [a, b, c, d] = ids as [string, string, string, string];
      const mine = async () => (await store.listFaqs()).filter((f) => ids.includes(f.id));
      await store.saveFaq({ ...faq(b, 9102), answer: { ko: "스태프가 고친 답", en: "" } });

      await store.seedFaqs([faq(a, 9101), faq(b, 9102), faq(c, 9103)]);
      expect((await mine()).map((f) => f.id)).toEqual([a, b, c]);
      // What staff already wrote is not overwritten by the seed.
      expect((await mine())[1]!.answer.ko).toBe("스태프가 고친 답");
      // Again: nothing changes, nothing fails.
      await store.seedFaqs([faq(a, 9101), faq(b, 9102), faq(c, 9103)]);
      expect(await mine()).toHaveLength(3);

      // One bad entry in the batch: none of the batch is stored.
      await expect(store.seedFaqs([faq(d, 9104), faq("Not A Valid Id!", 9105)])).rejects.toThrow();
      expect((await mine()).map((f) => f.id)).toEqual([a, b, c]);
      for (const id of [a, b, c]) await store.deleteFaq(id);
    });

    it("conversations: numbered in order, found by token hash only", async () => {
      const store = await make();
      const one = await start(store);
      const two = await start(store);
      expect(two.number).toBeGreaterThan(one.number);
      expect(one).toMatchObject({ status: "open", reason: null, misses: 0, deletion: null });
      expect((await store.threadByToken(one.tokenHash))?.id).toBe(one.id);
      expect(await store.threadByToken(hash())).toBeNull();
      expect(await store.thread(randomUUID())).toBeNull();
    });

    it("patch: fields change; a conditional patch happens once", async () => {
      const store = await make();
      const t = await start(store);
      const waiting = await store.patchThread(
        t.id,
        { status: "waiting", reason: "button", handoffAt: at(1) },
        at(1),
        ["open"],
      );
      expect(waiting).toMatchObject({ status: "waiting", reason: "button", updatedAt: at(1) });
      // The second caller finds it no longer open.
      expect(await store.patchThread(t.id, { status: "waiting" }, at(2), ["open"])).toBeNull();
      const withDeletion = await store.patchThread(
        t.id,
        { deletion: { date: "2026-12-01", slot: "19", note: "빨간 틀", at: at(3) }, misses: 1 },
        at(3),
      );
      expect(withDeletion?.deletion).toEqual({
        date: "2026-12-01",
        slot: "19",
        note: "빨간 틀",
        at: at(3),
      });
      expect(await store.patchThread(randomUUID(), { misses: 1 }, at(3))).toBeNull();
    });

    it("messages: ordered, cursor, newest N, one per external id", async () => {
      const store = await make();
      const t = await start(store);
      const first = await store.addMessage({
        threadId: t.id,
        role: "visitor",
        body: "안녕하세요",
        source: "web",
        nowIso: at(1),
      });
      const second = await store.addMessage({
        threadId: t.id,
        role: "bot",
        body: "답",
        faqIds: ["hours", "print"],
        source: "ai",
        nowIso: at(2),
      });
      const third = await store.addMessage({
        threadId: t.id,
        role: "staff",
        body: "스태프 답",
        source: "telegram",
        staffLabel: "텔레그램",
        externalId: `tg:${hash()}`,
        nowIso: at(3),
      });
      expect(first!.id).toBeLessThan(second!.id);
      expect(second).toMatchObject({ faqIds: ["hours", "print"], kind: "text", code: null });
      expect(
        await store.addMessage({
          threadId: t.id,
          role: "staff",
          body: "스태프 답",
          source: "telegram",
          externalId: third!.externalId,
          nowIso: at(4),
        }),
      ).toBeNull();
      expect((await store.messages(t.id)).map((m) => m.body)).toEqual([
        "안녕하세요",
        "답",
        "스태프 답",
      ]);
      expect((await store.messages(t.id, first!.id)).map((m) => m.id)).toEqual([
        second!.id,
        third!.id,
      ]);
      expect((await store.recent(t.id, 2)).map((m) => m.id)).toEqual([second!.id, third!.id]);
      expect((await store.message(t.id, second!.id))?.body).toBe("답");
      expect(await store.message(randomUUID(), second!.id)).toBeNull();
      // A message touches its conversation.
      expect((await store.thread(t.id))?.updatedAt).toBe(at(3));
    });

    it("reminders are claimed once, only for waiting conversations old enough", async () => {
      const store = await make();
      const old = await start(store);
      const fresh = await start(store);
      const answered = await start(store);
      await store.patchThread(old.id, { status: "waiting", handoffAt: at(0) }, at(0));
      await store.patchThread(fresh.id, { status: "waiting", handoffAt: at(50) }, at(50));
      await store.patchThread(answered.id, { status: "active", handoffAt: at(0) }, at(0));
      const mine = (ids: { id: string }[]) =>
        ids.map((t) => t.id).filter((id) => [old.id, fresh.id, answered.id].includes(id));
      expect(mine(await store.claimReminders(at(30), at(40)))).toEqual([old.id]);
      expect(mine(await store.claimReminders(at(30), at(41)))).toEqual([]);
      expect((await store.thread(old.id))?.remindedAt).toBe(at(40));
    });

    it("alert links, incidents, usage", async () => {
      const store = await make();
      const t = await start(store);
      const chat = `-${Date.now()}`;
      await store.linkAlert({ chatId: chat, messageId: 77, threadId: t.id, nowIso: at(1) });
      expect(await store.threadForAlert(chat, 77)).toBe(t.id);
      expect(await store.threadForAlert(chat, 78)).toBeNull();
      expect(await store.threadForAlert("other", 77)).toBeNull();

      const code = `code-${hash().slice(0, 6)}`;
      await store.addIncident({ kind: "ai_error", code, threadId: t.id, nowIso: at(2) });
      const found = (await store.incidents(at(0), 500)).find((i) => i.code === code);
      expect(found).toMatchObject({ kind: "ai_error", threadId: t.id, at: at(2) });
      expect((await store.incidents(at(3), 500)).some((i) => i.code === code)).toBe(false);

      const day = `20${String(30 + Math.floor(Math.random() * 60))}-01-0${1 + Math.floor(Math.random() * 9)}`;
      const n = await store.bumpAiUsage(day);
      expect(await store.bumpAiUsage(day)).toBe(n + 1);
    });

    it("purge removes old conversations with everything on them and reports their pictures", async () => {
      const store = await make();
      const long = (y: number) => new Date(Date.UTC(y, 0, 1)).toISOString();
      // Far in the past, so only this test's rows are older than the cut.
      const old = await store.createThread({
        id: randomUUID(),
        tokenHash: hash(),
        lang: "ko",
        nowIso: long(2001),
      });
      await store.addMessage({
        threadId: old.id,
        role: "visitor",
        kind: "image",
        attachmentPath: `inquiry/${old.id}/a.jpg`,
        source: "web",
        nowIso: long(2001),
      });
      await store.linkAlert({
        chatId: "-1",
        messageId: 4242,
        threadId: old.id,
        nowIso: long(2001),
      });
      const kept = await start(store);
      const result = await store.purge(long(2002));
      expect(result.threads).toBe(1);
      expect(result.attachments).toEqual([`inquiry/${old.id}/a.jpg`]);
      expect(await store.thread(old.id)).toBeNull();
      expect(await store.threadByToken(old.tokenHash)).toBeNull();
      expect(await store.messages(old.id)).toEqual([]);
      expect(await store.threadForAlert("-1", 4242)).toBeNull();
      expect(await store.thread(kept.id)).not.toBeNull();
    });
  });
}
