// @vitest-environment node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REVIEW_ALERT_MINUTES } from "@/config/notify";
import { uuid } from "../helpers/images";
import { createPgAiBackend } from "../helpers/pg-backend";

/**
 * The 2026-11-29 review-alerts migration on a real Postgres: the alert wait setting (its function,
 * its audit row, its grants, its range) and the review-alert record (one sender per
 * photo, success and failure recorded, nothing for anon). Skipped when no URL is set
 * (docs/SUPABASE.md says how to run it on any Postgres). The app runs as `service_role`.
 */
const DB_URL = process.env.FTL_TEST_PG_URL || process.env.SUPABASE_TEST_DB_URL;
const dir = path.resolve(import.meta.dirname, "../../supabase/migrations");
const ALERTS = path.join(dir, "20261129091000_review_alerts.sql");

describe.skipIf(!DB_URL)("review alerts SQL (integration)", () => {
  let db: pg.Pool;
  let owner: pg.Pool;
  let anon: pg.Pool;
  beforeAll(() => {
    db = new pg.Pool({ connectionString: DB_URL, max: 2, options: "-c role=service_role" });
    owner = new pg.Pool({ connectionString: DB_URL, max: 1 });
    anon = new pg.Pool({ connectionString: DB_URL, max: 1, options: "-c role=anon" });
  });
  afterAll(async () => {
    await owner?.query("update public.event_settings set review_alert_minutes = 5 where id = 1");
    await Promise.all([db?.end(), owner?.end(), anon?.end()]);
  });

  it("the migration applies again; the alert wait defaults to 5 minutes", async () => {
    await owner.query("update public.event_settings set review_alert_minutes = 5 where id = 1");
    for (const f of [ALERTS, ALERTS]) await owner.query(await readFile(f, "utf8"));
    const { settings } = createPgAiBackend(db);
    expect((await settings.get()).reviewAlertMinutes).toBe(REVIEW_ALERT_MINUTES.default);
  });

  it("stores the wait and writes the audit row in the same call; other settings leave it", async () => {
    const { settings, audit } = createPgAiBackend(db);
    const staffId = uuid();
    expect((await settings.update({ reviewAlertMinutes: 9 }, staffId)).reviewAlertMinutes).toBe(9);
    const [last] = await audit.list({ subjectType: "settings", limit: 1 });
    expect(last).toMatchObject({ action: "update_settings", actorId: staffId });
    expect(JSON.parse(last!.fromState!)).toEqual({ review_alert_minutes: 5 });
    expect(JSON.parse(last!.toState!)).toEqual({ review_alert_minutes: 9 });
    expect((await settings.update({ pauseWall: false }, staffId)).reviewAlertMinutes).toBe(9);
  });

  it("refuses a wait out of range, in the function and in the column", async () => {
    await expect(
      db.query("select * from public.ftl_settings_set_review_alert_minutes($1,$2)", [0, uuid()]),
    ).rejects.toThrow(/1\.\.120/);
    await expect(
      owner.query("update public.event_settings set review_alert_minutes = 500 where id = 1"),
    ).rejects.toThrow(/check/);
  });

  it("only the server may set the wait", async () => {
    await expect(
      anon.query("select * from public.ftl_settings_set_review_alert_minutes($1,$2)", [5, uuid()]),
    ).rejects.toThrow(/permission denied/);
  });

  async function photoId() {
    const id = uuid();
    await owner.query(
      `insert into public.photos (id, session_id, frame_id, mime, bytes, object_path, token_hash,
         token_expires_at, retention_expires_at)
       values ($1, $2, 'film4-cream', 'image/jpeg', 1, $3, $4, now() + interval '1 day', now() + interval '1 day')`,
      [id, uuid(), `p/${id}.jpg`, createHash("sha256").update(id).digest("hex")],
    );
    return id;
  }
  const claim = (id: string, expected: string | null, at: string) =>
    db
      .query("select public.ftl_review_alert_claim($1,$2,$3) as ok", [id, expected, at])
      .then((r) => r.rows[0].ok as boolean);

  it("review alerts: one sender per photo, compare-and-set on the last attempt", async () => {
    const id = await photoId();
    const t1 = "2026-12-05T10:00:00.000Z";
    const t2 = "2026-12-05T10:05:00.000Z";
    const both = await Promise.all([claim(id, null, t1), claim(id, null, t1)]);
    expect(both.sort()).toEqual([false, true]);
    // A stale expectation loses; the right one wins once.
    expect(await claim(id, t2, t2)).toBe(false);
    expect(await claim(id, t1, t2)).toBe(true);
    expect(await claim(id, t1, t2)).toBe(false);

    await db.query("select public.ftl_review_alert_record($1,true,null,$2)", [id, t2]);
    await db.query("select public.ftl_review_alert_record($1,false,'http_403',$2)", [
      id,
      "2026-12-05T10:06:00.000Z",
    ]);
    const { rows } = await db.query("select * from public.review_alerts where photo_id = $1", [id]);
    expect(rows[0]).toMatchObject({ sends: 1, last_error_code: "http_403" });
    expect(new Date(rows[0].first_sent_at).toISOString()).toBe(t2);
    // Codes only: anything that looks like a message is refused by the column check.
    await expect(
      db.query("select public.ftl_review_alert_record($1,false,$2,now())", [id, "Bad Request: x"]),
    ).rejects.toThrow(/check/);
  });

  it("review alerts: nothing for anon; the record goes with its photo", async () => {
    await expect(anon.query("select * from public.review_alerts")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      anon.query("select public.ftl_review_alert_claim($1,null,now())", [uuid()]),
    ).rejects.toThrow(/permission denied/);
    const id = await photoId();
    await claim(id, null, new Date().toISOString());
    await owner.query("delete from public.photos where id = $1", [id]);
    const { rows } = await db.query("select 1 from public.review_alerts where photo_id = $1", [id]);
    expect(rows).toHaveLength(0);
  });
});
