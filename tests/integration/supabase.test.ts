// @vitest-environment node
import { newKioskRow } from "@/lib/storage/rows";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PhotoService } from "@/lib/storage/photo-service";
import { createSupabaseBackend } from "@/lib/storage/supabase-backend";
import type { StorageBackend } from "@/lib/storage/types";
import { JPEG, uuid } from "../helpers/images";
import { alertContract } from "../helpers/alert-contract";
import { aiReviewContract } from "../helpers/ai-contract";
import { opsContract } from "../helpers/ops-contract";
import { photoServiceContract } from "../helpers/photo-contract";

/**
 * Real Supabase (local stack via `npm run test:supabase`, or CI). Skipped when not configured.
 * Proves the adapter, the migration, RLS and the private bucket — not just mocks.
 */
const URL_ = process.env.SUPABASE_TEST_URL;
const SERVICE = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const ANON = process.env.SUPABASE_TEST_ANON_KEY;
const DB_URL = process.env.SUPABASE_TEST_DB_URL;
const enabled = !!(URL_ && SERVICE && ANON && DB_URL);

describe.skipIf(!enabled)("Supabase backend (integration)", () => {
  let backend: StorageBackend;
  const kioskA = uuid();
  const kioskB = uuid();

  beforeAll(async () => {
    backend = createSupabaseBackend({ url: URL_!, serviceRoleKey: SERVICE!, bucket: "photos" });
    for (const id of [kioskA, kioskB]) {
      await backend.kiosks.insert(newKioskRow(id, "integration", "secret"));
    }
  });

  photoServiceContract("supabase", async () => ({
    backend,
    kioskId: kioskA,
    otherKioskId: kioskB,
  }));

  const service = () => createClient(URL_!, SERVICE!, { auth: { persistSession: false } });
  const newAuthUser = async () => {
    const email = `staff-${uuid()}@example.org`;
    const { data, error } = await service().auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    return { id: data.user.id, email };
  };
  opsContract("supabase", async () => ({
    backend,
    staffId: (await newAuthUser()).id,
    newUser: newAuthUser,
    objectExists: async (path) => !(await service().storage.from("photos").download(path)).error,
  }));

  // The AI review queue (D95) through the real adapter: PostgREST, the SQL functions, the grants.
  aiReviewContract("supabase", async () => ({ backend, staffId: (await newAuthUser()).id }));

  // The wall's priority rules and the review-alert record (2026-11-29) through the real adapter.
  alertContract("supabase", async () => ({ backend, staffId: (await newAuthUser()).id }));

  it("persists cloud show-now requests, audits them, acknowledges display reports and cancels hidden photos", async () => {
    const staffId = (await newAuthUser()).id;
    const svc = new PhotoService(backend, { linkTtlHours: 72, retentionDays: 30 });
    const { token } = await svc.put({
      sessionId: uuid(),
      kioskId: kioskA,
      frameId: "starlight-strip",
      mime: "image/jpeg",
      data: JPEG,
    });
    const resolved = await svc.resolve(token);
    if (!resolved.ok) throw new Error("store failed");
    const id = resolved.row.id;
    expect(await backend.wall.requestShowNow(id, staffId)).toBeNull();
    expect((await svc.setWallConsent(token, true, kioskA)).ok).toBe(true);
    expect((await svc.moderate(id, "approve", staffId, null)).ok).toBe(true);
    const request = await backend.wall.requestShowNow(id, staffId);
    expect(request).toMatchObject({ photoId: id, requestedBy: staffId });
    expect(request).toMatchObject({ effect: null, askedAt: request!.requestedAt });
    // Asked again with an entrance (D133): same place in the queue, new time and effect.
    const again = await backend.wall.requestShowNow(id, staffId, "wipe");
    expect(again).toMatchObject({ requestedAt: request!.requestedAt, effect: "wipe" });
    expect(Date.parse(again!.askedAt)).toBeGreaterThan(Date.parse(request!.askedAt));
    const fresh = createSupabaseBackend({ url: URL_!, serviceRoleKey: SERVICE!, bucket: "photos" });
    expect(await fresh.wall.showNowQueue()).toContainEqual(again);
    expect(
      (await fresh.audit.list({ subjectType: "photo", subjectId: id, limit: 1 }))[0],
    ).toMatchObject({ action: "wall_show_now", details: { effect: "wipe" } });
    expect(
      (await fresh.audit.list({ subjectType: "photo", subjectId: id, limit: 1 }))[0],
    ).toMatchObject({ action: "wall_show_now", actorId: staffId });
    await fresh.wall.report({
      shown: [],
      onWall: [id],
      at: new Date(Date.now() + 1000).toISOString(),
    });
    expect((await backend.wall.showNowQueue()).some((r) => r.photoId === id)).toBe(false);
    // Fulfilled, and still among the recent askings for the public wall (D133).
    const recent = await backend.wall.recentShowNow(new Date(Date.now() - 60_000).toISOString());
    expect(recent.find((r) => r.photoId === id)).toMatchObject({ effect: "wipe" });
    expect(recent.find((r) => r.photoId === id)?.doneAt).not.toBeNull();
    expect(await backend.wall.requestShowNow(id, staffId)).toMatchObject({ doneAt: null });
    expect((await svc.moderate(id, "hide", staffId, null)).ok).toBe(true);
    expect((await backend.wall.showNowQueue()).some((r) => r.photoId === id)).toBe(false);
    expect(await backend.wall.requestShowNow(id, staffId)).toBeNull();
  });

  describe("kiosk registry", () => {
    it("revokes and reports unknown kiosks", async () => {
      const id = uuid();
      await backend.kiosks.insert(newKioskRow(id, "revoke me", "secret"));
      expect(await backend.kiosks.revoke(id, new Date().toISOString())).toBe(true);
      expect((await backend.kiosks.get(id))!.revokedAt).not.toBeNull();
      expect(await backend.kiosks.revoke(uuid(), new Date().toISOString())).toBe(false);
    });
  });

  describe("least privilege (anon key in a browser cannot reach photos)", () => {
    let objectPath: string;
    let anon: ReturnType<typeof createClient>;

    beforeAll(async () => {
      const svc = new PhotoService(backend, { linkTtlHours: 72, retentionDays: 30 });
      await svc.put({
        sessionId: uuid(),
        kioskId: kioskA,
        frameId: "starlight-strip",
        mime: "image/jpeg",
        data: JPEG,
      });
      const service = createClient(URL_!, SERVICE!, { auth: { persistSession: false } });
      const { data } = await service.from("photos").select("object_path").limit(1).single();
      objectPath = (data as { object_path: string }).object_path;
      anon = createClient(URL_!, ANON!, { auth: { persistSession: false } });
    });

    it("bucket is private", async () => {
      const service = createClient(URL_!, SERVICE!, { auth: { persistSession: false } });
      const { data } = await service.storage.getBucket("photos");
      expect(data!.public).toBe(false);
      const publicUrl = `${URL_}/storage/v1/object/public/photos/${objectPath}`;
      expect((await fetch(publicUrl)).ok).toBe(false);
    });

    it("anon cannot read, write or list photos rows", async () => {
      const read = await anon.from("photos").select("*");
      expect(read.error ?? (read.data as unknown[]).length === 0).toBeTruthy();
      expect(read.data ?? []).toEqual([]);
      const write = await anon.from("photos").insert({ id: uuid() } as never);
      expect(write.error).not.toBeNull();
      const kiosks = await anon.from("kiosks").select("*");
      expect(kiosks.data ?? []).toEqual([]);
    });

    it("anon cannot download, sign, list or upload objects", async () => {
      expect((await anon.storage.from("photos").download(objectPath)).error).not.toBeNull();
      expect(
        (await anon.storage.from("photos").createSignedUrl(objectPath, 60)).error,
      ).not.toBeNull();
      const list = await anon.storage.from("photos").list(objectPath.split("/")[0]);
      expect(list.data ?? []).toEqual([]);
      expect(
        (
          await anon.storage
            .from("photos")
            .upload(`x/${uuid()}.jpg`, JPEG, { contentType: "image/jpeg" })
        ).error,
      ).not.toBeNull();
    });
  });

  describe("schema constraints (direct SQL)", () => {
    let client: pg.Client;
    beforeAll(async () => {
      client = new pg.Client({ connectionString: DB_URL });
      await client.connect();
    });
    afterAll(() => client.end());

    const insert = (over: Record<string, unknown> = {}) => {
      const row = {
        id: uuid(),
        session_id: uuid(),
        frame_id: "starlight-strip",
        mime: "image/jpeg",
        bytes: 10,
        object_path: `t/${uuid()}.jpg`,
        token_hash: "a"
          .repeat(64)
          .replace(/a/g, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]!),
        token_expires_at: "2026-12-27T00:00:00Z",
        retention_expires_at: "2027-01-23T00:00:00Z",
        ...over,
      };
      const cols = Object.keys(row);
      return client.query(
        `insert into public.photos (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
        Object.values(row),
      );
    };

    it("defaults moderation to NONE and consent to false", async () => {
      const session = uuid();
      await insert({ session_id: session });
      const { rows } = await client.query(
        "select moderation_status, wall_consent from photos where session_id=$1",
        [session],
      );
      expect(rows[0]).toEqual({ moderation_status: "NONE", wall_consent: false });
    });

    it.each([
      [
        "duplicate session",
        async (s: string) => (await insert({ session_id: s }), { session_id: s }),
      ],
      ["bad token hash", async () => ({ token_hash: "not-a-hash" })],
      [
        "retention before link expiry",
        async () => ({ retention_expires_at: "2026-01-01T00:00:00Z" }),
      ],
      ["approved without consent", async () => ({ moderation_status: "APPROVED" })],
      ["path traversal", async () => ({ object_path: "../etc/passwd" })],
      ["oversized", async () => ({ bytes: 5_000_000 })],
    ])("rejects %s", async (_, makeOver) => {
      const over = await makeOver(uuid());
      await expect(insert(over)).rejects.toThrow();
    });

    const PRIVATE_TABLES = [
      "photos",
      "kiosks",
      "staff_members",
      "audit_events",
      "kiosk_enrollment_codes",
      "event_settings",
      "retention_runs",
      "wall_eligible_photos",
      "wall_show_now_queue",
      "ai_usage",
    ];

    it.each(["anon", "authenticated"])(
      "%s role has no access to any FOLLOW THE LIGHTS table",
      async (role) => {
        for (const table of PRIVATE_TABLES) {
          await client.query("begin");
          try {
            await client.query(`set local role ${role}`);
            await expect(client.query(`select 1 from public.${table} limit 1`)).rejects.toThrow(
              /permission denied/,
            );
          } finally {
            await client.query("rollback");
          }
        }
      },
    );

    it.each(["anon", "authenticated"])(
      "%s role cannot call the audited mutation functions",
      async (role) => {
        await client.query("begin");
        try {
          await client.query(`set local role ${role}`);
          await expect(
            client.query(
              "select public.ftl_settings_update(true, null, null, null, false, null, null, null, gen_random_uuid())",
            ),
          ).rejects.toThrow(/permission denied/);
        } finally {
          await client.query("rollback");
        }
      },
    );

    // D85/D86 and D95 rollouts: a migration is applied before the code that needs it is deployed,
    // so every signature that running code may still call is kept, as a plain SQL wrapper that
    // only forwards. One implementation of each rule; every signature closed to anon and
    // authenticated. A follow-up migration drops the wrappers after the event
    // (docs/DEPLOYMENT.md 10). ftl_settings_update has two: the 9-argument one from before
    // D85/D86 and the 11-argument one from before D95.
    it.each([
      ["ftl_settings_update", /p_moderation_mode text/, 2],
      ["ftl_photo_transition", /p_wall_consent boolean, p_wall_public boolean/, 1],
    ] as const)(
      "%s: one implementation plus its legacy wrappers, all closed to anon and authenticated",
      async (name, newArgs, wrappers) => {
        const { rows } = await client.query(
          "select pg_get_function_identity_arguments(p.oid) as args, l.lanname as lang, " +
            "p.prosrc as src, " +
            "has_function_privilege('anon', p.oid, 'execute') as anon, " +
            "has_function_privilege('authenticated', p.oid, 'execute') as authed, " +
            "has_function_privilege('service_role', p.oid, 'execute') as service " +
            "from pg_proc p join pg_namespace n on n.oid = p.pronamespace " +
            "join pg_language l on l.oid = p.prolang " +
            "where n.nspname = 'public' and p.proname = $1",
          [name],
        );
        expect(rows).toHaveLength(1 + wrappers);
        for (const r of rows) expect([r.anon, r.authed, r.service]).toEqual([false, false, true]);
        const current = rows.filter((r) => newArgs.test(r.args));
        const legacy = rows.filter((r) => !newArgs.test(r.args));
        expect(current).toHaveLength(1);
        expect(legacy).toHaveLength(wrappers);
        // The rule lives in exactly one place: a wrapper only forwards.
        expect(current[0].lang).toBe("plpgsql");
        for (const wrapper of legacy) {
          expect(wrapper.lang).toBe("sql");
          expect(wrapper.src).toContain(`public.${name}(`);
          expect(wrapper.src).not.toMatch(/\b(update|insert|delete)\b/i);
        }
      },
    );

    it("anon and authenticated cannot call the new signatures either", async () => {
      for (const role of ["anon", "authenticated"]) {
        await client.query("begin");
        try {
          await client.query(`set local role ${role}`);
          await expect(
            client.query(
              "select public.ftl_settings_update(true, null, null, null, false, null, null, null, true, null, gen_random_uuid())",
            ),
          ).rejects.toThrow(/permission denied/);
          await client.query("rollback");
          await client.query("begin");
          await client.query(`set local role ${role}`);
          // D95: the signature that can switch the event to automatic approval.
          await expect(
            client.query(
              "select public.ftl_settings_update(null, null, null, null, false, null, null, null, null, null, 'auto', gen_random_uuid())",
            ),
          ).rejects.toThrow(/permission denied/);
        } finally {
          await client.query("rollback");
        }
        await client.query("begin");
        try {
          await client.query(`set local role ${role}`);
          await expect(
            client.query(
              "select public.ftl_photo_transition(gen_random_uuid(), 'NONE', 'PENDING', true, true, null, 'kiosk', null, 'guest_consent_yes', null)",
            ),
          ).rejects.toThrow(/permission denied/);
          await expect(client.query("select id from public.wall_public_photos")).rejects.toThrow();
        } finally {
          await client.query("rollback");
        }
      }
    });

    it("a photo cannot be public without wall consent (database constraint)", async () => {
      await client.query("begin");
      try {
        await expect(
          client.query(
            "insert into public.photos (id, session_id, frame_id, mime, bytes, object_path, token_hash, " +
              "token_expires_at, retention_expires_at, wall_consent, wall_public) values " +
              "(gen_random_uuid(), gen_random_uuid(), 'navy-strip', 'image/jpeg', 10, " +
              "'2026-11/' || gen_random_uuid() || '.jpg', repeat('c', 64), now() + interval '1 day', " +
              "now() + interval '30 days', false, true)",
          ),
        ).rejects.toThrow(/photos_wall_public_needs_consent/);
      } finally {
        await client.query("rollback");
      }
    });

    it("audit_events is append-only, even for the database owner", async () => {
      const { rows } = await client.query("select id from public.audit_events limit 1");
      expect(rows.length).toBe(1);
      await expect(
        client.query("update public.audit_events set note = 'x' where id = $1", [rows[0].id]),
      ).rejects.toThrow(/append-only/);
      await expect(
        client.query("delete from public.audit_events where id = $1", [rows[0].id]),
      ).rejects.toThrow(/append-only/);
    });

    it("DELETED is terminal at the database level", async () => {
      const session = uuid();
      await insert({ session_id: session });
      await client.query(
        "update public.photos set moderation_status = 'DELETED', deleted_at = now() where session_id = $1",
        [session],
      );
      await expect(
        client.query(
          "update public.photos set moderation_status = 'PENDING' where session_id = $1",
          [session],
        ),
      ).rejects.toThrow(/terminal/);
    });

    it("migrations are re-runnable", async () => {
      const fs = await import("node:fs/promises");
      for (const file of (await fs.readdir("supabase/migrations")).sort()) {
        const sql = await fs.readFile(`supabase/migrations/${file}`, "utf8");
        await expect(client.query(sql)).resolves.toBeDefined();
      }
    });
  });
});
