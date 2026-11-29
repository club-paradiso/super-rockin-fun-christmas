// @vitest-environment node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_WALL_ROTATION } from "@/lib/wall/rotation-settings";
import { uuid } from "../helpers/images";
import { createPgAiBackend } from "../helpers/pg-backend";

/**
 * The two 2026-11-29 migrations on a real Postgres: the wall's priority setting (its function,
 * its audit row, its grants, a damaged stored value) and the review-alert record (one sender per
 * photo, success and failure recorded, nothing for anon). Skipped when no URL is set
 * (docs/SUPABASE.md says how to run it on any Postgres). The app runs as `service_role`.
 */
const DB_URL = process.env.FTL_TEST_PG_URL || process.env.SUPABASE_TEST_DB_URL;
const dir = path.resolve(import.meta.dirname, "../../supabase/migrations");
const ROTATION = path.join(dir, "20261129090000_wall_rotation.sql");
const ALERTS = path.join(dir, "20261129091000_review_alerts.sql");

describe.skipIf(!DB_URL)("wall rotation + review alerts SQL (integration)", () => {
  let db: pg.Pool;
  let owner: pg.Pool;
  let anon: pg.Pool;
  beforeAll(() => {
    db = new pg.Pool({ connectionString: DB_URL, max: 2, options: "-c role=service_role" });
    owner = new pg.Pool({ connectionString: DB_URL, max: 1 });
    anon = new pg.Pool({ connectionString: DB_URL, max: 1, options: "-c role=anon" });
  });
  afterAll(async () => {
    await owner?.query("update public.event_settings set wall_rotation = null where id = 1");
    await Promise.all([db?.end(), owner?.end(), anon?.end()]);
  });

  it("both migrations apply again; with nothing stored the rules are the defaults", async () => {
    await owner.query("update public.event_settings set wall_rotation = null where id = 1");
    for (const f of [ROTATION, ALERTS, ROTATION, ALERTS])
      await owner.query(await readFile(f, "utf8"));
    const { settings } = createPgAiBackend(db);
    const s = await settings.get();
    expect(s.wallRotation).toEqual(DEFAULT_WALL_ROTATION);
    expect(s.wallRotationProblem).toBeNull();
  });

  it("stores the rules and writes the audit row in the same call; other settings leave them", async () => {
    const { settings, audit } = createPgAiBackend(db);
    const staffId = uuid();
    const next = { ...DEFAULT_WALL_ROTATION, todayRatio: 40, recencyHalfLifeDays: 1.5 };
    expect((await settings.update({ wallRotation: next }, staffId)).wallRotation).toEqual(next);
    const [last] = await audit.list({ subjectType: "settings", limit: 1 });
    expect(last).toMatchObject({ action: "update_settings", actorId: staffId });
    expect(JSON.parse(last!.fromState!)).toEqual({ wall_rotation: null });
    expect(JSON.parse(last!.toState!)).toEqual({ wall_rotation: next });
    expect((await settings.update({ pauseWall: false }, staffId)).wallRotation).toEqual(next);
  });

  it("a damaged stored value reads as the defaults and says so", async () => {
    await owner.query(
      `update public.event_settings set wall_rotation = '{"todayRatio": "lots"}' where id = 1`,
    );
    const s = await createPgAiBackend(db).settings.get();
    expect(s.wallRotation).toEqual(DEFAULT_WALL_ROTATION);
    expect(s.wallRotationProblem).toBe("stored_value_invalid");
    await expect(
      owner.query(`update public.event_settings set wall_rotation = '[1]' where id = 1`),
    ).rejects.toThrow(/check/);
  });

  it("only the server may set the rules", async () => {
    await expect(
      anon.query("select * from public.ftl_settings_set_wall_rotation($1,$2)", ["{}", uuid()]),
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
