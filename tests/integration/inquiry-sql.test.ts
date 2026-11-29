// @vitest-environment node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The 문의 채팅 migration on a real Postgres: its functions and its grants. Runs against the local
 * Supabase stack (`npm run test:supabase` sets SUPABASE_TEST_DB_URL) or a plain Postgres with the
 * three Supabase roles (FTL_TEST_PG_URL; docs/SUPABASE.md says how). Skipped when neither is set.
 * Everything the application would do runs as `service_role`, so a missing grant fails here.
 */
const DB_URL = process.env.FTL_TEST_PG_URL || process.env.SUPABASE_TEST_DB_URL;

describe.skipIf(!DB_URL)("inquiry chat SQL (integration)", () => {
  let db: pg.Pool;
  let owner: pg.Pool;
  let anon: pg.Pool;
  beforeAll(() => {
    db = new pg.Pool({ connectionString: DB_URL, max: 2, options: "-c role=service_role" });
    anon = new pg.Pool({ connectionString: DB_URL, max: 1, options: "-c role=anon" });
    owner = new pg.Pool({ connectionString: DB_URL, max: 1 });
  });
  afterAll(() => Promise.all([db?.end(), owner?.end(), anon?.end()]));

  const hash = () => (randomUUID() + randomUUID()).replace(/-/g, "");
  async function thread(at: string, extra = "") {
    const id = randomUUID();
    await db.query(
      `insert into public.inquiry_threads (id, token_hash, lang, created_at, updated_at ${extra ? ", status, handoff_at" : ""})
       values ($1, $2, 'ko', $3, $3 ${extra})`,
      [id, hash(), at],
    );
    return id;
  }
  const add = (
    threadId: string,
    at: string,
    externalId: string | null,
    path: string | null = null,
  ) =>
    db.query(
      "select * from public.ftl_inquiry_add_message($1,'visitor',$2,'hi','{}',null,$3,'web',null,$4,$5)",
      [threadId, path ? "image" : "text", path, externalId, at],
    );

  it("the migration can be applied again", async () => {
    const file = path.resolve(
      import.meta.dirname,
      "../../supabase/migrations/20261129090000_inquiry_chat.sql",
    );
    const sql = await readFile(file, "utf8");
    const id = await thread("2026-12-01T10:00:00Z");
    await owner.query(sql);
    await owner.query(sql);
    expect(
      (await db.query("select 1 from public.inquiry_threads where id = $1", [id])).rowCount,
    ).toBe(1);
  });

  it("nobody but the server reads a conversation", async () => {
    for (const table of ["inquiry_threads", "inquiry_messages", "inquiry_faqs", "inquiry_alerts"])
      await expect(anon.query(`select * from public.${table} limit 1`)).rejects.toThrow(
        /permission denied/,
      );
    await expect(anon.query("select public.ftl_inquiry_bump_usage(current_date)")).rejects.toThrow(
      /permission denied/,
    );
  });

  it("a message is stored once per external id and touches its conversation", async () => {
    const id = await thread("2026-12-01T10:00:00Z");
    const ext = `tg:${hash()}`;
    expect((await add(id, "2026-12-01T10:05:00Z", ext)).rowCount).toBe(1);
    expect((await add(id, "2026-12-01T10:06:00Z", ext)).rowCount).toBe(0);
    expect((await add(id, "2026-12-01T10:07:00Z", null)).rowCount).toBe(1);
    const t = await db.query("select updated_at from public.inquiry_threads where id = $1", [id]);
    expect(new Date(t.rows[0].updated_at).toISOString()).toBe("2026-12-01T10:07:00.000Z");
  });

  it("a reminder is claimed by one caller", async () => {
    const id = await thread("2026-12-01T10:00:00Z", ", 'waiting', '2026-12-01T10:00:00Z'");
    const claim = () =>
      db.query("select id from public.ftl_inquiry_claim_reminders($1, $2)", [
        "2026-12-01T10:05:00Z",
        "2026-12-01T10:06:00Z",
      ]);
    const [a, b] = await Promise.all([claim(), claim()]);
    const got = [...a.rows, ...b.rows].filter((r) => r.id === id);
    expect(got).toHaveLength(1);
  });

  it("usage counts up per day", async () => {
    const day = `21${String(10 + Math.floor(Math.random() * 80))}-03-01`;
    const n = async () =>
      Number((await db.query("select public.ftl_inquiry_bump_usage($1) as n", [day])).rows[0].n);
    expect(await n()).toBe(1);
    expect(await n()).toBe(2);
  });

  it("purge deletes old conversations with their messages and returns the picture paths", async () => {
    const old = await thread("2001-01-01T00:00:00Z");
    await add(old, "2001-01-01T00:00:00Z", null, `inquiry/${old}/a.jpg`);
    await db.query(
      "insert into public.inquiry_alerts (chat_id, message_id, thread_id) values ('-9', $1, $2)",
      [Math.floor(Math.random() * 1e9), old],
    );
    const kept = await thread("2026-12-01T10:00:00Z");
    const r = await db.query("select * from public.ftl_inquiry_purge($1)", [
      "2002-01-01T00:00:00Z",
    ]);
    expect(r.rows[0].threads).toBe(1);
    expect(r.rows[0].attachments).toEqual([`inquiry/${old}/a.jpg`]);
    const left = async (table: string, col: string, id: string) =>
      (await db.query(`select 1 from public.${table} where ${col} = $1`, [id])).rowCount;
    expect(await left("inquiry_threads", "id", old)).toBe(0);
    expect(await left("inquiry_messages", "thread_id", old)).toBe(0);
    expect(await left("inquiry_alerts", "thread_id", old)).toBe(0);
    expect(await left("inquiry_threads", "id", kept)).toBe(1);
  });
});
