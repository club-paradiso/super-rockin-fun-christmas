// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryInquiryStore } from "@/lib/inquiry/store";
import {
  createInquiryClient,
  freshFetch,
  SupabaseInquiryStore,
} from "@/lib/inquiry/supabase-store";
import { inquiryStoreContract } from "../helpers/inquiry-contract";

inquiryStoreContract("memory", async () => new MemoryInquiryStore());

describe("the Supabase client's fetch is never answered from an earlier answer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("every request carries a signal (Next.js does not de-duplicate those) and no-store", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_input: unknown, init: RequestInit) => {
      seen.push(init);
      return new Response("[]");
    });
    await freshFetch("https://db.example/rest/v1/inquiry_faqs?select=*", { method: "GET" });
    await freshFetch("https://db.example/rest/v1/inquiry_faqs?select=*");
    expect(seen).toHaveLength(2);
    for (const init of seen) {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.cache).toBe("no-store");
    }
    // A caller's own signal is kept.
    const mine = new AbortController();
    await freshFetch("https://db.example/x", { signal: mine.signal });
    expect(seen[2]!.signal).toBe(mine.signal);
  });

  it("the client is built with it", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown, init: RequestInit) => {
      urls.push(String(input));
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return new Response("[]", { headers: { "content-type": "application/json" } });
    });
    const store = new SupabaseInquiryStore(
      createInquiryClient({ url: "https://db.example", serviceRoleKey: "test-key-not-real" }),
    );
    // The page's own sequence: read, read again. Both go out.
    expect(await store.listFaqs()).toEqual([]);
    expect(await store.listFaqs()).toEqual([]);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/rest/v1/inquiry_faqs");
  });
});
