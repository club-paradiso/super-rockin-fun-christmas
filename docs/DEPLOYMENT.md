# Deployment (Vercel + Supabase)

Reference deployment: Next.js on Vercel, Supabase Postgres plus a private Storage bucket. The
Next.js server is the only thing that talks to Supabase.

## 1. Supabase

1. Create a project (region `ap-northeast-2` / Seoul is closest to the venue).
2. Apply the migrations from your machine:
   ```bash
   npx supabase login
   npx supabase link --project-ref <ref>
   npx supabase db push
   ```
3. Check in the dashboard: Storage → `photos` is **not public**; Table editor → `photos` and
   `kiosks` show "RLS enabled".
4. Copy the **Project URL**, the **service_role** key and the **anon** key (Settings → API).
   All three go only into server-side env vars.
5. Auth settings (Authentication → Providers / Templates), to match `supabase/config.toml`:
   - **disable new user signups**;
   - Email provider on, OTP length 6, expiry 600 s;
   - "Magic Link" email template: subject `FOLLOW THE LIGHTS 스태프 로그인 코드`, body from
     `supabase/templates/staff-login.html` (it must contain `{{ .Token }}`);
   - configure **custom SMTP** first. Supabase's built-in mailer is rate-limited, only mails
     members of the Supabase organization, and the dashboard will not let you edit the email
     templates until custom SMTP is on. Without the template above the email carries a link instead
     of the 6-digit code, and staff cannot log in. A Gmail account with an app password works
     (`smtp.gmail.com`, port 465).
     (`npx supabase config push` can apply the `[auth]` section from `config.toml`.)
6. First staff member: `SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npm run staff:add -- lead@example.org "책임자"`.

## 2. Vercel

1. Import the GitHub repo into Vercel. The framework preset is Next.js and needs no build
   overrides.
2. Environment variables (Production, and Preview if you test previews). Use
   `openssl rand -base64 48` for the secrets:

| name                        | value                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUBLIC_BASE_URL`           | `https://<your-domain-or-project>.vercel.app` — the exact origin phones will open                                                                      |
| `PHOTO_STORE`               | `supabase`                                                                                                                                             |
| `SUPABASE_URL`              | `https://<ref>.supabase.co`                                                                                                                            |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (**Sensitive**)                                                                                                                       |
| `KIOSK_SESSION_SECRET`      | ≥ 32 random chars (**Sensitive**)                                                                                                                      |
| `KIOSK_ENROLL_SECRET`       | the one shared password: enrolls booths **and opens /admin** (D84). ≥ 12 chars (use 20+ random), different from session secret (**Sensitive**)         |
| `ADMIN_SESSION_HOURS`       | `12` (optional): how long an /admin password session lasts                                                                                             |
| `WALL_HOSTS`                | the wall address(es), comma-separated, read at build time (section 8 / 10)                                                                             |
| `CRON_SECRET`               | ≥ 32 random chars (**Sensitive**). Vercel Cron sends it automatically                                                                                  |
| `HUB_SYNC_SECRET`           | ≥ 32 random chars, different from all of the above (**Sensitive**). Only with a hub                                                                    |
| `PHOTO_LINK_TTL_HOURS`      | `72` (optional)                                                                                                                                        |
| `PHOTO_RETENTION_DAYS`      | `30` (optional)                                                                                                                                        |
| `NEXT_PUBLIC_CAMERA_MODE`   | `browser`                                                                                                                                              |
| `REMOTE_CAMERA_ICE_SERVERS` | (optional) JSON array of STUN/TURN servers for Remote Camera, e.g. a TURN fallback; default is free STUN. A wrong value is ignored and shown in /admin |
| `SHALOM_MODE`               | (optional) `event` (default) or `public`: closes the event, `/` and `/kiosk` go to `/booth` (D155, order and rollback in `docs/LOCAL_BOOTH.md`)        |
| `REMOTE_CAMERA_DISABLED`    | (optional) `1` = every Remote Camera route answers 404 (rollback switch)                                                                               |

Preview deployments get a different URL per deploy. Set `PUBLIC_BASE_URL` (Preview scope) to
the preview URL you are testing, or use a stable preview alias. Production refuses to start
serving uploads with a missing, `http://` or private-network `PUBLIC_BASE_URL`. 3. Deploy. In the runtime logs, the first request shows `{"event":"config_ok",…}`, or
`config_invalid` with the exact problem. 4. Retention: `vercel.json` schedules `GET /api/cron/retention` daily at 18:17 UTC (03:17 KST). It also schedules `/api/cron/people-count` at 03:00 and 13:00 UTC (12:00 and 22:00 KST, 촬영 인원 D150); on Hobby a cron starts somewhere within that hour, and the route calls itself again until no photo is left.
Check Settings → Cron Jobs. To run it manually:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<origin>/api/cron/retention
```

Limits to know: Vercel functions accept ≤ 4.5 MB request bodies, which is why the upload cap is
4 MB (a four-cut JPEG is about 0.3–1.5 MB). On the Hobby plan, cron runs at most once a day.

## 3. Enroll the kiosk (operator password first)

The default kiosk setup supports two enrollment methods. **An operator-selected shared password is
the primary path when configured; one-time staff-issued codes remain the fallback.** This is kiosk
device enrollment only, **not** staff authentication or permission to approve photos for the wall.

1. In Vercel → `follow-the-lights` → Settings → Environment Variables, create
   `KIOSK_ENROLL_SECRET` for **Production** as an encrypted/sensitive server-side value.
   The operator chooses the value; **there is no minimum length enforced by the server**.
   Prefer a unique, hard-to-guess passphrase and do not reuse a staff PIN, event password,
   or `KIOSK_SESSION_SECRET`. Short numeric codes are easier to guess over the internet.
   Do not put it in source code, QR codes, screenshots, or public documentation.
2. Redeploy **Production** after saving the environment variable. Merely editing the variable
   does not retroactively update existing deployments.
3. On the iPad in Safari, open `https://follow-the-lights.vercel.app/kiosk/enroll`,
   enter a descriptive **기기 이름** and **등록 비밀번호**, then select **비밀번호로 등록**.
   A successful registration issues a Secure, HttpOnly, SameSite=Lax session cookie and
   forwards the device to `/kiosk`. The kiosk row is persisted and remains revocable.
4. For a wall display use `/kiosk/enroll?next=wall` on the wall browser.
5. One-time fallback: staff can still open `/admin` → 키오스크 → generate a single-use
   enrollment code (valid 15 minutes); type it in the separate code form.

The password is server-validated, rate-limited, and never sent to public JavaScript.
**Changing the shared password prevents new enrollments with the old password but does not
revoke previously enrolled devices.** Revoke compromised devices individually in admin.
The production setting is intentionally absent until an operator explicitly chooses it;
without it, only one-time-code registration is offered. This does not bypass SMTP/OTP
requirements for staff login, or certify physical camera and QR behavior.

## 4. REAL-PHONE CELLULAR TEST (the Phase 2 gate)

Playwright cannot prove this. A person with a phone must do it:

1. On the kiosk, take a four-cut photo and press **휴대폰으로 받기**. The QR appears.
2. On a phone, **turn Wi-Fi OFF** so it uses cellular data.
3. Scan the QR with the default camera app.
4. `/p/<token>` opens on the public domain (not localhost, not a 192.168 address).
5. The image loads.
6. **사진 저장하기**:
   - iPhone Safari: the share sheet opens, then **이미지 저장** puts it in Photos. Also try
     long-press → 사진 앱에 저장.
   - Android Chrome: the share sheet or a download, saved to Gallery or Downloads.
7. Repeat with a QR scan inside KakaoTalk or the Naver app (in-app browsers), since many guests
   will use those.
8. Answer **아니요** on the kiosk and confirm the phone link still works. Answer **네** on another
   session and confirm the row shows `moderation_status = PENDING`.

Record the device models, OS versions and results in the PR. Until this is done, the status is
`REAL_PHONE_CELLULAR_TEST: NOT VERIFIED`.

## Connecting the on-site hub (QR copy, D57)

The hub (`FTL_ROLE=hub` on the booth laptop) sends each photo's copy to this deployment and shows
the link it gets back. Set the same `HUB_SYNC_SECRET` on both sides, and on the hub:

```bash
CLOUD_BASE_URL=https://<your-domain-or-project>.vercel.app   # origin only
HUB_SYNC_SECRET=<same value as on Vercel>
CLOUD_SYNC_TIMEOUT_MS=8000                                    # optional
```

The hub console prints `config_ok` with `cloud: <origin>` at start. A wrong secret shows on the
hub overview as "QR 대기 N건 · 마지막 오류: cloud 401"; the photos wait on the hub and go out once
the secret is fixed. With a hub, the cloud keeps only copies, so its `PHOTO_RETENTION_DAYS` can be
as short as the link lifetime (the plan proposes a 24 h link; the final values wait for the
church's privacy decision, see `docs/STATUS.md`).

`HUB_TO_CLOUD_OVER_REAL_INTERNET: NOT VERIFIED` (tested with two local servers only).

## Self-hosted alternative (Path A on one PC)

`PHOTO_STORE=local` stores photos on the kiosk PC's disk. Phones can only reach it if that PC is
published at a public https origin (for example a tunnel). The server refuses private-network
`PUBLIC_BASE_URL` values in production. Vercel + Supabase is the supported path.

## 5. REAL STAFF DEVICE TEST (the Phase 3 gate)

Before the event, a person must do this on the actual staff phone or tablet:

- log in with an emailed code;
- approve, reject and delete a photo from a real kiosk;
- use QR 다시 보여주기 and scan the new QR on a phone (old QR must fail);
- toggle PAUSE SUBMISSIONS and confirm the kiosk skips the wall question while QR still works;
- revoke and re-enroll a kiosk with a one-time code.

Until then: `REAL_STAFF_DEVICE_TEST: NOT VERIFIED`.

## 6. The wall display

Opening the wall address is enough to show the wall (D86): no code, no enrollment. Whether that
screen is sent photos is the **공개 미디어월** switch in `/admin → 설정` (off by default; see
docs/ADMIN.md). Enroll the venue screen as below when it should show **every** approved photo
(including photos agreed to for the venue only) and report its status to staff:

1. In `/admin → 키오스크`, create a one-time code labelled e.g. `미디어월`.
2. On the wall PC or TV browser, open `https://<PUBLIC_BASE_URL>/kiosk/enroll?next=wall` and type
   the code. The browser goes to `/wall`.
3. Make the browser full screen and turn off sleep and screen savers. The wall shows up in the
   kiosk list and reports in every 45 s.

## 7. REAL WALL DISPLAY TEST (the Phase 4 gate)

Before the event, a person must do this on the actual wall screen at the venue:

- open the wall address in a browser that was never enrolled: the wall appears at once, in the
  background chosen in 설정 → 미디어월 배경, with the wordmark readable from where guests stand;
- change the background in 설정: the screen follows within about 5 s;
- with 공개 미디어월 off, that browser shows no photos; turn it on, take a photo, answer **네** on
  the consent screen that now carries the public-wall line, approve it: it appears;
- with nothing approved, the wall shows the empty scene with its paper note;
- take a photo, answer **네**, approve it in /admin: it appears within about 20 s;
- hide it: it leaves within 10 s; unhide: it comes back; delete another: it never appears again;
- toggle PAUSE WALL (photos leave, village stays) and SHOW HOLDING SCREEN (holding message);
- pull the network cable or turn Wi-Fi off: the wall keeps going for about 2 minutes, then shows
  only the village; it recovers on its own when the network returns;
- check readability and brightness from where guests stand, and leave it running for an hour.

Until then: `REAL_WALL_DISPLAY_TEST: NOT VERIFIED`.

## 8. Dedicated media-wall address (D68)

Same deployment, a second hostname (`docs/MEDIA_WALL_ARCHITECTURE.md`).

Done 2026-11-08 (approved by the owner): steps 1 and 2 below, via the Vercel API.
`follow-the-lights-wall.vercel.app` was free and is verified on project `follow-the-lights`;
`WALL_HOSTS` is set for Production (like every other variable here; preview deployments have none).
Step 3 happens when this code is merged to `main` (production redeploys); until then the wall
address serves the current app unchanged. Step 4 is not verified yet.

1. Vercel → project `follow-the-lights` → Settings → Domains → add `follow-the-lights-wall.vercel.app`
   (or another free `*.vercel.app` name if that one is taken; no cost).
2. Environment Variables → `WALL_HOSTS=follow-the-lights-wall.vercel.app` (Production and Preview).
   `PUBLIC_BASE_URL` stays the booth address: wall-host pages for staff and guests redirect there.
3. Redeploy (`WALL_HOSTS` is read at build time).
4. Check: `/` on the wall address shows the wall itself (no enrollment, D86); `/admin` there
   redirects to the booth address. A venue screen that should show every approved photo is
   enrolled at `https://<wall address>/kiosk/enroll?next=wall`.

Rollback: remove `WALL_HOSTS` and redeploy (the domain can stay; it then serves the normal app).

## 9. Phone uploads (D66)

No new env vars. The phone page lives on `PUBLIC_BASE_URL` (`/m/…`). With a hub, the cloud needs
`HUB_SYNC_SECRET` (already required for the QR copy) and the hub pulls phone photos every 15 s.
Preview Supabase (`follow-the-lights-preview`): applied 2026-11-08 (approved), before any deploy;
checked afterwards: column default `standard`, both settings functions present, neither executable
by anon or authenticated.

Schema: migration `20261108090000_v2_kiosk_mode.sql` (easy-mode default only; phone photos need no
schema change; the easy mode itself was removed in D89, the column stays until a later migration drops it). Apply it **before** deploying this code. It adds the 9-argument settings function
and keeps the 8-argument one, so the code still running keeps working (emergency switches
included) until the new code is live. After the 2.0 deploy, `20261109090000_v2_drop_old_settings_fn.sql`
drops the 8-argument function (written only after #29/#30 were live and the deployed addresses
were checked, 2026-11-08).

## 10. STUDIO SHALOM addresses (D87) and this release (D84–D86)

Since 2026-11-14 `studio-shalom.vercel.app` (booth, admin) and `studio-shalom-wall.vercel.app`
(wall) serve production; `follow-the-lights.vercel.app` and `follow-the-lights-wall.vercel.app`
stay attached and keep working.

**Done 2026-11-14: steps 1–3.** The merge (03:57 UTC) came before the migration (03:59 UTC,
applied to Supabase project `follow-the-lights-preview`), so for about two minutes production
could not upload, record consent, moderate or change settings; no photo was taken in that time.
Checked afterwards over HTTP on the old addresses: the password form on `/admin/login`, the wall
opening without enrollment in the 평화의 벽 background, 401 for cookieless staff and report calls.
**Done 2026-11-14 04:07–04:17 UTC: most of step 3's check**, by the development session on the old
addresses with a mock camera: enroll (one-time code) → six shots → consent → real QR → guest page,
image and video → approve → the photo on the public wall and on the enrolled display → delete →
every link 404 (`docs/STATUS.md`, "운영 점검"). 공개 미디어월 was switched **on** in that check and
left on. Still for a person: sign in at `/admin` with the real password once and press the
moderation and background buttons there (the session does not know the password and used the
audited database functions instead).
**Done 2026-11-14: steps 4–6.** The owner attached both names, changed the two variables and
redeployed; the session then checked both new addresses, the redirects from the wall address, a
booth run whose QR starts with `https://studio-shalom.vercel.app/p/`, the same token on the old
address, and that both old addresses still work (`docs/STATUS.md`, "새 주소 점검").
**Not done: steps 7–9** (re-enroll each booth tablet on the new address, the hub's
`CLOUD_BASE_URL`, the follow-up migration).

Do these **in this order**. Each step leaves the site working.

1. **Database first.** Apply `supabase/migrations/20261113120000_public_wall_and_themes.sql` to
   the production Supabase project (`npx supabase db push`, or paste it in the SQL editor). The
   code that is running today keeps working afterwards (the old function signatures stay as
   wrappers). The new code does **not** work without it: consent, moderation and settings would
   fail.
2. **Check the password.** `KIOSK_ENROLL_SECRET` must be set and at least 12 characters, or the
   /admin password login is off (the login page then says so and offers the email code).
3. **Merge and let production deploy.** Then check, on the _old_ addresses:
   `/admin` → 관리자 로그인 → the enrollment password opens the panel as 공용 관리자;
   `https://follow-the-lights-wall.vercel.app/` → the wall, in the 평화의 벽 background, with no
   enrollment notice and no photos (공개 미디어월 is off).
4. **Add the names.** Vercel → project `follow-the-lights` → Settings → Domains → add
   `studio-shalom.vercel.app` and `studio-shalom-wall.vercel.app` (both to Production). Keep the
   two old names attached.
5. **Point the app at them.** Environment Variables (Production):
   `PUBLIC_BASE_URL=https://studio-shalom.vercel.app` and
   `WALL_HOSTS=studio-shalom-wall.vercel.app,follow-the-lights-wall.vercel.app`. Redeploy
   (`WALL_HOSTS` is read at build time).
6. **Check the new addresses**: `https://studio-shalom.vercel.app/` → the booth (enrollment page
   on a new device); `/admin` → login; `https://studio-shalom-wall.vercel.app/` → the wall;
   `https://studio-shalom-wall.vercel.app/admin` → redirects to the booth address. On the booth, a
   new QR now starts with `https://studio-shalom.vercel.app/p/`.
7. **Booth devices.** A session cookie belongs to one address. A tablet enrolled on
   `follow-the-lights.vercel.app` keeps working there; to use the new address, open
   `https://studio-shalom.vercel.app/kiosk/enroll` on it once and enroll again (same password).
   Do this between guests: photos still waiting to upload live in that browser's storage for the
   _old_ address and would stay there.
8. **A hub** (`CLOUD_BASE_URL`) keeps working with the old address. Change it to the new one when
   convenient and restart the hub.
9. Later, after the event: apply a follow-up migration that drops the old function signatures
   (the 9-argument `ftl_photo_transition` and `ftl_settings_update`, and, once the D95 code is
   live, the 11-argument `ftl_settings_update` that the D95 migration keeps as a wrapper).

What keeps working without doing anything: QR links already handed out (the old address stays
attached and the token does not contain a host), phone-upload QR pages, staff sessions on the old
address. Rollback of steps 4–5: set the two variables back and redeploy; the domains can stay.

## Preview deployment (2026-10-14)

A preview for real-device testing, without a hub. Checklist: `docs/PREVIEW_DEVICE_TEST.md`.

- Origin: `https://follow-the-lights.vercel.app` (Vercel team `club-paradiso`, project
  `follow-the-lights`, functions in `icn1` Seoul). Standard Deployment Protection leaves this
  production domain public, so phones open it without a Vercel login.
- Code: the project is connected to this GitHub repository with production branch `main`, so every
  merge to `main` redeploys the preview. The first build (`main` at `5390ff0`) was uploaded with
  the Vercel CLI before the repository was connected. Other branches get Vercel preview
  deployments, which have no env vars and sit behind Vercel login: use them only to check that
  the build passes.
- Supabase: project `follow-the-lights-preview` (ref `wzjjblrtrrwwczzmsmvm`, Seoul, free plan; a
  free project pauses after a week without use). The three migrations were applied through the
  Supabase MCP connector, so the dashboard's migration history shows the same names with
  different version numbers. They are re-runnable, so a later `supabase db push` is harmless.
- Env vars (Production): `PUBLIC_BASE_URL`, `PHOTO_STORE`, `SUPABASE_URL`,
  `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `KIOSK_SESSION_SECRET`, `CRON_SECRET`,
  `NEXT_PUBLIC_CAMERA_MODE`, `PHOTO_LINK_TTL_HOURS=72`, `PHOTO_RETENTION_DAYS=30`,
  `KIOSK_ENROLL_SECRET` (operator-selected). Not set on
  purpose: `HUB_SYNC_SECRET` (no hub yet),
  `KIOSK_AUTH_DISABLED`.

## 문의 채팅 (D128)

Full guide: `docs/HELP_CHAT.md` (environment variables in section 4, order of steps in section 5).

1. Apply `supabase/migrations/20261129090000_inquiry_chat.sql` (six new RLS-locked tables and four
   functions; nothing existing changes). Until it is applied `/help` says it is busy and nothing
   else is affected.
2. Optional variables: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (the same two as the review
   alerts, D127: one bot, one chat) plus `TELEGRAM_WEBHOOK_SECRET` (alerts and replies), and
   `HELP_AI_PROVIDER`, `HELP_AI_MODEL`, … (automatic answers). Without them `/help` is FAQ
   buttons plus the staff console.
   Also apply `20261129100000_inquiry_faq_facts.sql` (data only: the organiser's facts of
   2026-11-29 over FAQ rows nobody edited). A database that is seeded after this needs nothing.
3. After deploying: `/admin` → 문의 → 「웹훅 등록」, then 「테스트 알림」.
4. Print `public/help-qr/help-sign.png` and put it beside the booth and the wall.

Rollback: unset `HELP_AI_PROVIDER` (no automatic answers) or the Telegram variables (no alerts);
the page itself has no switch, so to take it away revert the release.

## Remote Camera Mode (D100)

Prerequisites before anyone uses `?camera=remote` (full guide: `docs/REMOTE_CAMERA.md`):

1. Apply `supabase/migrations/20261116090000_remote_camera.sql` to the Supabase project (cloud
   deployments). It adds three empty, RLS-locked tables and one function; nothing existing changes.
   Until it is applied the Remote Camera routes answer 500 and nothing else is affected.
2. The phone page and the booth must share one **https** origin (the cloud address). A hub on plain
   `http://<ip>:3000` cannot give the iPhone a camera.
3. Put the iPad and iPhone on the same Wi-Fi with client isolation off. For networks that block direct
   links set `REMOTE_CAMERA_ICE_SERVERS` to a TURN server.
4. Open the booth as `…/kiosk?camera=remote` (or build with `NEXT_PUBLIC_CAMERA_MODE=remote`), pair the
   phone from `/admin/remote-camera`, and run the real-device list in `docs/REMOTE_CAMERA.md` section 10.

Rollback: remove `?camera=remote`, or set `REMOTE_CAMERA_DISABLED=1` and redeploy.
