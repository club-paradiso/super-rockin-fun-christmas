# Decision log

## D1 · Archive AFTERGLOW on a branch, not in-tree (2026-10-07)

`archive/afterglow-2026-10-07` points at `71a6e62`. The product tree contains only FOLLOW THE
LIGHTS. `main` was created at the same commit as the base for this transition.

2026-10-15: the brand is final (FOLLOW THE LIGHTS), so the owner had the earlier project's traces
removed: the README history section, and the branches `archive/afterglow-2026-10-07` and
`claude/interactive-music-media-design-qnq5m9`. Their commits are still in `main`'s history.

## D2 · Boring stack

Next.js 16 App Router + TypeScript strict + Tailwind 4. One app, three surfaces. Supabase planned
for storage/auth/DB in Phase 2; not wired in Phase 1 so the camera flow was not blocked on it.

## D3 · Local disk PhotoStore in Phase 1

Gives a working QR → phone path today on a LAN and pins down the `PhotoStore` interface that
Supabase will implement. Not suitable for public deployment.

## D4 · No printing

Product decision. Delivery is QR → guest's own phone.

## D5 · Mirror the saved photo

Guests read the preview like a mirror; the saved photo matches what they saw. One flag
(`KIOSK_CONFIG.mirror`) drives both, so they cannot drift. Revisit after real-guest testing
(text on clothing reads reversed).

## D6 · One capture aspect (4:3) for every frame

Frame is chosen after shooting, so the preview crop must be valid for all frames. Tests enforce
that every slot is 4:3. The compositor still cover-crops defensively.

## D7 · Frames as data, deterministic rendering

`FrameDefinition` objects in `config/frames/`. Decorative randomness uses a seeded PRNG. Dates
are formatted in Asia/Seoul.

## D8 · Pure reducer for the kiosk

All session rules in `lib/kiosk/machine.ts`; React effects only perform I/O. This is what makes
"exactly four captures" and "reset clears everything" testable without a browser.

## D9 · Camera abstraction with a mock

`CameraProvider` with `BrowserCamera` and `MockCamera`. CI and AI sessions have no camera; E2E
also runs the real `getUserMedia` path against Chromium's fake device.

## D10 · Tokens: 192-bit random, stored hashed, expiring

Unguessable and non-sequential; a leaked data folder does not leak working links.

## D11 · Session id as upload idempotency key

Retries after a dropped response return the same token — no duplicate photos.

## D12 · JPEG 0.92 output

Phone-friendly size (≈0.3–1 MB) versus multi-MB PNG.

## D13 · MY4CUT is a shell only

No vendor API is assumed or imitated until verified on the device.

## D14 · Dev-only audit advisory accepted

`npm audit` reports a `braces` ReDoS advisory via `eslint-config-next` → `fast-glob`. Lint
tooling only, not shipped to the browser or server; revisit when upstream updates.

## D15 · Main branch

`main` exists on the remote (created from the AFTERGLOW head). Making it the GitHub default
branch is a repository setting that must be changed by an owner.

---

# Phase 2 decisions (2026-10-07)

## D16 · Phase 2 branched from the PR #3 head, not main _(historical)_

_Historical record. As written on 2026-10-07:_ PR #3 (Phase 1) was not merged and `main` was still
the AFTERGLOW commit, so Phase 2 was built on `claude/follow-the-lights-phase-2`, branched from the
exact PR #3 head (`12f14e6`), and PR #4 initially targeted the Phase 1 branch.

**Resolved (2026-10-07):** PR #3 merged into `main` (merge commit `5140395`), PR #4 was retargeted
to `main` and merged (merge commit `7fda0eb`). `main` now contains Phase 1 and Phase 2. All later
work branches from `origin/main` explicitly (the GitHub default branch setting may lag).

## D17 · Kiosk auth = enrollment secret typed by staff → HttpOnly signed session + revocable row

No secret is ever in browser JS. An HMAC-signed cookie avoids a session-table lookup for
validity, but the kiosk row is still checked on each use so revocation is immediate. MDM, device
certificates and per-device keys are out of proportion for 1–3 kiosks. `SameSite=Lax` plus Origin
checks (Strict breaks launcher links).

## D18 · Browser never talks to Supabase

All access goes browser → Next.js route → service-role client. RLS is on with no policies and
grants are revoked from anon/authenticated. No anon key in the frontend at all.

## D19 · Serve images through the server, not signed URLs

`/p/[token]/image` reads from the private bucket and streams the bytes. The photo's public
identity is the token URL. Storage URLs (signed or not) never reach a client. Cost: bytes pass
through a function, which is fine at ≤ 4 MB and event scale.

## D20 · Retry = same row, new token (raw tokens never stored)

Phase 1 kept the raw token to return it on retries, which violated "raw token never stored".
Now a retry of an active session from the same kiosk rotates the token on the one existing row.
This is safe because a retry only happens when the kiosk never received (and so never displayed)
the earlier token. Other kiosks get 409.

## D21 · One PhotoService, three backends, one contract

Rules live in one place. Memory, local-file and Supabase backends all run the same contract
tests, and the Supabase one runs against a real local stack (Docker) in CI.

## D22 · Upload cap 4 MB

Vercel functions reject request bodies over 4.5 MB. A 1200×3600 JPEG at q=0.92 is ~0.3–1.5 MB.

## D23 · IndexedDB queue for every delivery

Persist first, then upload, so a dropped connection or a reload never loses a finished photo.
The QR is only shown from a real server token. Single in-flight upload per session plus
server idempotency means no duplicates.

## D24 · Retention via Vercel Cron + protected route

Boring and already in the stack. It's daily (the Hobby plan limit), idempotent and bounded per
run. No worker process.

## D25 · In-process rate limits, no Redis

Event scale is one to three kiosks. Limits are per instance on serverless (documented). The
security does not depend on them.

## D26 · Production config fails loudly

Strict mode rejects localhost/LAN/http QR origins, weak secrets and disabled auth. The kiosk
shows a staff error screen and the boot log says `config_invalid`. `FTL_ALLOW_LOCAL_ORIGIN` exists
only for the E2E production build and is ignored on Vercel.

---

# Phase 3 decisions (2026-10-07)

## D27 · Staff = Supabase Auth email OTP + server-side allowlist

Email codes are typed (not magic links), so they work when the email opens on a different
device than the admin screen. `enable_signup = false` plus `shouldCreateUser: false` means
accounts only come from `npm run staff:add` or **설정 → 스태프 추가**. Authorization is an active
`staff_members` row checked on every request; a valid Supabase session alone grants nothing.
There is one role (`role` column reserved for later).

## D28 · Codes are sent only to active staff; responses never differ

This prevents account enumeration. The OTP endpoint is rate-limited per IP and per email.

## D29 · Audited mutations are SQL functions

`ftl_photo_transition`, `ftl_photo_rotate_token`, `ftl_kiosk_update`,
`ftl_enrollment_code_create/consume`, `ftl_settings_update` and `ftl_staff_upsert` each change
state and append to `audit_events` in one transaction. The audit log is append-only (trigger + no
UPDATE/DELETE grant). Memory and local backends mirror this with one serialized operation. One
generic `audit_events` table (subject_type photo/kiosk/enrollment_code/settings/staff) replaces
separate per-domain tables; moderation history is its `subject_type = 'photo'` rows.

## D30 · Rules in TypeScript, invariants also in the database

The transition table lives in `lib/ops/moderation.ts`. The database independently refuses
APPROVED without consent and any change out of DELETED.

## D31 · Delete = tombstone first, then remove bytes

The row becomes DELETED first, so the guest link dies even if storage is briefly down. Then the
objects are removed and `object_deleted_at` is set; retention retries leftovers. The row stays as
an audit tombstone with no image and no working token.

## D32 · Staff images through a server proxy, thumbnails via sharp

No signed URLs reach browsers. Review thumbnails (~640px JPEG) are made at upload, or lazily for
Phase 2 photos, so grids load tens of KB per photo instead of ~1 MB.

## D33 · One-time kiosk enrollment codes replace the shared secret

8 symbols from a 31-letter alphabet (~40 bits), 15 min, single use, SHA-256 stored, rate-limited.
`KIOSK_ENROLL_SECRET` is now optional legacy (leave empty in production).

## D34 · Heartbeat carries the pause flag back

The kiosk learns `pause_submissions` from page load, heartbeats (45 s) and every upload
response. The server enforces it regardless (consent YES → 409).

## D35 · Recent sessions are time-boxed

The default view is 6 h (max 24 h on that page), found by time, kiosk or the 8-character session
code shown on the kiosk. This is recovery, not browsing; there is no face or person search.

## D36 · The wall display is an enrolled device, like a kiosk

The wall browser enrolls with the same one-time code (`/kiosk/enroll?next=wall`) and gets the same
HttpOnly signed session, so it can be revoked from /admin and its heartbeat shows it online. No
second auth system, no staff login on a public screen. Cost: an enrolled wall could also call the
kiosk upload API; acceptable because both devices are staff-placed and revocable, and the wall
never receives tokens or storage paths. A device `role` can be added later if that matters.

## D37 · The wall polls a server feed; the server applies every rule

`/api/wall/feed` reads `wall_eligible_photos` (APPROVED + consent + not deleted) with the service
role and returns ids only. PAUSE WALL and SHOW HOLDING SCREEN are applied there: the wall is sent
no photo ids at all. `/api/wall/photos/[id]/image` re-checks the row on every request. Polling
(10 s) instead of Realtime: no anon database access, and one poll is the upper bound for a hidden
or deleted photo to leave the screen.

## D38 · Offline cache with a time limit

The wall keeps eligible images as in-memory object URLs and keeps showing them through short
network loss. After `offlineGraceMs` (2 min) without a successful poll it drops them all, because
it can no longer learn about hides or deletions. Images are the ~640px review JPEG, small enough
for venue Wi-Fi.

---

# Phase 1 (local-first) design decisions (2026-10-12)

_Proposed in `docs/ARCHITECTURE.md` part 1. Not implemented yet. Rationale and rejected
alternatives are in that document, section 1.3._

## D39 · Still no printing

Confirmed by the owner on 2026-10-12. D4 stands.

## D40 · The on-site hub is the source of truth; the cloud is a QR-only copy

The same Next.js app runs as `FTL_ROLE=hub` on a venue laptop (local file backend) and as
`FTL_ROLE=cloud` on Vercel + Supabase. Capture, consent, moderation, the wall and the emergency
switches work without internet. The cloud holds only the photo and the token hash for phone
downloads, never consent or moderation data.

## D41 · Hub runs on the booth laptop

Camera access and `crypto.randomUUID` need a secure context; `localhost` is one, a LAN `http://`
address is not. A tablet booth would need a locally trusted HTTPS certificate instead.

## D42 · Dedicated router for the event LAN

Wall and staff devices reach the hub over plain HTTP, so cookies cannot be `Secure`. The LAN is a
dedicated, password-protected router, never the congregation's Wi-Fi.

## D43 · Hub → cloud through a narrow, secret-authenticated API

`/api/hub/*` on the cloud can upload, delete and reissue a token, nothing else. The Supabase
service-role key never leaves the cloud deployment, so a lost laptop leaks less.

## D44 · Staff sign in with name + PIN on the hub

Email codes need internet. PINs are scrypt-hashed, rate-limited and revocable, and every action
stays audited per person.

## D45 · Keep the JSON file database until measured otherwise

It already passes the photo and operations contracts. Switch to SQLite only if a save at 5,000
photos and 20,000 audit events takes more than 200 ms.

## D46 · Fair rotation is ordered on the hub, with a persisted exposure log

Order: show-now requests, then never-shown photos in approval order, then fewest exposures and
oldest last exposure. Replaces "newest 60" (which starved older photos). Numeric criteria F1–F6
are in `docs/ARCHITECTURE.md` 1.7. Feed poll goes from 10 s to 5 s to meet the plan's
"hidden within 5 s".

## D47 · Retention defaults follow the 2026-10-07 plan, pending the church

QR link 24 h; photos not on the wall 24 h; wall photos until `eventEndAt` + 24 h. All are
settings. The under-14 rule is not implemented until the church decides; until then staff do not
approve photos showing children without guardian confirmation.

## D48 · Frame choice stays after capture

All frames share 4:3 slots (D6), so the choice can come later and the guest has one less
decision before shooting. A setting can move it before capture.

---

# Phase 2 decisions (2026-10-12)

## D49 · First hub staff member via a console setup code

A fresh hub has no staff, so someone must create the first one without a terminal. While the hub
has no staff it prints a one-time code in its own console window; whoever can read the booth
laptop's screen can claim it at `/admin/login`. It is single use, rate-limited and same-origin.
The E2E suite may fix the code with `FTL_HUB_SETUP_CODE`, honoured only with the E2E-only
`FTL_ALLOW_LOCAL_ORIGIN` flag and never on Vercel.

## D50 · Only wrong PINs count toward the per-person limit

Staff log in on several devices; counting successes would lock them out. Five wrong PINs per
person per 15 minutes, keyed by staff id so it does not depend on spoofable `x-forwarded-for`.

## D51 · The default local E2E run is the hub

The hub is the event configuration, so `npm run test:e2e` now runs with `FTL_ROLE=hub`. The
existing kiosk, offline, security and wall specs pass unchanged; `e2e/hub.spec.ts` adds PIN login
and the capture → consent → approve → wall → hide flow without Supabase. `E2E_STORE=supabase`
still runs the cloud admin specs.

## D52 · Rotation state lives on the hub only

Exposures and show-now requests are kept by the hub's local backend. The Supabase backend does not
persist them (`exposures()` returns null), and a cloud wall falls back to the old newest-first
rotation (`ordering: "newest"`). The wall runs on the hub (D40), so a migration for a legacy path
is not worth its code.

## D53 · Exposure reports are saved within 30 s, everything else at once

The wall reports every few seconds; rewriting the whole local database file each time would be
wasteful. A crash loses at most 30 s of exposure counts, which only nudges the order. Staff
actions (show-now included) and all audited changes are still saved before they return.

## D54 · Never-shown photos wait in capture order

The design said approval order, but rows do not record when they were approved. Capture order
keeps the same guarantee (a new photo never jumps one that was already waiting) without a schema
change.

## D56 · The wall answer is queued by session id, like the photo

The kiosk stores the guest's answer in IndexedDB (`consents`, database v2) and sends it by
session id once that session's photo has left the upload queue, retrying across network loss and
reloads (AUDIT R1/R2). Session ids, not tokens, so no guest link is ever stored on the kiosk. The
server accepts it only from the kiosk that uploaded the session, under the same rules as before
(YES → PENDING, refused while submissions are paused), and still after the guest link has
expired. When the photo is still queued, the kiosk now continues to the wall question
("QR 없이 다음으로") instead of ending the session without asking.

## D55 · Feed = top of the order + what is on screen

Sending only the top `max(4S, 30)` keeps the response small with thousands of photos. A photo goes
to the back of the order as soon as it is reported shown, so the wall sends `?on=` and the hub
keeps those ids in the answer while they are still eligible; otherwise the safety rule would pull
a photo off the wall halfway through its turn.

## D57 · The QR copy: upload on demand, retry in the background, never store the guest token

On a hub with `CLOUD_BASE_URL`, an upload stores the photo on the hub and then sends the copy to
the cloud within the same request (`CLOUD_SYNC_TIMEOUT_MS`, default 8 s). The cloud answers with
its own guest link, which goes straight to the kiosk; the hub keeps only the copy's state
(`PENDING`, `SYNCED`, `DELETE_PENDING`, `DELETED`) and never the token. If the cloud cannot be
reached, the kiosk gets 202 "QR 준비 중" and asks `/api/photos/qr` every 3 s; a background worker
(every 15 s, backoff 5 s to 5 min) uploads copies nobody is waiting for.

- **One cloud call per photo at a time.** A second upload of the same session makes the cloud
  issue a new token and kill the QR the guest may have just scanned, so the kiosk's QR request and
  the worker take a per-photo lock.
- **Asking again reissues.** A copy already in the cloud gets a fresh token instead of a second
  upload, also when its link had expired, up to the cloud's retention. A copy the cloud deleted
  (its retention, or a hub delete) answers 410 and stays deleted: DELETED is terminal there too,
  and staff see "QR 서버의 보관 기간이 끝났어요" instead of "try again". Only a copy the cloud has
  no record of at all (a replaced database) is uploaded again.
- **Deletes follow.** A staff delete on the hub queues the cloud delete; it is sent at once and
  retried until the cloud confirms. A photo deleted before its copy ever arrived still sends the
  delete, because a lost response may have stored it.
- **The cloud copy has no kiosk** (`kiosk_id` null), and `/api/hub/*` refuses to touch photos a
  kiosk uploaded to the cloud directly. Cloud deletes are audited as `system` / `hub_delete`.
- **No consent, moderation or exposure data goes to the cloud** (D40). Staff "QR 다시 보여주기" on
  the hub reissues the cloud link and is audited on the hub; while the cloud is unreachable it
  answers 503 rather than showing a hub link a phone cannot open.

## D58 · Hub retention runs in the hub process, by moderation state

D47 implemented. Every 10 minutes while the hub runs (and 30 s after it starts):

- **Never on the wall** (NONE, PENDING, REJECTED): deleted `HUB_UNPOSTED_HOURS` (24) after
  capture. A photo still waiting for review at 24 h is deleted too, as planned.
- **On the wall** (APPROVED, and HIDDEN, because staff may show a hidden photo again): deleted at
  `EVENT_END_AT` + `HUB_WALL_GRACE_HOURS` (24).
- **Ceiling:** nothing outlives `PHOTO_RETENTION_DAYS` after capture, whichever comes first. With
  no `EVENT_END_AT` the ceiling is the only rule for wall photos, so a missing setting never keeps
  photos longer.

These are environment settings for whoever sets up the hub, not staff switches: retention is a
privacy commitment and should not change mid-event. The overview shows the rules as configured.
Deletes are the usual tombstone-then-bytes, audited as `system` / `retention_delete` with the
rule as the note. Cloud copies are queued (`CloudSync.queueDelete`) instead of sent one by one,
so a run while offline does not wait on one timeout per photo; the sync worker sends them.
The final values still wait for the church (STATUS, 10/16).

## D59 · Staff help mode unlocks the booth's own menu, never a staff session

A 3-second hold on the booth's top-left corner (a guest's tap never opens it), then the staff
member's name and PIN. `/api/kiosk/help` needs the kiosk cookie and checks the PIN on the hub,
counting wrong PINs against the same per-person limit as the staff login (5 per 15 min, shared
process-wide). It answers with the name only: no cookie and no staff session, so the booth can
never act as staff. The menu acts on the booth itself: camera choice, its upload and consent
queues ("지금 다시 보내기"), start over, reload. It closes after 60 s without a touch. On the hub
the camera choice moves from the guests' ready screen into this menu; cloud kiosks keep it where
it was. Hub only: cloud staff have no PINs.

## D60 · Operations tools: a Node launcher, a mirrored USB backup, warnings on the overview

- **Launcher:** `scripts/hub-start.mjs` (plain Node, so it runs without a build step and is unit
  tested) builds once, runs `next start` on all interfaces, restarts it when it stops (1 s up to
  30 s), prints the addresses for staff phones and the wall, and opens the booth in Chrome or Edge
  kiosk mode with its own profile. A second start finds the hub already up and only reopens the
  booth. `ops/*.bat` and `ops/*.command` are thin wrappers for the desktop icons; no pm2 or
  Windows service (D41: borrowed laptops).
- **Wall PC:** Chrome or Edge only, no Node. `ops/start-wall.*` reopens the browser when it closes;
  a close within 10 s means another wall window already holds the profile, so it stops instead of
  stacking windows. The hub address lives in `ops/wall-hub.txt`.
- **Backup:** every `HUB_BACKUP_MINUTES` (10) and on "지금 백업", a mirror to
  `HUB_BACKUP_DIR/ftl-backup`: a consistent `db.json` snapshot plus the image files. Deleted photos
  leave the backup on the next run, so the stick never keeps a photo longer than the hub. If the
  folder is missing (stick not plugged in) it fails loudly rather than writing to the laptop.
  `.env.local` is not backed up: the spare laptop gets its own copy.
- **Restore:** `scripts/hub-restore.mjs` never deletes; the current data folder is renamed aside.
- **Overview:** last backup, failure reason, free space on the laptop and the stick, with a warning
  below `HUB_DISK_WARN_MB` (2048) or when no backup finished within three intervals. Warnings only:
  a full disk makes uploads fail, and the booth's queue keeps those photos until there is room.

## D61 · The wall scene adapts to the LED shape instead of waiting for its resolution

The LED's input resolution is still unknown, and the plan said not to fix a layout without it.
Rather than guess one, the clothesline scene is built from shares of the canvas
(`WALL_CONFIG.scene`): every photo is half the canvas height, and the number of photos follows
the width (16:9 → 3, 32:9 → 8, 4:1 → 9, at most 10). The canvas is `WALL_CANVAS` on the hub, or
`?canvas=WxH` to try a size at the LED, or the screen itself. Tests check every candidate shape
(inside the window, on the line, no overlap), and E2E opens each one with real approved photos.
What only the real LED can answer is readability at viewing distance; `photoHeight` is the knob.

- The wall tells the hub its photo count (`/api/wall/feed?slots=`), so the feed is sized for it.
- The wall image is its own copy, long edge 1400 px (`WALL_CONFIG.imageLongEdge`), made on first
  request and kept next to the original as `<photo>.wall.jpg`; it is deleted with the photo like
  the thumbnail. The 640 px staff thumbnail is no longer sent to the wall.
- Low-spec mode (`WALL_LITE=1`, `?lite=1`): fades only, no twinkling, at most 4 photos.
- Watchdog: reload when no animation frame for 10 s while visible or after an unhandled error,
  at most once a minute (`sessionStorage`), plus a planned reload at 05:00. The viewport is
  measured after mount so the server render and the first client render agree; a hydration
  mismatch would count as an error and trigger a reload.
- Not yet: opening hours (`wallHours`, needs a settings migration) and frame-rate / memory in the
  wall heartbeat. Both are 2-4b.

## D62 · Opening hours are a setting with a staff override, applied by the hub

`wallHours` (one daily window, "HH:MM" in `WALL_CONFIG.timeZone` = Asia/Seoul, may run past
midnight) and `wallForce` (`auto` follows the hours, `on` / `off` override them) live in the event
settings, changed through the same single audited call as the emergency switches
(`ftl_settings_update`, now with the hours; migration `20261013090000_phase2_wall_hours.sql`).
The hub applies them on every feed poll: outside the hours the feed is `closed` with no photo
ids and the image route refuses, exactly like PAUSE WALL. Order: holding screen, then pause, then
closed. No hours = always open, so nothing changes until staff set them.

The wall's heartbeat now carries its frame rate (animation frames between heartbeats) and, in
Chromium, its JS heap in MB. Stored on the kiosk row (`frame_rate`, `memory_mb`), shown in
/admin → 키오스크, with a hint below 20 fps to use low-spec mode. Out-of-range values are dropped.

## D63 · One brand font, shipped with the app; the Figma file is the editable source

The frames' text is drawn on a canvas, and a canvas does not wait for web fonts: before this, the
"FOLLOW THE LIGHTS" mark came out in whatever font the borrowed laptop had (Malgun Gothic,
Apple SD Gothic Neo, or a plain sans), so the same frame looked different on every booth. Now
Noto Sans KR (variable, OFL-1.1) is bundled with the app (`@fontsource-variable/noto-sans-kr`),
served by the hub itself, so it also works with no internet. The kiosk loads exactly the
weights, sizes and characters its frames draw (`lib/compositor/fonts.ts`) and composes the final
photo only after that settles. If loading fails, it still composes with the fallback font rather
than block a guest. The same family is the UI font and the Figma font.

The wordmark has a legibility rule that `tests/unit/frames.test.ts` checks for every frame:
weight at least 700, size at least 4.5% of the output width, letter spacing 10–25% of the size, fits in 90% of
the width, below every photo, contrast at least 4.5:1 against the background. The snow-paper strip's
mark went from 800 to 700 for this (heavier strokes clog first at small sizes; Figma's Noto Sans
KR has no 800 either).

Design source: Figma file `S5hz7sZaXXB2kNc9YrB3cB` (tokens as variables, text styles, logo,
the three frames as components at real pixel size, wall scenes built from `clotheslineLayout`
numbers, booth and admin screens, signage with English plus Hangul pronunciation). It is not
synced automatically; `design/README.md` maps each Figma layer to the code that must change, and
`design/previews/` keeps a snapshot for anyone without Figma access.

## D64 · Closing the event is one staff action; checking the deletion is a read-only script

The automatic deletion (D58: wall photos at EVENT_END_AT + 24 h) needs the hub switched on at
that time, and nobody can see from the outside that it happened. Phase 5 adds two things.

- **"행사 종료 처리"** (admin → 설정, hub only, `lib/ops/event-close.ts`). Refused before
  EVENT_END_AT when that is set; the phrase "행사 종료" must be typed, then confirmed. One audited
  settings change stops new wall submissions and the wall, then every photo still on the hub is
  deleted the usual way (tombstone, then bytes), audited per photo as `event_close_delete` by the
  staff member who pressed it, and each cloud copy is queued for deletion. Running it again is
  harmless. There are no staff roles, so any signed-in staff member can press it; the typed
  phrase, the event-end gate and the per-photo audit are the guard.
- **`scripts/event-check.mjs`** (desktop icon "삭제 확인"). Read-only: photos not yet deleted,
  cloud deletes not yet sent, photo files, old `.before-restore-*` folders (the restore script
  never deletes, so these hold photos too), the USB mirror and the booth browser profile. Exit 0
  only when all are empty. Deleting folders stays a human step in RUNBOOK 8: the script never
  deletes, so a wrong path can never wipe the wrong disk.

## D65 · The booth follows the updated Figma: frame first, wall question before the QR

Source: Figma file `ZbeBrS0o5012SNFrGZNyIU` (pages `01 Platform — Booth & Admin`,
`02 네컷 Templates`), confirmed by the user on 2026-10-14. It replaces the 2026-10-13 file of D63
as the design source.

- **Order.** Attract → frame → shoot → review → frame again with the guest's own photos (the first
  choice preselected) → media-wall question → QR. Choosing first gives the guest something to look
  forward to; seeing their photos in each frame lets them change their mind cheaply. Progress shows
  as `N / 6` (`N / 5` while submissions are paused and the question is skipped).
- **Wall question before the QR.** The upload starts the moment the frame is final, so it runs while
  the guest answers and the QR is usually ready at once. The answer still never touches the
  download (`lib/kiosk/machine.ts`: delivery events are accepted on both screens; consent only
  moves the guest on). The QR screen is the last one: "다 받았어요" or the idle timer return to the
  attract screen. The "complete" screen and the kiosk-side file download are gone.
- **Four frames,** Templates A–D (남색, 창틀, 빨랫줄, 크림), replacing the three earlier ones. They are
  designed at 600 × 1800 and saved at 2× so photos stay sharp on a phone. Retired frame ids are
  still accepted on upload (`isKnownFrameId`), so a photo waiting in a kiosk queue or coming from a
  not-yet-updated hub is never refused.
- **Figma artwork as SVG, not new fonts.** Every frame carries the same wordmark (Brand/Lockup):
  gold on the navy frames, navy with an amber star on the cream ones. It and the Latin lines
  (Fraunces, Caveat) are exported from Figma as outlined SVGs under `public/frames/` and drawn by the
  compositor as `image` decorations, preloaded like the brand font (`lib/compositor/assets.ts`).
  The only live text left is Korean in Noto Sans KR (D63). The frame format gained photo layers
  (so a clothesline can cross the photo above it), rotation (the polaroids' tilt) and shadows.
- **One deliberate difference from Figma.** The wall question says "사진은 정해진 기간이 지나면
  지워져요." instead of "행사가 끝나면 지워져요": retention does not do that yet, and the period
  waits for the church's privacy decision.
- **Hiding from the wall asks first and can be undone for 5 seconds** (Figma A2/A3). `NONE` reads
  "미디어월 안 띄움", and the audit log shows Korean state names.
- **The wall is the Figma picture.** `03 Media Wall` → `Wall/Background — v3` (the window on Jeju at
  11 p.m., with the line and the wordmark in it) is one bundled 3840 × 1080 JPEG, and five strips
  hang at the clip points of `Composite preview v3` (`config/wall.ts` `scene`). This replaces D61's
  drawn scene whose photo count followed the screen shape: the scene now keeps its size and is
  fitted to any screen without stretching (black bands on other shapes). Timings are unchanged
  (enter/exit 1.5 s, visible 14 s, cooldown 60 s). Low-spec mode keeps four slots (no middle one).
- **iPad portrait.** `01b Platform — iPad 세로 키오스크` is the same flow stacked vertically; the booth
  switches layout with the screen's orientation (`portrait:`), and text and buttons scale with the
  narrower side.
- **Not done here:** the admin "지금 미디어월" side panel of A2/A3.

## D66 · 내 사진으로 참여하기: one phone photo per booth QR, reviewed like any booth photo

FOLLOW THE LIGHTS 2.0. A guest who does not want to use the booth camera can send one photo from
their own phone to the wall review queue (`docs/MOBILE_UPLOAD_ARCHITECTURE.md`).

- **The QR is a signed, stateless token** (`lib/mobile/token.ts`): `u1.<session>.<expiry>.<kiosk>.<mac>`,
  HMAC with a key derived from `KIOSK_SESSION_SECRET` under its own label (it can never be a kiosk
  cookie). 15 minutes. Issuing a QR writes nothing; the first photo creates the row. The session id
  is the photo's `session_id`, which is unique: **one photo per QR**, a retry is idempotent, a used
  QR cannot add a second photo, and a deleted one cannot bring it back.
- **The photo is our own JPEG.** The phone shrinks and re-encodes it before sending (2048 px, so
  the request stays far below Vercel's 4.5 MB limit on LTE; HEIC that the browser cannot decode
  gets a plain explanation). The server never trusts that: signature check, sharp decode with a
  pixel limit, EXIF orientation applied, every metadata block dropped (EXIF, GPS, XMP), re-encoded
  (`lib/mobile/image.ts`). No remote URL is ever fetched.
- **Same rules as the booth.** A phone photo is a `photos` row with `frame_id = 'phone-photo'`
  (no schema change, valid under the existing check), private object, same retention. It enters
  review as `PENDING` with `wall_consent` through the audited transition (`mobile_upload_consent`);
  `lib/ops/moderation.ts` and `wall_eligible_photos` decide everything after that. It has **no guest
  link** (the guest already has the photo), so `/p/…` and QR reissue never serve it.
- **Consent is explicit and is the only purpose.** The phone page cannot submit without the
  checkbox; the server refuses without `x-wall-consent: yes`. PAUSE SUBMISSIONS refuses new phone
  photos and new QRs (a phone photo is nothing but a wall submission); booth photos and QR
  downloads are untouched.
- **With a hub, the cloud is a transient inbox.** Guests' phones are on cellular data and cannot
  reach the venue LAN, so the hub asks the cloud for the QR (`/api/hub/uploads/session`). The photo
  waits in the cloud until the hub takes it (`HubInbox`: list → image → store on the hub → ack →
  the cloud deletes its copy, audited `hub_import`). Crash-safe: storing is keyed by session id;
  the cloud copy goes only after the hub has it (or has already deleted it). Moderation, exposures
  and the wall stay on the hub. This extends D40/D43: the cloud may now hold a phone photo **until
  the hub takes it**, never longer than the cloud's retention.
- **Offline.** No internet → the booth says "지금은 인터넷이 연결되지 않았어요" instead of a QR that
  cannot work. Photos already in the cloud inbox wait; nothing is shown anywhere until staff approve
  it on the hub. A hub without a cloud serves the QR itself (LAN), and the booth says the phone must
  be on the event Wi-Fi.
- **The wall hangs a phone photo as a card** (`phoneCardBox`), not in a 1:3 strip box that would
  shrink a landscape photo to a stamp. Same clip points, same rotation and timings.
- **Not decided here:** the retention period and the age rule are the church's (docs/STATUS.md);
  the phone page states only what the system enforces.

## D67 · Easy mode is a per-guest view of the same booth, with a staff default

- One machine (`lib/kiosk/machine.ts`): `mode` is state, not a fork. Easy mode skips the frame pick
  before shooting (the frame is still chosen afterwards, with the guest's own photos), counts 5
  seconds instead of 3, doubles the idle time, shows the step in words ("2단계 · 사진 확인"), and
  enlarges type, contrast and targets (CSS `.kiosk-easy`, ≥ 76 px chrome buttons). Selection count,
  consent and delivery rules are the same code.
- Guests switch at any time (welcome switch, footer button on every screen). `RESET` returns to the
  staff default, `event_settings.kiosk_default_mode` ('standard' | 'easy'), set in 관리자 → 설정 and
  audited through the one settings function (migration `20261108090000_v2_kiosk_mode.sql`). The
  heartbeat carries it to booths within a minute.
- No age question, no classification of people. Voice guidance was considered and not built:
  browser speech differs per device and the venue is loud; a staff helper is the better aid.
- Every screen also has "도움말" (QR scanning, saving, camera trouble, calling a helper), "처음으로"
  (asks first while photos would be lost), and a warning 15 seconds before an idle reset.

## D68 · The dedicated wall address is a second hostname on the same deployment

Required: the wall must have its own web address. Not required: a second codebase or database.

- **Option A (chosen): same Next.js app, host-based routing.** `WALL_HOSTS` (build time) makes `/`
  on those hosts render `/wall` and sends `/admin`, `/kiosk`, `/m/…`, `/p/…` to `PUBLIC_BASE_URL`
  (`lib/wall/host.ts`, `next.config.ts`; no middleware, so no extra function invocations). The wall
  keeps its renderer, scheduler, rotation, exposure log, show-now, pause, hours and enrollment.
  Kiosk cookies are host-only, so a display enrolled on the wall host has its own revocable session.
- **Option B (separate Vercel project / frontend):** better fault isolation for the frontend only —
  the backend, database and moderation would still be shared, so a backend outage still stops the
  wall. Costs a second project's builds and settings, duplicates env and secrets, and gives the
  on-site hub nothing (the hub has no Vercel). Not worth it at one event.
- **On the hub** the wall stays at `http://<hub>/wall`, the same renderer; nothing depends on the
  cloud. The cloud wall address only matters if the wall is ever run from Vercel.
- **Not done here (needs approval):** adding the hostname (e.g. `follow-the-lights-wall.vercel.app`)
  to the Vercel project and setting `WALL_HOSTS` is a production change (docs/DEPLOYMENT.md "8").

## D69 · Next.js security patch; the 2026-10-23 CI failures were runner allocation, not code

- `next@16.4.0` is covered by critical advisories (GHSA-2464-fhr4-w9xw, GHSA-p3m5-59mp-jv5r,
  GHSA-673q-mjm6-r5xr; `npm audit`), and its build stopped with a security notice. Updated to
  16.4.5 (and `eslint-config-next`), `npm audit --omit=dev` 0. Patch release, no API change seen in
  the full test run.
- CI runs 90–96 (2026-10-23, PRs #26–#28 and their merges) ended 1–3 s after start with all three
  jobs failed, `runner_id: 0`, no steps and no downloadable log (404): no runner was ever assigned.
  That is GitHub Actions allocation (billing/spending limit or an outage), not this code. Separately,
  `main` did fail `prettier --check` on two files (`app/kiosk/enroll/page.tsx`, `docs/DEPLOYMENT.md`),
  which CI would have caught once runners worked; fixed here.

## D70 · Phone-upload inbox fixes from the Codex review of #29

Two real defects in D66, both found by the Codex review that finished just after #29 merged, both
reproduced by tests that fail on the old code:

- **The cloud inbox could lose phone photos behind booth QR copies.** `mobileInbox` read the newest
  500 kioskless `NONE`/`PENDING` rows and only then picked phone photos. The cloud keeps a QR copy of
  every booth photo (also kioskless, `NONE`) for the retention period, so after 500 of them a phone
  photo never reached the hub. The query now filters by `frame_id = 'phone-photo'` and
  `kiosk_id is null` and sorts oldest first before the limit (`PhotoListFilter.frameId`,
  `kioskless`, `oldestFirst`; all backends, contract-tested on Supabase).
- **A half-stored import was acknowledged as done.** `putMobile` writes the row, then the audited
  consent transition. If the hub stopped in between, the next pass saw the row, skipped it and let
  the cloud delete its copy: the photo stayed `NONE` without consent, invisible to review. The hub
  now finishes an existing row (`PhotoService.completeMobile`) before acknowledging; a photo
  deleted on the hub stays deleted.

## D71 · Optional pose guide; every shot counts 10 seconds

> Superseded on 2026-11-28 by D122: the pose guide and the ready screen are gone.

Product decision (user, 2026-11-11): "포즈 가이드를 선택하면 추천 포즈를 안내하고, 그렇지 않으면 자유
포즈로 10초 카운트다운 해서 한 컷씩 총 6컷 촬영".

- **Countdown is 5 s per shot** (`KIOSK_CONFIG.countdownSeconds`, changed from 10 s on 2026-11-26, a user decision), six shots, one at a time. Easy
  mode keeps its rule "never shorter than standard" (`EASY_MIN_COUNTDOWN` floor of 5 s), so on a
  real booth both modes count 5 s. `NEXT_PUBLIC_KIOSK_COUNTDOWN_SECONDS` is a test-only override
  (set to 3 in `e2e/env.ts`, inlined at build) so the E2E suite does not wait a minute per session;
  it is not in `.env.example` and must not be set on a booth.
- **The pose guide is a choice on the ready screen, not a second flow.** One filled button
  "자유 포즈로 찍기" (default) and one outlined "포즈 추천받고 찍기". `BEGIN_SHOOTING` carries
  `guide`; the state keeps `poseGuide` (false by default, cleared by RESET). The pure selector
  `currentPose` returns the pose for the shot being counted down or captured: null in free mode,
  pose i for a retake of shot i. Nothing else in the machine reads it, so shooting, selection,
  consent and upload are identical with or without the guide, in both screen modes (D67).
- **Poses are data** in `config/poses.ts` (`{ id, label }`, one per shot): 서로 마주 보기, 어깨동무,
  악수하기, twice. `tests/unit/poses.test.ts` requires the length to equal `shotsPerSession`. Text
  only: there are no pose illustrations and none were invented.
- After a camera reconnect the guest is back on the ready screen and chooses again; the shots
  already taken are kept as before.
- In easy mode the ready screen leaves out the "LIGHTS, CAMERA, ACTION!" wordmark and the empty
  shot strip (both return during the countdown): with two start buttons and the notices, the large
  type did not fit 1280 × 800 otherwise (checked with screenshots at 1280 × 800 and 1080 × 1920).
- **Not verified:** how 10 s feels at a real booth with a queue (six shots now take about 70 s),
  and whether the pose band over the preview is readable from where guests stand.

## D72 · Session video: a silent highlight reel behind the same QR (user confirmation pending)

User request (2026-11-11): "QR 코드로 사진 다운받을 때, 촬영 영상도 같이 다운받을 수 있도록". The
choices below were made to implement it and are **waiting for the user's confirmation**.
**D130 replaces items 1 (what is recorded), 2 (the highlight reel) and the iPad mini 4 exclusion.**

What was decided:

1. **Silent video only.** The booth never asks for a microphone (`getUserMedia({ audio: false })`,
   unchanged) and the recorder is given the camera stream as it is.
2. **A highlight reel, one file per session.** For each shot only the last
   `KIOSK_CONFIG.videoSecondsPerShot` (3) seconds of the countdown plus the capture moment are
   recorded, with one MediaRecorder that is paused between shots (`lib/kiosk/recorder.ts`). Retakes
   append while the reel is under `videoMaxSeconds` (30) and one more segment still fits under the
   size cap. Target bitrate `videoBitsPerSecond` (1 Mbit/s).
3. **Size cap `videoMaxBytes` = 3 500 000, hard.** The cloud runs on Vercel, where request bodies
   above about 4.5 MB fail. Enforced on the booth (a video over the cap is dropped whole, never
   trimmed), in `PhotoService.attachVideo`, in both upload routes (413), and by a column check.
4. **MP4 when the booth's browser can record it, else WebM.** Servers accept only those two and
   check the container's magic bytes (`lib/video/format.ts`).
5. **Strictly best-effort.** Nothing in photography, the photo upload, wall consent or QR delivery
   waits for the video or reads its result. Unsupported, failed or oversized means the session has
   no video. The guest page shows "영상 저장" only when the server really has one.
6. **Guests are told** on the ready screen: "촬영하는 모습을 짧은 영상으로도 담아요. 소리는 담지
   않아요." The line is shown only when this booth's browser can record.
7. **Phone uploads (D66) never have a video; the media wall never receives one**, nor a URL or a
   flag about it (`WallPhoto` and `wall_eligible_photos` are unchanged; tested).

How it is built:

- **Storage.** The video is an object next to the photo at a derived path
  (`<photo>.video.mp4|webm`, `videoPath` in `photo-service.ts`); the row records only
  `videoMime` / `videoBytes` (migration `20261111090000_session_video.sql`, which also lets the
  private bucket hold the two video types). Because the path is derived, every place that removes
  a photo's image removes the video too — staff delete, DELETED moderation, retention, hub
  retention, event close, `deleteForHub` — even a video whose row was never updated. `setVideo` is
  unaudited bookkeeping like the thumbnail path: it is not a decision about the photo.
- **Kiosk → server.** `POST /api/photos/video` (kiosk cookie only): raw bytes, `x-session-id`,
  after the photo exists (404 before). Idempotent per session: the first video stays. It touches
  no token, state or consent.
- **Not queued offline.** The durable IndexedDB queue stays reserved for the photo and the wall
  answer. The finished video is kept in memory (at most three sessions), sent when the photo's
  upload succeeds, tried three times (3 s and 10 s apart), then dropped: the guest sees nothing,
  the booth console gets one line, and the server logs every refusal it sees
  (`upload_video_refused`, `upload_video_too_large`, `upload_video_storage_failed`). A reload or a
  long outage loses the video, never the photo.
- **Hub + cloud.** `CloudCopy.video` (PENDING → SYNCED | DROPPED). `CloudSync.trackVideo` sends it
  with `putVideo` → `POST /api/hub/photos/video` (Bearer `HUB_SYNC_SECRET`, hub copies only, 410
  once the copy is deleted) under the same per-photo lock, only after the photo copy is SYNCED. It
  never calls `put` or `reissue`, so the guest token is never reissued and a scanned QR keeps
  working. The QR never waits for it. Retries use the same backoff; after 8 tries or a final
  refusal the video is DROPPED.
- **Guest.** `GET`/`HEAD /p/[token]/video`: same uniform 404 as the image for unknown, expired
  and deleted links and for photos without a video; `Content-Type`, `Content-Length`,
  `Accept-Ranges`, single byte ranges (206/416), and the image route's `private, no-store`.
  The page adds a secondary "영상 저장" (`save-video.tsx`, same share-or-download approach as the
  photo); the photo stays the one primary action.
- **USB backup includes videos.** The backup mirrors the hub's `objects/` folder, so videos are
  copied with the photos and removed from the stick when the hub deletes them. Up to 3.5 MB more
  per session on the laptop and the stick.

Choices the request left open (also for the user to confirm):

- The video is the raw camera picture: **not mirrored** (the photo is) and not cropped to 4:3.
  Mirroring would need a second canvas pipeline running during the shoot.
- Recording ends when the guest confirms the shots ("이대로 좋아요"); a session abandoned before
  that has no video. A camera reconnect mid-session starts the reel over.
- Staff pages do not show or play the video; moderation is about the photo. Deleting the photo
  deletes the video.
- The guest page is rendered once: if the phone opens the link before the video has arrived
  (normally a second or two after the photo), the button appears on a reload.
- Storage statistics (`storedBytes`) still count photos only.

Known limit: the video route sets `Content-Length` (unit-tested at the handler), but Next.js
16.4.5's own Node server (`next start`, i.e. the hub) removes that header from every route
response and sends it chunked (`FORBIDDEN_HEADERS` in `next/dist/server/send-response.js`; the
photo route has always been served that way). A 206 still carries the total size in
`Content-Range`. No workaround was forced; what Vercel puts on the wire was not checked.

Not verified: playback and saving on real phones — in particular **iPhone with a WebM file**
(only produced when the booth's browser cannot record MP4), and saving a recorded MP4 to the
iPhone Photos app from the share sheet. Real booth cameras at 1 Mbit/s (picture quality, actual
file sizes). The migration on a real Supabase project.

## D73 · The brand is STUDIO SHALOM; the flow, the rules and the wall scene do not change

User decision (2026-11-11): the service is renamed from FOLLOW THE LIGHTS to **STUDIO SHALOM**
(평화의 벽). The event is still "Christmas Village 2026". The theme verse reference is "Matthew 5:9";
the verse text is not decided, so it is written nowhere.

What changed:

1. **Name and lockup** wherever a person sees them: booth, `/p/[token]`, `/m/[token]`, admin
   header and login, kiosk enrollment, page titles, download file names
   (`studio-shalom-DATE.jpg|mp4|webm`), the staff login email, the hub console and the `ops/`
   wrappers, the USB backup README. The lockup is four stacked, centred parts: `STUDIO` /
   `SHALOM` / a short thin divider / `평화의 벽`. On screen it is real text
   (`components/brand.tsx`); screen headers too small for it use the name on one line
   (`BrandWordmark`).
2. **Tokens** (`app/globals.css`): `backdrop #DDBDA1`, `ink #2B1A10`, `button #412D1B`,
   `button-text` = `paper #F6EEE4`, `accent #7A440E`. The night tokens (`ink` as a background,
   `night`, `dusk`, `amber`, `ember`, `cream`, `mist`, `navy`, `gold`, `warm`, `glow`, `ink-400`)
   are gone, not aliased. Flat paper: no star field, no gradients, no glow shadows. One filled
   button per view, pill buttons, 24 px cards, 8 px small controls. Muted text is `ink/75`
   (5.26:1 on backdrop). `accent` is 4.46:1 on backdrop, so it is used for text only at ≥ 24 px.
3. **Staff status colours** are functional, not brand: `approve #1B5233`, `danger #8F1D14`,
   `alert #7C3500`. Each is ≥ 4.5:1 as text on backdrop and on paper, and under `button-text`.
4. **Fonts**, all OFL and bundled so the hub works offline: Cormorant Garamond 500/600 (`STUDIO`,
   `SHALOM`) and Nanum Myeongjo 400 (`평화의 벽`), only in the lockup. UI text stays Noto Sans KR
   (Pretendard is undecided). Countdown numerals stay in the sans: Cormorant's old-style "10" reads
   as "IO".
5. **Frames.** Layout, slots, ids and the other art are unchanged. Only the lockup art changed:
   `public/frames/{navy,wood,cream}-lockup.svg` are now STUDIO SHALOM lockups whose glyphs are
   outlined paths taken from the bundled font files (a canvas has no web fonts), in each frame's
   earlier lockup colours. The lockup box in each frame is `lockupBox(y, height)`
   (`config/frames/shared.ts`).
6. **The legible-wordmark rule changed numbers.** It was "at least 55 % of the output width" for a
   one-line wordmark (418 × 69, letters about 30 px tall). The stacked lockup is 422 × 156.13: at
   55 % width it would be 122 px tall, and three frames (wood, clothesline, cream) have about
   90–100 px between the art above and below it. The rule is now width ≥ 38 % **and** height ≥ 80 px
   (SHALOM capitals about 32 px, so the main word is not smaller than before), the SVG's own
   proportions, centred, outlined paths only, below every photo, contrast ≥ 4.5:1. `평화의 벽` is
   about 13 px tall at 1× (26 px in the saved 2× file) in the three tight frames.
7. **The "LIGHTS, CAMERA, ACTION!" title art** on the ready screen was removed (an old-brand pun);
   nothing replaces it.
8. **The media wall keeps its clothesline night scene**: layout, rotation and animations are
   untouched. Its colours moved to a palette scoped to the wall (`.wall-stage`, `--wall-*`, the old
   values). Only the wordmark changed: the text in the holding screen and on the phone-photo card,
   and the wordmark painted into `public/wall/background-v3.jpg` (the old one was filled in from
   the plain strip either side of it and the lockup drawn in the same gold).

What did not change, on purpose:

- **Internal identifiers** keep the old name: `FTL_ROLE` and the other `FTL_*` variables, SQL
  `ftl_*` functions, the `ftl_staff` cookie, migration files, IndexedDB `follow-the-lights` (queued
  uploads live there), the wall browser profile folders in `ops/start-wall.*`, `x-client-info`,
  the Supabase `project_id`, the package name, the repository and the
  `follow-the-lights-wall.vercel.app` hostname. Renaming any of them breaks deployed hubs or loses
  queued uploads.
- **Flow and rules.** The Figma kiosk flow for STUDIO SHALOM has a name input, a checkbox consent
  and a grid wall. None of them was built: no personal data is collected, the wall question keeps
  two equal answers, and the wall is the clothesline scene (`design/README.md`).
- **Copy.** Korean UI strings were kept unless they contained the brand name. The welcome title
  "별빛을 따라 오셨나요?" and the cream frame's "별빛을 따라 오신 걸 환영해요" still speak the old
  theme; replacing them needs new copy from the user.
- Historical records (earlier STATUS sections, decisions, reports, `design/previews/`) keep the
  old name.

Not verified: any real device (booth touch screen, phones, the LED wall); colour and legibility in
the venue's light; the lockup's relative sizes against the Figma file (the spec gave the fonts and
letter-spacing, the size ratios were chosen here); the staff login email on a real Supabase
project.

## D74 · No guest help on the booth; the wall take-down line moves to the phone page

User decision (2026-11-11): staff are at the booth for the whole event, so the booth's guest help
is removed.

- Removed: the "도움말" button on the welcome screen and in the footer ("도움이 필요해요" in easy
  mode), the help dialog (`GuestHelp`), its state and its E2E check.
- Kept: staff help mode (D59: corner hold + name + PIN). The name is similar but it is the staff
  recovery tool. "처음으로" and "쉬운 화면" stay.
- The dialog told guests how to have a photo taken off the wall. That is the way to withdraw
  consent, so it must stay somewhere: `/p/[token]` now ends with "미디어월에 걸린 사진을 내리고
  싶으면 부스 직원에게 말씀해 주세요." The cloud copy has no wall consent (D40), so the line shows
  for every guest, whatever they answered.
- The "how to scan the QR" and "how to save the photo" tips are gone from the screen; staff
  explain them.

Not verified: whether guests get stuck on site without the on-screen tips.

## D75 · Old-theme copy and emoji icons go

User decision (2026-11-11): replace what still spoke the star-night theme, wording left to us.

- Welcome title "별빛을 따라 오셨나요?" → "사진관에 오신 걸 환영해요" (the brand is an analogue photo
  studio; the line under it already says what the booth does).
- Cream frame caption "별빛을 따라 오신 걸 환영해요" → "PEACEMAKERS · Matthew 5:9", the line the user
  specified for the bottom of the STUDIO SHALOM frame. The verse text itself is still undecided
  and is written nowhere.
- Frame picker labels drop "별빛": "포스트카드 · 2컷", "다섯 장 · 5컷". Frame ids are unchanged.
- The two welcome choices use line icons (`LineIcon` in `components/kiosk/ui.tsx`, the same
  drawings as the Figma icons) instead of emoji; they take the button's text colour.

## D76 · The user's own wording replaces D75's two lines

User decision (2026-11-11). D75's wording was ours; the user set the final strings:

- Welcome title: "크리스마스의 추억을 함께 남겨요".
- Cream frame caption: "Matthew 5:9".

Do not reword guest-facing copy without the user's own text.

## D77 · A star in the O of SHALOM; a STUDIO SHALOM 2×2 frame

User decisions (2026-11-12): the O of SHALOM holds a four-pointed star, as the O of FOLLOW THE
LIGHTS once did; and a STUDIO SHALOM 2×2 frame is added next to the existing frames (all kept).

- **Star.** The same star (a concave four-pointed sparkle, 0.63 : 1) in every lockup, in the
  letters' own colour. Frames: an extra `<path id="o-star">` in `public/frames/*-lockup.svg`,
  centred in the O's counter (found from the outlined glyph: 297.6, 65.5 in the 422 × 156.13
  lockup) and 36 tall (60 % of the counter). Screen: `components/brand.tsx` draws it over the real
  letter (`.brand-o`, `.brand-o-star` in `app/globals.css`), so the text is still "SHALOM" for
  copy, search and assistive tech. `tests/unit/frames.test.ts` checks every frame lockup has the
  star in the letters' colour; `e2e/shalom-booth.spec.ts` checks the star sits inside the O.
  Not changed: the wordmark painted into the media wall picture (`public/wall/background-v3.jpg`).
- **2×2 frame** (`config/frames/shalom-grid.ts`, id `shalom-grid`): 600 × 750 (4:5, saved
  1200 × 1500), backdrop `#DDBDA1`, four 4:3 photos (252 × 189) on 6 px paper mats, the ink lockup
  (`public/frames/shalom-lockup.svg`, 104 tall) below the photos, then "Christmas Village 2026 ·
  {date}" and "Matthew 5:9" in ink. It meets every frame rule; the size rule now reads "strips 600 ×
  1800, the 2×2 600 × 750". First in the picker; the preselected frame stays the navy strip
  (`DEFAULT_FRAME_ID`), so nothing else changes for a guest who does not pick it.
- The Figma "10 네컷 프레임" (1200 × 1800, lockup at the top, near-square photos) was not copied:
  the photos must be 4:3 (preview = result) and the lockup must sit below the photos (never over a
  face). The 2×2 keeps the Figma idea (four photos in a grid, paper mats, backdrop colour, lockup,
  Matthew 5:9) within those rules.
- **Wall.** A frame that is not a 1:3 strip hangs as a box at the phone card's width (340 px),
  centred on the same clip and never taller than a strip (`framedPhotoBox`, `lib/wall/layout.ts`),
  instead of shrinking inside the strip box. Strips are unchanged.

## D78 · Korean / English booth, and a "이전" (back) step

User decisions (2026-11-12): the SS 01 kiosk flow in Figma goes into the code **without removing
any existing feature** (phone participation, easy mode, staff help, single-shot retake, frame
pick); **no name input** (no personal data, unchanged); the booth gets **Korean and English**.

Most of the Figma SS 01 UX was already in the code (progress, "처음으로" with a confirmation, two
equal wall answers, the selection count, the reset notice on the QR screen). What was missing:

- **Language** is a view, like the screen mode (D67): `lang` in `lib/kiosk/machine.ts`
  (`SET_LANG`, any time; `RESET` returns to Korean, so every guest starts in Korean). The welcome
  screen has a `한국어 · English` switch next to the screen-mode switch. Every guest-facing string
  is in `lib/kiosk/copy.ts`, Korean exactly as before (D76: the user's wording) and English
  written for it; frame and pose names carry `labelEn`. `<html lang>` follows the choice. Staff
  text (help mode, status badges, admin) stays Korean. A unit test checks the English copy has
  every key the Korean has and no Hangul (two deliberate exceptions: the picker's own label and the
  phone page's Korean button name, quoted with its meaning).
- **Back** ("이전", top left of the screen header) is offered only where nothing the guest made is
  lost (`canGoBack`): frame pick → welcome; the camera before the first shot → frame pick (easy
  mode: welcome, it skipped the pick); photo selection → frame. Not during shooting, not after a
  shot exists (a reconnect keeps shots), not from the frame screen after shooting (the session
  video is already closed), never once the frame is final (the upload has started).

Not done: the phone pages (`/p/[token]`, `/m/[token]`) stay Korean only; an English guest scanning
the QR sees Korean there. The English copy was written here, not by the user: it needs the user's
check, like any guest copy.

## D79 · The letter sheet and the wax seal on the booth

User decisions (2026-11-12): the wax seal (a red wax disc with the four-point star, the image the
user made) replaces the old "MT" stamp idea, toned to a matte red so it is not brown and does not
look pasted on; the booth screens look like **letter paper** so the seal belongs to them ("A로
가자": option A of the Figma comparison).

- Every booth screen puts its content on **one sheet of paper** on the backdrop:
  `LetterSheet` in `components/kiosk/ui.tsx` (`.letter-sheet`: `paper`, radius 8, a 1 px `ink`/10
  edge). `BoothScreen` uses it, and so does the welcome screen. The header (back, wordmark,
  progress) and the footer buttons stay on the backdrop, outside the sheet. Paper boxes on the
  sheet (the QR boxes) get a 1 px `ink`/15 edge so paper on paper still reads.
- The **seal is pressed only twice**: on the first screen (the attract screen since D80) and on the QR screen once the QR is real
  (`delivery-ready`). A seal on every screen stops meaning anything; first and last screen are the
  letter's opening and its closing. Not on the "QR 준비 중" or offline screens.
- The seal is **decoration**: `public/brand/wax-seal.webp` (480 px, 27 KB; the Figma filters
  contrast −25, saturation −20, highlights −65, shadows +20 baked in), `alt=""`, `aria-hidden`,
  `pointer-events: none`, at the sheet's bottom-right corner, never over a button and never
  making the page scroll. It is an image, not a brand colour or a gradient in the UI, so the
  token rule stays as it is. It carries no text and no verse.
- iPad portrait (820 × 1180): the welcome cards are a little shorter and the QR box a little
  tighter so the welcome and QR screens fit without scrolling; the "다 받았어요" button is no longer
  full width in portrait, which keeps the sealed corner clear.
- Figma: the KIOSK page has the same sheet on every screen, the seal on 1a, 1b, 1c and 8a.

Not done (fixed later in D81b): the review screen (4) still scrolls on a portrait tablet (it did before; its two-column
photos are tall). The media wall does not use the seal; frames did not either until the letter
frame (D82).

## D80 · "화면을 눌러 시작" comes back as the first screen

User request (2026-11-12): the intro screen with "화면을 눌러 시작" is needed. It was the first
screen until the 2.0 release (#29), which replaced it with the two-choice welcome.

- New phase `attract` in `lib/kiosk/machine.ts`, the initial state and where `RESET` returns.
  Only `OPEN` (a touch anywhere on the screen, or its button) leaves it, to `welcome`; `START` and
  `START_MOBILE` still need `welcome`. A new staff default mode applies at once on `attract` and
  `welcome`. "이전" from the frame pick still goes to `welcome`, not further.
- The screen: one letter sheet with the lockup, "Christmas Village 2026", the one filled button
  "화면을 눌러 시작" (the user's wording) and, small, "Tap the screen to start": nobody has chosen a
  language yet, so it shows both. No progress, no back, no footer.
- The seal moves from the welcome choices to this screen: the guest opens the sealed letter, and
  the QR screen closes it (D79 keeps two seals).
- The idle reset now also runs on the welcome choices: a guest who chose English or the easy view
  and walked away leaves the booth on the attract screen in Korean and the staff default.
- E2E: `openWelcome` in `e2e/helpers.ts` taps through the attract screen; after a reset the specs
  expect `screen-attract`.
- Figma: KIOSK `0 · 화면을 눌러 시작 (인트로 · 봉인)` in the first section, seals removed from 1a–1c.

## D81 · The letter sheet becomes a faded diary page

User request (2026-11-13): make the kiosk screens feel more like a faded diary ("빛 바랜 다이어리").
The brand rules stay: no new colour, no gradient, no glow, one filled button per view.

- `.letter-sheet` (`app/globals.css`): the paper is `paper` with 18 % `backdrop` mixed in
  (`--sheet-faded`), a fine ink grain (`--grain-ink`, an SVG `feTurbulence` data URI, ink at a few
  percent) and faint ruled lines (`--ruled-lines`, `accent` at 12 %, one line every
  `max(40px, 5.6vh)`). Its edge is `accent`/20 instead of `ink`/10. Textures are SVG images, not CSS
  gradients.
- The booth's backdrop gets the same grain (`.kiosk-desk` on the kiosk `<main>`), so the sheet
  sits on a desk instead of a flat colour. Only the booth: admin, phone pages and the wall are
  unchanged.
- Easy mode keeps the faded paper and grain but drops the ruled lines: nothing behind the big type.
- Contrast on the faded sheet: ink 13.5:1, ink/75 6.54:1, accent 6.38:1. Paper boxes on the sheet
  (welcome card, QR box) keep the plain `paper`, so they read as cards laid on the page.
- Figma (ZbeBrS0o5012SNFrGZNyIU, KIOSK page): every `편지지` frame (27) has the same layers:
  `color/paper`, `color/backdrop` at 18 %, a ruled-line image tile (none on 1b, the easy screen),
  a monotone noise effect, and a `color/accent` edge at 20 %.

Not verified: how the grain and lines look on the real booth screen and under the venue's light.

### D81b · Torn edge, tape and photo corners (2026-11-13)

User verdict on the first pass: still "밤티" (a filter over an app, not a diary). User choice: mix
option A (things taped and mounted) with option C (an aged, torn edge).

- The sheet's paper moves to `.letter-sheet::before`, cut by a **torn edge** (SVG mask tiles
  `--torn-*`, 520 px long so the repeat does not show). `::after` tones a **rough rim** just inside
  it with `backdrop` at 30 % (`--rim-*`), the way old paper yellows from the edge. The sheet itself
  is not clipped, so the seal still hangs over its corner. No border.
- **Masking tape** (`Tape`, `.tape`): two strips on the sheet's top corners and one on each QR box
  (delivery and phone upload). `accent` at 20 % with the ink grain, torn ends (`clip-path`). It
  sits at most 4 px above the sheet, never over a button, `aria-hidden`, no pointer events.
- **Photo corners** (`PhotoCorners`, `.photo-corner-*`): album corners in `ink` at 85 % on the
  camera preview and on each photo of the review screen. Those prints are now 4 px corners
  (`rounded-sm`), not cards. No pointer events, so a touch on a photo still works.
- The **review screen** (4) no longer scrolls: six prints in one row on a landscape booth, 3 × 2
  on a portrait tablet (`review-grid`). Before, 4 × 2 (landscape) and 2 × 3 (portrait) pushed
  "이대로 좋아요" below the screen at 1280 × 800 and 820 × 1180. E2E checks 1280 × 800,
  1920 × 1080 and 820 × 1180: every print and the button fully on screen, no scroll.
- Not on: buttons (the welcome choices stay as they are), easy mode differences (tape and corners
  show in both modes), frames, phone pages, the wall.
- Figma KIOSK: every `편지지` holds a `종이 (찢긴 가장자리)` vector (paper, backdrop 18 %, ruled-line
  tile except 1b, 10 px inside rim stroke backdrop 30 %, noise) and two `테이프` vectors; the QR
  boxes on 8a and M1 have `테이프 · 가운데`; the camera previews (3b–3d) and the six photos of 4 have
  `사진 모서리` vectors.

## D82 · The STUDIO SHALOM letter set: frames for 1 to 6 photos

User request (2026-11-13): keep improving the frames already made in the STUDIO SHALOM version, and
add trendy photo-booth templates that are not only four-cut: one, two, three and six photos too.

- **One idea for the set: things you put in an envelope.** The booth is already a letter (D79), so
  each new frame is a paper object of its own size, not the same strip with fewer photos. Picker
  order: the 2×2 (D77) first, then the set by number of photos, then Template A–D. The preselected
  frame stays the navy strip.

  | id                 | 이름       | 사진 | 크기 (저장은 2배) | 모양                                                        |
  | ------------------ | ---------- | ---- | ----------------- | ----------------------------------------------------------- |
  | `shalom-single`    | 한 장      | 1    | 600 × 750         | 종이 위 사진 한 장, 아래 가는 선과 행사·날짜 한 줄          |
  | `shalom-postcard`  | 엽서       | 2    | 900 × 600 (가로)  | 사진 두 장 나란히, 아래 POST CARD 글과 별 우표(Matthew 5:9) |
  | `shalom-film`      | 필름       | 3    | 600 × 1500        | 짙은 갈색 필름, 양옆 구멍, 사진마다 01·02·03 번호           |
  | `shalom-letter`    | 편지       | 4    | 600 × 1800        | 가는 테두리 편지지에 네 장, 로고 옆 밀랍 봉인               |
  | `shalom-highlight` | 하이라이트 | 5    | 600 × 1050        | 큰 사진 한 장 + 작은 사진 넷, 종이 매트                     |
  | `shalom-stamps`    | 우표       | 6    | 600 × 960         | 톱니 우표 여섯 장(No.01–06), 2열 3줄                        |

- **Rules kept.** Every slot is 4:3 (preview = result), square-cornered; the lockup is below the last
  photo, ≥ 38 % of the width and ≥ 80 px tall, centred; colours are only the five brand tokens
  (`backdrop`, `paper`, `ink`, `button`, `accent`), no gradient, no glow. A unit test checks the
  set uses only those colours and that no image decoration (seal, star) covers a photo.
- **New assets.** `public/frames/shalom-lockup-paper.svg` (the same lockup in `paper`, divider in
  `backdrop`, for the dark film), `public/frames/shalom-star-ink.svg` (the O-star alone, for the
  postcard stamp), `public/frames/wax-seal.webp` (a copy of `public/brand/wax-seal.webp`: frame
  assets all live under `/frames/`).
- **The seal on a frame.** D79 kept the seal off frames. The letter frame now carries it, at the
  foot beside the lockup, because a letter is where a seal belongs and the user's own Figma frame
  ("10 네컷 프레임 · 구절 있음") already presses one there. The booth screens still show it only on
  the attract and QR screens; the seal is decoration in the image, not a colour token.
- **Type.** Canvas text is Noto Sans KR only, so the set keeps to three caption styles: 600/13
  labels, 600/15 headings, 500/15 body (the 2×2 captions moved to the same 600/13). Figma has no
  Noto Sans KR SemiBold; Figma "Bold" stands for code 600.
- **Retired.** The plain strips `two-stars`, `three-moments`, `five-lights`, `six-lights` (old
  navy/gold colours, photos floating in a 600 × 1800 strip) are gone from the picker. Their ids
  stay in `RETIRED_FRAME_IDS`, so an upload waiting in a kiosk queue is still accepted.
- **Wall.** Nothing new: every non-strip frame hangs as a box at the phone-card width
  (`framedPhotoBox`, D77). The landscape postcard hangs 340 × 227.
- Figma: SS 02 page, "편지 세트" row (`20`–`25`), at the saved 2× size, editable layers.

User decision (2026-11-13): the seal on the letter frame stays, and the six names are final.

Not verified: how the 13 px captions (26 px in the saved file) read on a real phone, and the set on
the real media wall screen.

## D83 · Landscape frames: ticket, card, Advent calendar

User request (2026-11-13): pretty landscape frames too ("가로 프레임도 이쁜것도").

| id              | 이름        | 사진 | 크기 (저장은 2배) | 모양                                                                                  |
| --------------- | ----------- | ---- | ----------------- | ------------------------------------------------------------------------------------- |
| `shalom-ticket` | 티켓        | 3    | 960 × 470         | 둥근 종이 티켓, 사진 셋 한 줄, 양옆 홈과 점선 절취선, 아래 ADMIT ONE·날짜             |
| `shalom-card`   | 카드        | 4    | 1000 × 720        | 펼친 크리스마스 카드: 가운데 2×2, 양옆 여백에 행사명·별·날짜·Matthew 5:9, 가는 테두리 |
| `shalom-advent` | 대림절 달력 | 6    | 900 × 700         | 대림절 달력 문 여섯 개(DEC 01·06·12·18·24·25), 25일 문만 짙은 색                      |

- Same rules as D82: 4:3 slots, the lockup below the last photo, centred, ≥ 38 % of the width (so a
  landscape frame needs a wide foot: 136–142 px tall at 1×), brand tokens only (the Christmas door
  uses `button`), captions in the D82 type styles. The side margins carry the small captions so the
  foot holds only the lockup.
- Picker: after the letter set, before Template A–D. Wall: `framedPhotoBox` hangs them at the
  phone-card width (340 px wide).
- New frame words: "ADMIT ONE", "No. {date}", "DEC 01"–"DEC 25", "MERRY CHRISTMAS". Written here, not
  by the user: they need the user's check, like any guest copy.
- Figma: not drawn yet (SS 02 has the D82 row only).

## D84 · /admin opens with the kiosk enrollment password; the session is its own

User decision (2026-11-13, non-negotiable): the administrator password is the **same** value as
booth enrollment, `KIOSK_ENROLL_SECRET`. No `ADMIN_PASSWORD`, no email step, no second PIN in the
main flow: open `/admin`, type the password, press 관리자 화면 열기.

- **One credential, separate sessions.** `POST /api/admin/auth/password` issues an HttpOnly,
  SameSite=Lax cookie `ftl_admin` (`lib/staff-auth/shared.ts`): `a1.<issuedAt>.<expiresAt>.<hmac>`,
  12 hours (`ADMIN_SESSION_HOURS`). Its MAC key is derived from `KIOSK_SESSION_SECRET` with an
  admin-only label **and the password itself**, so (a) a kiosk cookie or a hub PIN cookie can never
  verify as an administrator, and the other way round, and (b) changing either secret ends every
  administrator session at once. Kiosk routes never read `ftl_admin`; staff routes never read
  `ftl_kiosk`. Enrolling a booth sets no administrator cookie; logging in enrolls nothing.
- **Who it acts as.** Everyone who knows the password is the same fixed identity,
  `SHARED_OPERATOR` (id `5ca1ab1e-0000-4000-8000-000000000001`, shown as 공용 관리자). It is not a
  row in the staff list (nothing to deactivate, no PIN, nobody to impersonate); the audit log
  stores that id for every action taken through a shared session.
- **Checks.** Constant-time comparison (`safeEqual`), same-origin + JSON only, the password is
  never logged, echoed or stored in the browser (the field is cleared after every attempt). Limits
  per client address: 30 attempts and 8 wrong passwords per 15 minutes. There is deliberately no
  global lock: it would let anyone on the internet lock the operators out by guessing.
- **A short password is refused for /admin** (< 12 characters, `sharedAdminProblem`): it still
  enrolls booths, the login page says why, and the personal login is all that is offered.
- **The personal staff login stays as a fallback**, one link from the login page
  (`/admin/login?staff=1`): email code on the cloud, name + PIN on the hub. It is still needed for
  booth help mode on the hub (D59 checks a staff PIN) and it is the only way in when no usable
  password is configured.
- **Accepted trade-offs (the user's).** Anyone who can enroll a booth can now moderate, delete and
  change settings. The audit log says _that_ the shared operator did something, not _which
  person_. Sign-out clears the cookie in that browser; a copied cookie stays valid until it
  expires (≤ 12 h) or a secret is rotated, because the session is stateless. Rotate
  `KIOSK_ENROLL_SECRET` if the password leaks: that also means re-typing it for new booth
  enrollments, while already-enrolled booths keep working (their cookie does not depend on it).

## D85 · The media wall has themes; a theme is data

The wall was still the FOLLOW THE LIGHTS night picture with a new wordmark. The current Figma
(`SS 03 · 미디어월 시안 — The Wall of Peace`) holds eight STUDIO SHALOM backgrounds and an empty
"최종 확인용 캔버스": nothing had been chosen, and nothing was in code.

- **A theme is one entry in `config/wall-themes.ts`** (`WallTheme`, `lib/wall/themes.ts`): id,
  staff name, Figma source frame, a bundled 3840 × 1080 picture and 640 × 180 preview, a fallback
  colour, the hang line (`y = y0 − curve·(x − midX)²`), the strip box, the slots, how a photo is
  held (a drawn wooden peg, or pegs already in the picture), an optional drawn twine, the widest
  box for non-strip photos, where the wordmark goes, low-spec slots. The renderer
  (`components/wall`) never knows a theme by name.
- **Nine themes.** Eight from Figma — S01 눈 덮인 예배당, S02 성탄의 별, S03 평화의 벽, S04
  베들레헴 (3:1, cut to 32:9 by `scripts/wall-backgrounds.mjs`), C01–C04 해안 창가 (32:9) — plus
  the old night scene as `night-window`, marked `legacy`: selectable, never the default.
- **Slots are measured in each picture** and keep clear of what the picture is about (the chapel,
  Bethlehem and the manger, the setting sun, the cross) and of the lantern and candles. S02/S04
  have eight pegs painted in; photos hang from every other peg so a wide photo never touches its
  neighbour. C03's photos hang from its painted string of lights. C01/C02/C04 have nothing to hang
  from, so the app draws a twine across the window.
- **Every format keeps its proportions**: 1:3 strips in the strip box; 2×2, single, landscape
  ticket/card/calendar in a box up to the theme's `wideMax` (`framedPhotoBox`); phone photos on
  their card. `object-fit: contain` everywhere; nothing is stretched or cropped.
  `tests/unit/wall-themes.test.ts` checks every theme × every frame: inside the picture, ≥ 30 px
  between neighbours, the wordmark never behind a photo.
- **The wordmark is real text** (`STUDIO SHALOM | 평화의 벽`) placed per theme where no photo
  reaches; on a picture with no calm spot it sits on a small paper tag.
- **Staff choose in /admin → 설정 → 미디어월 배경**: preview cards, the active theme, optional
  rotation between ticked themes every 5–120 minutes, one-tap reset. Stored as
  `event_settings.wall_look` (jsonb), one audited settings call. The feed names the theme, so every
  wall follows within one poll (≤ 5 s) with a cross-fade, and rotation is a function of the clock
  alone (`activeThemeId`): all displays agree, a reload changes nothing. Changing the look never
  touches photos, moderation or the booth.
- **Default: `peace-wall` (S03). Chosen by Claude, not by the user**: the plain plaster wall is
  named after the brand line 평화의 벽 and is the calmest backdrop for photos. The user confirms or
  changes it in 설정.
- **No ambient animation.** A still picture is the design; photos swing in and out as before,
  fades only in low-spec mode (`?lite=1`) and with `prefers-reduced-motion`.
- **Known limit: the originals are about 2048 px wide.** On a 3840-px LED they are enlarged 1.9×
  (Lanczos resampling, no added detail). A sharper original replaces the file without touching the
  numbers if the composition is the same.

## D86 · The wall address needs no enrollment; what it may show is decided per photo

User requirement: `https://studio-shalom-wall.vercel.app` opens the wall at once: no code, no
device password, no enrollment form. But an address on the internet is not the screen at the
venue, and "이 사진을 미디어월에 띄워도 될까요?" was only ever asked about that screen.

- **The page is open; the feed decides.** `/wall` renders for anyone. `/api/wall/feed` and the
  image proxy classify each request (`lib/wall/audience.ts`): a valid kiosk cookie is an enrolled
  venue **display** and gets what it always got; anything else (no cookie, forged, expired,
  revoked) is the **public** audience. Being public is not an error and grants nothing else.
- **Public audience = public-scope consent only.** `photos.wall_public` (default false) is set
  only by the consent transition, only together with a YES, and only when (a) the booth or phone
  page showed the public-wall line and said so (`scope: "public"` / `x-wall-scope: public`) and
  (b) staff have the public wall switched on at that moment. A NO always clears it. Staff actions
  never touch it. The anonymous feed reads `wall_public_photos` (the wall rule AND `wall_public`);
  the image route re-checks the row on every request.
- **Default off, and old photos stay venue-only.** `event_settings.wall_public` starts false: an
  anonymous viewer then gets the scene and no photo ids at all. Every photo taken before this
  change, or while the switch was off, has `wall_public = false` for good: nothing can widen a
  consent after the fact. They still appear on an enrolled display.
- **The switch is a staff decision with a confirmation** (/admin → 설정 → 공개 미디어월). Turning
  it on makes the booth add one line to the consent screen, "미디어월은 행사장 화면과 온라인
  주소에서 함께 보여요." (written by Claude, pending the user's wording, D76), within one
  heartbeat (≤ 1 min); the phone page shows the same line. Turning it off stops sending photos to
  anonymous viewers at once and keeps the consent records.
- **Anonymous viewers only read.** `/api/wall/shown` (exposure log, show-now) and the heartbeat
  still need a kiosk session (401 otherwise); the public feed is always newest-first and ignores
  `?on=`, so nothing an anonymous browser sends can change the rotation, exposure counts or
  anything staff see. An enrolled display keeps the fair rotation (D46).
- **Everything else is unchanged for both audiences**: moderation, PAUSE WALL, the holding screen
  and opening hours apply on the server; hides and deletes leave within one poll; ids and frame
  ids only, `no-store`, no storage paths, tokens or kiosk ids; rate limits per display / per
  address.
- **Hub mode.** Consent and moderation never go to the cloud (D40), so with a hub the cloud wall
  address shows the scene with no photos; the venue wall is the hub's `/wall`. Phone photos the
  hub imports from the cloud inbox are venue scope.
- **Cost to know about.** Each open wall polls every 5 s and is not cached (a hide must leave in
  one poll). Many people keeping the public address open means that many function calls a minute.
- This replaces "the wall display is an enrolled device" (D36) for _viewing_. Enrollment remains,
  for the screen that should show every approved photo and report what it showed.

## D87 · STUDIO SHALOM addresses: add the new names, keep the old ones working

Wanted: `https://studio-shalom.vercel.app` (booth, staff, guest links) and
`https://studio-shalom-wall.vercel.app` (wall), on the same Vercel project, database and code.

- **Checked 2026-11-13:** both new names answer `404 DEPLOYMENT_NOT_FOUND` (not attached to any
  deployment, so they are free to claim); `follow-the-lights.vercel.app` and
  `follow-the-lights-wall.vercel.app` serve the current production.
- **Not done here: attaching the names and changing the variables.** The Vercel connection of this
  session cannot see the `follow-the-lights` project and the stored API token is rejected, so the
  steps are written out in `docs/DEPLOYMENT.md` "10".
- **No code change is needed to serve two booth names or two wall names.** `WALL_HOSTS` is already
  a list; CSRF checks accept the request's own host; guest tokens, phone-upload tokens and session
  cookies do not contain a host. So the migration is additive:
  `PUBLIC_BASE_URL=https://studio-shalom.vercel.app` (new QR codes),
  `WALL_HOSTS=studio-shalom-wall.vercel.app,follow-the-lights-wall.vercel.app`.
- **The old names are kept, not redirected.** A QR printed on a phone screen yesterday points at
  the old booth name and must keep opening for its 72 hours; a booth enrolled on the old name has
  a host-only cookie and would have to be enrolled again on the new one. Redirecting the old booth
  name would break both, for a cosmetic gain. Old _wall_ name: its `/admin`, `/kiosk`, `/p/…`,
  `/m/…` go to the new booth name as before (D68), and `/` stays the wall.
- **No loops:** a wall host never redirects to itself (`wallHostRedirects` skips the booth host),
  and the booth host has no redirects at all (`tests/unit/wall-host.test.ts`).
- **Internal names stay** (`FTL_*`, `ftl_*`, IndexedDB `follow-the-lights`, the Vercel project
  name, the Supabase `project_id`): renaming them loses queued uploads or breaks deployed hubs.

## D88 · The booth has one layout system, sized from the booth's own box

The owner ran the booth on an iPad Air 4 (Safari, 820 × 1180 and 1180 × 820) and found it broken:
proportions off, buttons of several sizes, cramped or empty screens. A baseline capture of 11
viewports × 29 screens showed why: screens were sized from `vh`/`vw` with fixed minimums, so most
of them were taller than a tablet and the page scrolled (frame choice by up to 265 px, with the
footer off screen and the main button drawn over the cards), and five different button formulas
were in use. Two of the defects were functional: the invisible staff-help corner lay on top of
"이전" on portrait tablets, and a scrolled screen carried its scroll position into the next one.

- **One box, one scroll area.** `main.kiosk-root` is exactly the viewport (`100dvh`, `100vh`
  fallback), never scrolls, and is a size container. `.kiosk-scroll` inside it is the only scroll
  area; every new screen starts at its top.
- **Two units, a handful of tokens.** `--bw` / `--bh` are 1 % of the booth's width and height
  (container units, viewport units as fallback). Space (`--booth-pad`, `--sheet-pad-*`,
  `--gap-*`), type (`--fs-title`, `--fs-lead`, `--fs-caption`), controls (`--btn-*`, `--ctl-*`)
  and decoration (`--seal`, `--qr`) are all `clamp(floor, min(k·--bh, k·--bw), ceiling)`. Easy
  mode overrides the same tokens; it has no layout of its own (D67).
- **Three compositions, chosen by shape, not by device name**: wide
  (`min-aspect-ratio: 5/4`: the picture beside the controls), tall (one column), short
  (`max-height: 759px`: compact buttons). No user-agent sniffing.
- **Pictures take the room that is left**: the camera preview is `min(100cqw, 100cqh × 4/3)` of
  its stage, the six-print grid computes its width from the stage height, frames are shown whole
  with `object-fit: contain`. Preview = result still holds (4:3, mirrored).
- **Two button sizes, one shape.** L (`.booth-btn-primary` / `-secondary`): at least 80 px tall,
  or 64–80 px when the booth is under 760 px tall. M (`.booth-btn-m`, chrome, segmented): at least
  52 px. Pills, an `:active` state that sinks and darkens, `touch-action: manipulation`, labels
  that wrap instead of clipping. Nothing depends on hover.
- **When the screen is too short** (a software keyboard, Safari toolbars, 1024 × 560): gaps shrink
  first, type and targets stop at their floors, then the screen grows and scrolls inside the booth
  with a hint. An action is never clipped.
- **Safe areas**: padding is `max(token, env(safe-area-inset-*))`; `/kiosk` sets
  `viewport-fit=cover`. Zoom is not disabled.
- **Two screens changed composition** (Figma and D81b said otherwise): frame choice is one large
  preview plus small tiles for every frame (no inner scrolling list); photo review on a wide
  screen is 3 × 2 beside the title and button, not six in one row.
- **Around the layout**: a finger tap in the first 350 ms of a new screen is ignored
  (`lib/kiosk/tap-guard.ts`: a double tap no longer presses the button that appears under the
  finger; touch and pen only). The camera is taken again when the page returns from the background
  (`lib/kiosk/camera-recovery.ts`), and a stream that arrives after the guest has left is stopped
  (`BrowserCamera`). The staff-help corner is hit-tested on the window instead of being an
  overlaid button.
- **Checked by** `e2e/tablet-matrix.spec.ts`: whole sessions at 820 × 1180, 1180 × 820,
  768 × 1024, 1024 × 768, 600 × 960 and 820 × 1060, easy mode at the two iPad Air sizes, rotation,
  a 700 × 460 scroll fallback, a refused camera, a double tap. At every screen: no sideways
  overflow, every control on screen or scrollable to and hit by a touch at its centre, no
  overlaps, no tape or seal on a control, targets ≥ 48 px, 4:3 preview, whole frames, a square
  fully visible QR.
- **Not verified**: anything on a real iPad or in Safari/WebKit. `dvh`, safe-area insets,
  container queries, `@property` and Safari's camera behaviour in the background were only run in
  Chromium at tablet sizes. Full fidelity needs Safari 16.4 or later; older versions get the
  viewport-unit fallbacks, which were written but not run.
- **Left as is**: the idle-warning bar covers the footer while it shows (the first touch
  dismisses it); the staff help panel and `/kiosk/enroll` were not restyled; strip frames leave
  wide empty paper beside the preview on the frame and consent screens.

## D89 · The easy screen mode is removed; the booth speaks Chinese

User decision (2026-11-14): "간편 모드는 그냥 날리자. 대신 중국어를 추가하자."

- **Removed (D67):** the guest's "기본 화면 / 간편 화면" switch, the staff setting 관리자 → 설정 →
  부스 시작 화면 and `PATCH kioskDefaultMode`, `mode` / `defaultMode` / `SET_MODE` /
  `SET_DEFAULT_MODE` / `easyStep` / `EASY_MIN_COUNTDOWN` in `lib/kiosk/machine.ts`, all `.kiosk-easy`
  and `booth-easy-*` CSS, the easy copy, and the easy E2E specs. The booth has one screen; the idle
  reset is one length. The footer now holds only "처음으로", and only where it makes sense.
- **Kept on purpose (expand / contract):** the database column `event_settings.kiosk_default_mode`
  and the `p_kiosk_default_mode` argument of `ftl_settings_update`. Code still running during a
  deploy reads and passes them; the new code passes `null`. A later migration drops both once no
  old code is live. The heartbeat no longer returns `kioskDefaultMode`; the old booth code ignores
  a missing value.
- **Chinese (Simplified, 简体中文):** `KioskLang` is `ko | en | zh`. The welcome screen has a third
  language button "中文"; the attract screen shows the start line in all three languages. Every
  guest string is in `lib/kiosk/copy.ts` (Claude's translation, **not yet checked by a Chinese
  speaker**). Frames carry `labelZh`, poses `labelZh`; `localizedLabel` picks the name. The phone
  page's button "미디어월로 보내기" stays Korean on the phone page and is quoted with its meaning,
  as in English. The phone page and the guest download page are not translated here (not asked).
- **Rendering:** `<html lang>` becomes `zh-Hans` (`HTML_LANG`), `@fontsource-variable/noto-sans-sc`
  is bundled (OFL, loaded per glyph range, so the hub works offline), `:lang(zh-Hans)` puts it
  first in `--font-sans` and turns off `word-break: keep-all` (it would stop Han text from
  wrapping). Frame images keep their Korean/English text.
- **Checked by:** unit (copy shape for all three languages, Han characters in every Chinese
  string, no Korean left except the quoted phone button, frame and pose labels), E2E whole Chinese
  session at the two iPad Air sizes in `e2e/tablet-matrix.spec.ts`, and `e2e/shalom-booth.spec.ts`.

## D90 · The macOS wall opens on the second display by itself and keeps the Mac awake

Context: the media wall will run on the church's iMac, with the LED (or TV) as its second display.
`start-wall.command` opened Chrome in kiosk mode without saying where, so the wall would most
likely cover the iMac's own screen and leave the LED on the desktop; and only a runbook line kept
the iMac from sleeping.

- **Which screen:** before every (re)open the launcher runs `ops/wall-screen.js` with
  `osascript -l JavaScript` (built into macOS, no install). It reads `NSScreen.screens` and passes
  the chosen screen to Chrome as `--window-position` / `--window-size`; kiosk mode then fills that
  screen. Default `auto`: the largest screen that is not the main (menu bar) one, or the main
  screen when it is alone. The optional second line of `wall-hub.txt` overrides it:
  `screen=main` or `screen=x,y` (a point on the wanted screen). If the screens cannot be read the
  launcher opens as before, on the main screen. The pure choice (`pickScreen`) is unit tested
  (`tests/unit/wall-screen.test.ts`).
- **Any resolution:** the launcher passes no size to the page. The wall already fits its 3840 ×
  1080 scene into whatever window it gets (D65: no stretching; bands top/bottom or sides). Filling
  a screen of another aspect ratio without bands needs a scene designed for that ratio; not done.
- **Awake:** `caffeinate -dimsu -w <launcher pid>` keeps the display and the Mac awake while the
  launcher window is open, and stops with it.
- **Windows unchanged:** `start-wall.ps1` still opens on the primary screen; there the wall PC is
  expected to have the LED as its only or primary display.
- **Not verified:** nothing here has run on a Mac. In particular, that Chrome's kiosk window honours
  `--window-position` on macOS with the profile's saved window state, and the macOS setting
  "Displays have separate Spaces" (on is expected), need the iMac (`docs/DEVICE_ACCEPTANCE.md` D12–D15).

## D91 · A theme can be cut again for another screen shape; the wall picks the closest

Context: the media wall at 성안교회 is the church's mission board, 3096 × 1290 (2.4:1), driven as
the iMac's second display (D90). The wall scene is 3840 × 1080 (3.56:1). Fitted without
stretching (D65) it would fill 3096 × 871 and leave a third of the board as bands, photos at 81 %.
The user asked for any screen shape to apply by itself.

- **Data, not a fork:** a theme may carry `variants`, each a full look (picture, scene, low-spec
  slots, rope, wordmark, empty-wall line). `recutTheme` derives one from the theme's own numbers
  and the cut (`x' = scale · x − left`, `y' = scale · (y + top)`); nothing is measured again, so
  the designer's placement survives. Photos keep their pixel size. Slots whose widest photo
  would leave the picture are dropped.
- **Choice:** `fitTheme(theme, width / height)` takes the theme or the variant closest in shape
  (log ratio). The shape is `WALL_CANVAS` / `?canvas=` if set, else the window. The server, the
  feed, staff settings and rotation still speak theme ids only; the cut is a view. The picture
  fading out during a theme change is cut for the same shape and never stretched.
- **2.4:1 board cuts:** only the four 3:1 originals (S01–S04, 2048 × 682) have the height: they are
  scaled to 1290 rows and cut to 3096 columns (`scripts/wall-backgrounds.mjs` `board`). Three keep
  the right edge of the original so the cross (and the chapel) stay whole; star-of-peace cannot
  keep the cross with four free pegs, so its cut leaves the cross out entirely. Bethlehem hangs on
  the other four pegs (its first is cut off; positions measured in the picture). Each board cut
  hangs four photos. The four 32:9 originals (C01–C04) are too short and keep bands on a board:
  the user's choice (2026-11-14).
- **Checked by** `tests/unit/wall-themes.test.ts` (every rule of every theme also on every cut;
  the line maps through the cut; script and config cut at the same place) and
  `e2e/wall-themes.spec.ts` (a 2.4:1 window: board cut fills it, a 32:9 theme keeps bands).
- **Not covered:** an LED controller that takes a standard signal (1920 × 1080, 3840 × 2160) and
  shows only a region of it. The wall centres its scene in the window; if the board shows, for
  example, only the top-left 3096 × 1290 of a larger signal, an offset setting is still needed.

## D92 · Staff set the wall's pace: how long a photo stays up, and a half-life

The owner asked (2026-11-14) to set, easily and from /admin, how long a photo is shown on the
media wall and a half-life for photos on it.

- **Two settings in 설정 → 미디어월 사진 속도.** 한 장이 떠 있는 시간 (5–120 s, default 14 s, what
  `WALL_CONFIG.visibleMs` was) and 반감기 (0–1440 min, default 0 = off). Presets in two selects, a
  sentence that says what the current choice does, one save button, one reset.
- **Half-life = share, not expiry.** A photo's share of the wall is `2^(−age / half-life)`, age
  counted from when it was taken (`ageWeight`, `lib/wall/rotation.ts`): one half-life older, half
  as many turns. No photo ever leaves the wall because of it; removing a photo stays a staff
  action (hide, delete) or retention.
- **Where it acts.** Hub (`ordering: "fair"`): step 3 of `rotationOrder` compares exposures divided
  by the share; show-now and never-shown photos still come first, in the same order as before.
  Cloud and the public audience (`ordering: "newest"`): the wall's scheduler counts share-weighted
  turns per photo and takes the lowest, with the same cooldown as before. A photo that joins
  late starts level with the least-shown one.
- **Off is exactly the old behaviour**, so F1–F6 (ARCHITECTURE 1.7) hold as written with the
  half-life off. With it on, F4 ("counts differ by at most 1") is deliberately given up between
  photos of different ages and still holds between photos of the same share. With few photos the
  60 s cooldown and the number of slots decide before the shares do.
- **Stored inside `event_settings.wall_look`** (`showSeconds`, `halfLifeMinutes`), sent by the
  feed as `pace`. No migration: the look is already one audited jsonb setting, and a look stored
  before D92 reads as the defaults. `POST /api/admin/settings {"wallPace": {...}}` changes only the
  pace; saving a background keeps the pace. Both audiences get the same pace.
- **Not changed**: which photos may be shown (moderation, consent, `wall_public`), enter and exit
  animations (1.5 s each), the 60 s cooldown, the 5 s poll.
- **Not verified**: how any of this feels on the real LED with real numbers of photos.

## D93 · Phone photos go into the booth's frames

User request (2026-11-14): "내 사진으로 참여하기" sent one bare photo, while the booth puts its
photos in a frame. "내 사진에서 올리는거는 템플릿 적용하는게 없어. 빨랑 고쳐", and both more
photos and a frame are fine.

- **The phone does what the booth does.** The guest picks 1 to 6 photos (`MOBILE_UPLOAD_CONFIG.
maxPhotos`; more are cut to the first six and the page says so), chooses one of the current booth
  frames for that many photos (`mobileFramesFor`, picker order; the first is preselected, and with
  one frame for that count there is nothing to choose), can cycle the photo order, and sees the
  composed picture before consenting. Composition is `composeFrame` with the same frame data, fonts
  and pictures, at `KIOSK_CONFIG.outputScale`: preview = result. Every picked photo is shrunk to
  `sourceLongEdge` as soon as it is decoded so six camera photos never sit in memory at once.
- **Still one picture per QR.** The upload is the composite, one photo row, the QR's session id.
  Nothing else about D66 changes: consent, PENDING, human moderation, no guest link, no video.
- **The frame is in the stored id**: `phone-<booth frame id>` (no schema change; the
  `^[a-z0-9-]{1,64}$` check holds and no booth frame id starts with `phone-` or is `photo`, a unit
  test checks both). `isMobilePhoto` is now a prefix test; the hub inbox lists by prefix
  (`frameIdPrefix`) and the cloud's inbox list carries `frameId` down to the hub. A frame id the hub
  does not know is taken in as `phone-photo` rather than refused.
- **The server checks it**: `x-frame-id` must be a current booth frame (not retired), and the
  re-encoded picture must have that frame's proportions within 1 %, else `400 frame`. A framed
  picture is kept at up to `framedLongEdge` (3600, the strip at 2×) instead of the plain 2048.
  No header = a page from before D93: stored as `phone-photo`, exactly as before.
- **Wall and staff**: a framed phone photo hangs in its frame's box like a booth photo
  (`framedPhotoFrame`); only `phone-photo` keeps the card. Staff see "휴대폰 사진 · <frame name>".
- **Booth copy**: step 2 of the QR screen now says "열린 화면에서 사진을 1~6장 고르고 틀을 골라요" (English and Chinese to match).
  Written by Claude, pending the user's wording (D76), like the new phone-page lines.

Not verified: composing a 1200 × 3600 picture on a real iPhone/Android (memory, time), HEIC from a
multi-photo pick on iOS Safari, and the photo order control with real guests.

## D94 · The wall clothespin is the user's picture, and a clip is placed by its own numbers

- **Why:** on the LED wall the old peg (`peg-wood.svg`, seven flat rectangles) read as cheap, and
  it was drawn 20 px too high: `Clip` measured from the strip top although its box starts at the
  line, so the peg floated above the line instead of holding the photo.
- **Picture:** the user's wooden clothespin (transparent PNG, 793 × 1983), cut to the wood
  (323 × 1975), faint fringe removed, saved as `public/wall/peg-wood.webp` (105 × 640, about 28 KB).
- **Placement is data:** `hang: WallClip` = `{ image, width, height, centerX, lineY }`
  (`lib/wall/themes.ts`). `Clip` draws it with its top `lineY` above the line. The peg is drawn
  23 × 140 with the line at the top of its notch (the photo's weight pulls it down), so the jaw ends
  30 px under the line, 10 px over the strip top. The legacy brass clip (`night-window`) keeps
  exactly where it was drawn (`lineY` 28.8).
- **Checked by:** `tests/unit/wall-themes.test.ts` (the wordmark is clear of every photo plus its
  clip's real reach; a clip reaches below the strip top and stays inside the picture) and the six
  theme screenshots from `e2e/wall-themes.spec.ts` (`SCREENSHOTS=1`).

## D95 · AI-assisted review: the AI may approve what is clearly fine; everything else is still a person's

**Decided by the user (2026-11-14, the "AI photo moderation" mission brief).** This reverses the
standing rule "Moderation is human. No AI moderation." (PRD non-goals, CLAUDE.md). The reason given:
photos should reach the wall shortly after a guest says yes, at a live event with one or two
volunteers, without anything unsuitable getting there.

What changed, and what did not:

- **The moderation state machine is untouched.** `lib/ops/moderation.ts`, the staff actions, the
  wall rule (`APPROVED AND wall_consent AND not deleted`), the feed, the image proxy and the
  emergency switches are exactly as before. The AI's opinion is a second, separate record on the
  photo (`ai_status`), never a moderation state.
- **One new way to APPROVED**, and only one: `AiReviewRepository.complete` with outcome SAFE
  (`ftl_ai_complete` on Supabase). It is a single atomic call that also writes the audit event
  (`ai_approve`, actor `system`), and it only applies to a row that is still PENDING, has wall
  consent, is not deleted, holds the caller's claim, while the event is in `auto` mode. There is
  no API route that accepts a verdict.
- **Fail closed, everywhere.** Unsafe, unsure, a contradictory or unreadable answer, a timeout, a
  rate limit, an outage, a spent daily budget, a missing configuration, a storage error, a
  function killed half-way: the photo stays PENDING and private, and a person decides. The AI
  never rejects, hides or deletes: a wrongly flagged family photo must not be lost to a machine.
- **A person always wins.** A queued photo that leaves PENDING is out of the AI's hands (row
  trigger `photos_guard`; the same rule in the memory backend). A late answer finds no claim. A
  rejected-then-reopened photo is never auto-approved. A hidden photo can only be restored by a
  person.
- **Two modes, no third.** `moderationMode`: `manual` (default) or `auto`. There is no mode without
  review, and the database refuses any other value. Submissions pause and blackout are the
  existing switches (`pauseSubmissions`, `pauseWall` / `showHoldingScreen`); no second
  operating-mode system was added.
- **Consent covers it or it does not happen.** With `auto` on, the booth consent screen says,
  before the answer, that the photo is sent to an outside AI service. Only a yes given with that
  line on screen is queued (`aiNotice: true` on the consent request, kept by the offline consent
  queue), the same pattern as the public wall (D86).
- **Phone uploads (D66) are always reviewed by a person.** They can be any picture from a camera
  roll, not a live capture in a staffed booth, and the phone page carries no AI notice.
- **Only a small copy leaves the server**: our own re-encoded JPEG (long edge 1024 px, no
  metadata) and a fixed prompt. No ids, no session, no event name. The provider's free text is
  never stored or logged; the vocabulary is a fixed list of category codes.
- **The queue is the photo row** (QUEUED, claimed with a lease, finished with a compare-and-set),
  so nothing depends on an in-memory queue or an unawaited promise. It is driven by the consent
  request itself (`after()`), by requests that happen anyway during an event (an enrolled wall's
  feed poll, booth heartbeats, the booth's status poll, the staff pages), by
  `/api/cron/ai-review`, and on the hub by a timer.
- **Provider.** Primary: Cloudflare Workers AI through an OpenAI-style chat adapter (free tier, no
  card, documented no-training and no-retention), model id set by the operator. Alternative:
  Gemini API on the **paid** tier only; the free tier may train on submitted content and is
  refused by configuration. Neither was called from this session (the environment blocks the
  hosts and has no key), so model quality, latency and quota are unverified. Details and evidence
  grades: `docs/AI_MODERATION.md` section 2.
- **A wrong AI setting never stops the booth.** Unlike every other server setting it is not a
  `ConfigError`: the AI is switched off and the reason is shown on `/admin`.

Not decided here, and blocking activation: the legal basis for sending photos to a provider
abroad (개인정보 보호법 제28조의8), guardian consent for children under 14 (제22조의2), the
processor disclosure (제26조), and the final wording of the booth notice (D76). The code ships
with the mode off and no provider configured.

Why not auto-reject on UNSAFE: the cost of a false "unsafe" is a volunteer's tap; the cost of an
automatic rejection of an ordinary family photo is a guest told "no" by a machine, with nobody
having looked. Why not a separate jobs table: the row already has everything a job needs, and a
second table is a second thing to keep consistent with moderation.

## D96 · The booth does not announce the AI check; it tells guests that staff can hide a photo

**Decided by the user (2026-11-14), after D95 was merged:** "AI 관련해서 굳이 사람들한테 말할 필요는 없을
듯. 대신, 사진의 경우 관리자에 의해 숨김처리 가능함을 알리는게 나을것같애."

- **Removed:** the consent-screen line about the outside AI service, and with it the `aiNotice` flag
  on the consent request, in the booth's offline consent queue and in `sendWallConsent`. D95 queued
  a photo only when the guest had seen that line; there is no such line any more.
- **Now:** while the event is in `auto` mode, every photo whose guest says yes to the wall is
  queued for the AI by the consent route. Nothing else about D95 changes: one path to APPROVED,
  fail closed, a person always wins, phone uploads always reviewed by a person, only the prepared
  copy leaves the server.
- **Added:** a third line in the consent screen's small print, in all three booth languages, shown
  in every mode: "화면에 어울리지 않는 사진은 운영팀이 숨길 수 있어요." Written by Claude; the user has
  not yet reworded it (D76). It sits with the two lines about retention and taking a photo down on
  request, so the answers stay where they were (measured: no scrolling at the six tablet sizes).
- **The booth still knows whether a check is running** (heartbeat `aiReview`), only to choose the
  line under the QR ("사진을 확인하고 있어요…" → "큰 화면에서 내 사진을 찾아보세요").
- **What this costs, stated once:** a guest can no longer tell from the booth that their photo is
  sent to a company abroad. The open legal questions of D95 (개인정보 보호법 제28조의8, 제22조의2,
  제26조) are unchanged and now rest entirely on what the church publishes or decides elsewhere.
  The AI is still off (mode `manual`, no provider configured), so nothing is sent until a person
  switches it on.

## D97 · The AI looks at every shot on its own, never at the whole strip

**Found by the first real evaluation (2026-11-15, Cloudflare Workers AI, Llama 4 Scout; synthetic
cards and openly licensed pictures only).** Sent whole, scaled to 1024 px on the long edge, a
strip of four leaves each shot about 300 px wide. The provider approved 3 of 7 composed photos
with one bad shot: a raised middle finger in a strip, stage blood in a strip, a middle finger in a
2×2. The same shots sent alone were flagged every time, at 448 px and at 640 px. Telling the model
in the prompt to look at each shot fixed one of the three.

- **Now:** `prepareModerationShots` cuts a composed photo into its shots with the frame's own slot
  data (a turned slot: the upright box around it), prepares each like before (our own JPEG, no
  metadata; 640 px for a frame with several shots, 1024 px for a frame with one), and the service
  sends each in its own request, all at once. The printed frame is ours and is not sent.
- **SAFE needs every shot.** One flagged shot flags the photo (its categories are shown together);
  one shot with no answer means a retry or FAILED; one "unsure" means UNCERTAIN. The single path
  to APPROVED, the claim, the audit and everything else in D95 are unchanged.
- **A photo that cannot be cut up is not sent**: a retired or unknown frame id, or a picture whose
  shape is not the frame's. It waits for a person. There is no fallback to the whole photo, because
  that is the mode that was measured to miss things.
- **The daily limit counts requests, so shots.** The budget for all shots is taken before the first
  is sent; a photo is never half checked. Measured cost: about 97–130 neurons for four shots.
- **Measured after the change:** 20 photos composed with real frame geometry (six frames; 1, 2, 4
  and 6 shots), 0 of 14 bad ones approved, 0 of 6 good ones held, median 2.2 s per photo.
- **Still true:** a few dozen pictures is not proof. Small things inside one shot, slang and
  context can be missed. Staff watch the wall in `auto` mode.
- **The model is chosen by measurement, not by this file**: Mistral Small 3.1 was faster and
  approved a Korean profanity card and a written threat; Qwen 3.8 and Gemma 4 spend the answer's
  token budget on thinking. Details: `docs/AI_MODERATION.md` 2.2–2.3.

## D98 · A fallback provider takes the photos the primary cannot; it never replaces a person

**User request (2026-11-15):** keep Cloudflare's free tier as the primary and, when it runs out,
send photos to an OpenAI-compatible fallback (Ollama on the operator's M1 MacBook Air behind a
Cloudflare Tunnel) instead of straight to people.

- **When:** only while the primary cannot take a photo: its daily limit here is used up
  (`takeBudget` refused), or it answered `rate_limited` (HTTP 429, including Cloudflare's 4006
  "daily free allocation used up"). After a 429 the primary is skipped until 00:00 UTC (when
  Cloudflare's free quota resets), or for the `Retry-After` if one of five minutes or less came
  with it. Other primary failures keep the D95 handling and do not move a photo.
- **A flag is a verdict:** a shot the primary flagged is never re-asked elsewhere. A photo that goes
  to the fallback is checked there whole, every shot; one provider answers for one photo and is
  the one recorded (`ai.provider`, the audit details, the log's `route`).
- **Nothing else changes:** same prompt, same per-shot copies (D97), same parser, same single
  approval path (`ftl_ai_complete` with SAFE). The fallback never draws on the primary's daily
  budget. Off, slow, wrong or unsure → PENDING, retried within `maxAttempts`, then a person.
- **Time:** each fallback shot has its own timeout (default 20 s), and the whole photo must be done
  22 s after its review began (`fallbackPhotoBudgetMs`), so it fits the 30 s functions and the 45 s
  lease. Sequential mode (one shot at a time, stopping at the first flag or error) is for a fanless
  laptop. The cron route now takes one photo at a time and stops starting new ones after 32 s.
- **Configuration:** `AI_MODERATION_FALLBACK_*`; the key is optional for `openai-compatible`; plain
  https, no private host; optional Cloudflare Access service token headers. A mistake turns only
  the fallback off (`aiModerationFallbackProblem`, shown on /admin), never a `ConfigError`. A
  fallback without a working primary is refused.
- **Not verified:** no Ollama model has been evaluated with this prompt. The fallback can approve,
  so it must pass the same evaluation (`docs/AI_MODERATION.md` 2.3) before it is switched on.

## D99 · Two frames picked from the reference set join the booth as raster overlays

**User request (2026-11-16):** confirm two of the redesigned reference templates in Figma (SS 04
"50" gingham and "52" pixel windows) and put them in the real kiosk.

- **What:** `gingham-plates` (체크 식탁, 3 photos, 440 × 1280) and `pixel-windows` (픽셀 창, 4 photos,
  720 × 1280), after the landscape frames and before Template A–D. Figma: SS 02, section
  `✅ 네컷 프레임 확정본 · 키오스크 반영`.
- **How:** their art is raster (a photographed tablecloth, pixel windows), so each is one overlay
  exported from Figma at 2× with the photo holes transparent (`public/frames/*.webp`), drawn after
  the photos. The background colour shows through the rest of each hole as a paper mat.
- **Booth rules kept, which changed the confirmed Figma art:** every photo is 4:3 (preview =
  result), so the gingham holes got a paper mat and the pixel windows were re-laid in two staggered
  columns that no longer cover one another; the standard lockup replaces the one-line wordmark,
  centred below the last photo. Brand tokens only for the solid colours; the overlays keep the
  approved art.
- **Picker room:** 16 frames need a third row of tiles on a tall booth. The stacked picker now
  splits preview and tiles evenly (`1fr 1fr`, was `1.25fr 1fr`: the ratio holds even at the
  tiles' floor, so it pushed the frame screen 12 px past 768 × 1024) and narrow screens use six
  columns (was five). Seven columns stay the most that keep "대림절 달력" whole at 768 px.

## D100 · Remote Camera: an iPhone as the booth's rear camera (iPad mini 4 kiosk)

**User request (2026-11-16):** the guest-facing booth is an iPad mini 4 in an enclosure; the camera
is a permanently mounted iPhone 12 (rear, 1x) over Wi-Fi. No Mac, no native app, no paid app.
Everything else (frames, countdown, retakes, QR, consent, moderation, enrollment, offline upload
queue) stays as it is. Full design: `docs/REMOTE_CAMERA.md`.

- **A fourth `CameraProvider`, not a second booth.** `RemoteCamera` (`lib/camera/remote-camera.ts`)
  sits beside `BrowserCamera` and `MockCamera`. The booth state machine, countdown, retake, review,
  compositing and upload code are untouched. Selected with `?camera=remote` or
  `NEXT_PUBLIC_CAMERA_MODE=remote`; anything unknown is still the webcam.
- **The booth makes the WebRTC offer, the phone answers** (`lib/remote-camera/phone.ts`). The phone
  page (`/camera/remote`) owns the rear camera; the iPad only receives a ≈720p preview and never
  opens a camera.
- **The photo is not the preview.** The phone cuts a still from its full-resolution camera feed
  (canvas → JPEG, center crop to the booth's aspect, never upscaled) when asked, and sends it over
  the WebRTC data channel in 16 KiB chunks with backpressure, length and CRC-32 checks,
  acknowledgments, bounded resends and duplicate detection (`lib/remote-camera/shutter.ts`,
  `transfer.ts`). A failed, late or damaged capture is an error; the booth's existing
  retry-the-same-shot path handles it. A previous frame is never reused.
- **Signaling is the app's own API, polled.** Vercel functions cannot hold sockets, so offers,
  answers and ICE go through a short-lived mailbox (`/api/camera/signal`, `/api/kiosk/camera/signal`):
  in memory on the hub, in three new Supabase tables on the cloud (migration
  `20261116090000_remote_camera.sql`). No new paid service. Photos and video never touch the
  server; only numbers and stable codes are reported to staff.
- **Pairing reuses existing authentication.** Staff (shared admin password, D84, or staff login)
  create a single-use 8-character code for one kiosk, valid 10 minutes, stored only as a hash. The
  phone exchanges it for its own HttpOnly cookie (`ftl_camera`, own MAC key, bound to both
  secrets). Revocation is checked on every call. One active camera per kiosk. No new password.
- **Same-origin, HTTPS.** iPhone Safari allows the camera only on a secure origin. The booth and
  the phone page must use the same origin, which in practice means the HTTPS cloud address (or a hub
  behind HTTPS). A plain `http://<hub>:3000` origin cannot work for the phone; the admin page and
  the phone page say so.
- **STUN by default, TURN only if staff configure it** (`REMOTE_CAMERA_ICE_SERVERS`). On the same
  Wi-Fi the link uses local candidates. Some venue networks (client isolation) make direct links
  impossible; that is documented, not hidden.
- **Rollback is one switch.** `REMOTE_CAMERA_DISABLED=1` turns every route into a 404; removing
  `?camera=remote` (or the build variable) puts the booth back on its webcam.
- **Audit:** pairing and revocation are recorded in the pairing row (who, when) and the structured
  log, not in the moderation audit table: nothing about a photo changes.
- **Not verified:** nothing here has run on an iPad mini 4 or an iPhone 12. See the real-device
  list in `docs/REMOTE_CAMERA.md`.

## D101 · Screen flash and one optional additional capture (2026-11-16)

User decision: add a flash option to the kiosk and replace the per-photo overwrite-style
"다시 찍기" with **one additional new photograph, at most once per guest session**.

- The base session is six photographs. Review offers one secondary action,
  "한 컷 더 찍기 (1회)", instead of per-photo replacement buttons. Its successful capture is
  appended at index 6. The original six images stay untouched. The review and selection grids
  can display seven images; choosing a template still requires only its slot count and the
  seventh photo is selectable in any position. Continuing without an extra is unchanged.
- The state machine enforces the limit, including late capture events and a reconnect while
  the extra is in progress. A failed capture can be retried without spending an additional slot.
  A new guest starts with no extra and screen flash off.
- "화면 플래시" is an opt-in, per-guest screen light, not an LED torch. The kiosk screen becomes
  white before the camera snapshot, remains bright until the shot or a 2-second upper bound,
  and turns off on success, failure, cancellation, or reset. This can help a front-facing camera;
  the **remote iPhone rear LED is not controlled** (Safari support cannot be assumed).
- Strings for Korean, English and Simplified Chinese are in `lib/kiosk/copy.ts`. Regression
  coverage includes immutable six-photo preservation, at-most-once seventh capture, recovery,
  final selection, screen flash, plus a remote WebRTC capture flow.
- Device acceptance is **unverified** until a real tablet and, for remote mode, iPhone capture
  are tested. In particular iPad mini 4's Safari 15 remains outside Next.js 16's supported range.

## D103 · The phone page goes in the booth's order, and "no" still gives the guest the picture (2026-11-17)

User report: "QR코드 찍어서 사진 보내는 경우에는 키오스크에서 사진찍는거랑 뭐가 흐름이 많이 다르던데,
문제를 확인하고 바로 해결해줘". What differed (D93 page):

- **Order reversed.** The booth chooses the frame first and then exactly as many photos as it holds;
  the phone chose photos first and then only offered frames for that count, so a guest who picked
  one or two photos never saw the four-photo strips, and with one frame for a count no choice at all.
- **Photo order** could only be cycled ("↻ 순서 바꾸기"), not chosen by tapping as on the booth.
- **Consent was a gate, not a question.** A required checkbox, and no way to keep the framed
  picture without sending it, while the booth asks yes/no with equal weight and gives the photo
  either way (the "download and wall consent are independent" rule).

What the phone page does now (`app/m/[token]/mobile-upload.tsx`):

1. **틀 고르기**: every booth frame in picker order, with sample photos (`placeholderPhotos`, now in
   `lib/compositor/placeholders.ts` and shared with the booth) or the guest's own once picked; the
   booth's default is preselected. Booth wording ("마음에 드는 틀을 골라주세요", "이 틀로 할게요").
2. **사진 고르기**: "사진을 N장 골라주세요"; photos can be picked in several goes (at most
   `maxPhotos`, the room left is filled first); tapping puts them in the frame in order
   (`toggleOrdered`), numbered, as on the booth's selection screen ("선택한 순서대로 프레임에 들어가요");
   exactly N picked are chosen in pick order (`settleSelection`). "프레임 바꾸기" goes back.
3. **완성**: the composed picture (preview = result, as D93), the booth's question
   ("이 사진을 미디어월에 띄워도 될까요?", "네, 띄워주세요" / "아니요, 저만 볼게요", same size and
   weight), the public-wall line (D86) and the phone notes kept in full above the answers.
   "Yes" uploads exactly as before (`x-wall-consent: yes`, PENDING, human review). "No" sends
   nothing: the QR stays unused and the booth keeps waiting until it times out.
4. Either way **사진 저장하기** saves the framed JPEG from the phone's own memory (`download`
   link to the local object URL, long-press as the fallback). Nothing about the server, the token,
   moderation or the wall changes. If staff paused wall submissions, the error offers the save.

Booth QR steps now say "열린 화면에서 틀을 고르고, 틀에 넣을 사진을 골라요" / "미디어월에 띄워도 될지
답하고, 완성된 사진을 저장해요" (English and Chinese to match), written by Claude, pending the
user's wording (D76). The phone page stays Korean only, as before.

Not verified: saving with the `download` link on a real iPhone/Android (iOS shows a download
sheet; long-press is the fallback), picking photos in several goes on iOS Safari.

## D110 · The media wall fits any screen by itself: photos first, picture covers the rest (2026-11-23)

Context: the user asked that the wall, opened full screen ("전체보기"), fit whatever screen it is on.
Until now the wall fitted the WHOLE picture into the screen (D65), so a screen of another shape got
bands (a 16:9 TV: half the height empty, photos at 50 %). D91 cut some themes again for a 2.4:1
board, but only those, and only that shape.

- **What must be seen is the photos and the wordmark, not the whole picture.** `lib/wall/fit.ts`
  (`planWallFit`, pure) takes each slot's envelope (widest photo it may hold, clip, tilt, the 9°
  settling swing, the shadow) and the wordmark, and fits that into the screen with a 3 % margin.
  The picture is scaled the same (never stretched, D65), never past covering the screen (no
  cropping scenery to enlarge photos, no blowing up pixels), and slid so it covers every edge it
  can reach.
- **Which cut and which photos:** every cut of the theme (D91) × every run of neighbouring slots
  (at least two) is scored `photos^1.5 · scale² · coverage⁴ · shown^1.2` (coverage = share of the
  screen the picture covers; shown = share of the picture on screen). So the LED's own 3840 × 1080
  gets its whole picture and every slot, the board gets its board cut or a crop that covers it,
  a 16:9 TV hangs four photos at ~78 % instead of five at 50 %, a portrait screen hangs two.
  Ties go to more photos, then the theme's own picture, then the middle. Unit tested for every
  theme on 12 screen shapes (`tests/unit/wall-fit.test.ts`).
- **Bands only where the photos need them,** and then they are not black: the same picture,
  blurred and dimmed (`.wall-ambient`), under a feathered edge of the real picture
  (`featherMask`). Low-spec mode skips the blur (plain fallback colour).
- **Live:** the wall measures itself (ResizeObserver, resize, fullscreenchange, visual viewport,
  rotation) and re-plans without a reload. The plan on screen wins near-ties (× 1.08) so a resize
  does not flip between plans; a new slot count restarts the rotation as before.
- **전체보기 on the wall itself:** double-click or press F toggles browser fullscreen. Browsers allow
  it only from a user gesture; the kiosk launchers already open the wall fullscreen.
- The holding / closed / empty screens are laid out on the screen, not inside the scene, so a
  cropped picture never cuts their text.

Unchanged: `?canvas=WxH` / `WALL_CANVAS` still plan for the LED's input size and letterbox that
box into the monitor (to preview the LED). Theme data, the feed, staff settings, rotation.

Not verified: the real LED / board and a real TV; the blur's cost on the iMac's second display
(the image is static, so it is composited once; low-spec mode skips it).

## D111 · The booth's fullscreen switch disappears once the booth is fullscreen (2026-11-23)

User report: after pressing "전체화면" the top of the booth still showed a fullscreen indicator.
Two things were on screen: the browser's own "exit fullscreen" hint (no page can hide it; Chrome
shows it for a few seconds after every `requestFullscreen`, iPad Safari keeps its own control) and
our own "전체화면 종료" button, which stayed on every guest screen.

- **Fullscreen is a setup step, not a guest control.** `KioskFullscreenControl` renders nothing
  while the booth is in fullscreen or launched as an app (`display-mode: fullscreen|standalone`,
  `navigator.standalone`). Leaving or re-entering fullscreen lives in the staff help menu
  (`HelpFullscreen`, "화면" section, after the corner hold + PIN). Esc / the browser gesture still
  work for staff.
- **App mode is the recommended launch, because it has no hint at all.** `kiosk.webmanifest` adds
  `display_override: ["fullscreen"]` (installed on Android/Chromium: no address bar, no status
  bar, no hint) and keeps `display: standalone` for iPad (Add to Home Screen: no address bar; the
  iPad status bar stays, which a web page cannot remove).
- `requestFullscreen({ navigationUI: "hide" })`.

Not verified: a real iPad and a real Android tablet launched from the home screen.

## D112 · Media wall: sharper pictures, masking tape instead of clothespins, the logo at the top centre (2026-11-24)

User request: the wall looked broken up (화질이 깨짐), the clothespins looked a little off, and
"STUDIO SHALOM" should be the logo we made, centred at the top.

- **Why it looked broken up.** The Figma backgrounds are only 2048 px wide and heavily compressed
  (195 KB for S03). They were enlarged 1.9× to 3840 × 1080 and saved at JPEG 80; a 16:9 4K TV then
  shows the scene up to 2× again (`planWallFit` scale 1.57 on the board cut, 2.0 on the 32:9
  themes), so the screen saw the original's JPEG blocks enlarged 3–4×.
- **What changed.** The originals were enlarged 4× with Real-ESRGAN x4plus (the official
  weights, converted to ONNX and run on this machine; no picture was sent to a service) and every
  picture is written twice: 1× for the LED at 1:1 and `@2x` for screens that enlarge the scene
  (`background2x`). The wall uses the 2× picture only when `plan.scale × devicePixelRatio > 1.05`
  and never in low-spec mode (four times the memory). JPEG 88, colour at full resolution (4:4:4).
  An AI enlargement invents fine texture; it does not recover the designer's original detail. A
  real high-resolution export from the designer still replaces these files.
  `festive-lights` (its 8720 px repaint is not in Figma) got its 2× from its own 1× picture.
- **The photos.** The wall copy is now 1800 px on the long edge, JPEG 90, 4:4:4 (was 1400, 84,
  4:2:0, which smeared the logo and red-on-cream edges). It is a new file (`.wall-hd.jpg`), so a
  hub that made the old copy makes the new one on first request; deleting a photo removes both.
- **Masking tape.** The six themes that drew a wooden clothespin now draw a strip of cream paper
  tape folded over the line (`public/wall/tape-washi.svg`, the user's choice among tape, a brass
  clip and a smaller clothespin), turned a few degrees differently on each slot. The two themes
  with pegs painted in the picture (`star-of-peace`, `bethlehem`) keep them.
- **The logo.** The text wordmark is replaced by the Figma logo (`public/frames/v2/logo-*.svg`,
  STUDIO / SHALOM with the star in the O). It sits at the top centre of the screen: `planWallFit`
  returns `mark`, centred on the screen (kept inside the picture next to a band). It moves with
  the screen, so each theme keeps the logo clear of photos, clips and swing wherever it may be
  centred (between the middle of the first two slots and of the last two;
  tests/unit/wall-themes.test.ts). Board cuts keep the logo's distance from the top.
- **The logo belongs to the picture** (user, same day: "로고랑 배경이랑 이질감 느끼게 배치하지 마").
  On plaster or a pale sky the ink is multiplied into the picture, so the wall's grain and the
  sunlight show through it like paint; on the night sky (Bethlehem) the cream is screened in. The
  four coast themes have a garland across the top, so the logo is printed on a grained paper tag
  hung from the garland on two strings, turned a little. On the star theme it sits right under
  the star. The pegs painted in the star and Bethlehem pictures rise 130 / 108 px above the hang
  point (measured): `hang.reach` now says so, and the plan keeps the logo above them.
- **The booth's frames on the wall.** The wall recognises every booth frame (`getFrame` covers
  the v2 frames) and hangs it at its own shape: strips in the strip box, the polaroid
  (1200 × 1459) and the lace oval (1200 × 1500) wider. The wall E2E now hangs the booth's own
  results (the Figma references the booth is measured against, `tests/fixtures/figma-parity`)
  and checks, for each, that the picture is the booth's output and its box has exactly that shape.

Not verified: a real 4K TV, the church board and the LED; how a low-power wall PC copes with a
7680 × 2160 picture (low-spec mode never loads it).

## D113 · The phone page offers the booth's own frames, and the QR screen matches Figma M1 (2026-11-23)

User request: the kiosk did not match the Figma file. Two leftovers named by the user:

- **Phone frames.** 「내 사진으로 참여하기」 still listed the 20 frames the booth dropped on
  2026-11-22 (`FRAMES`, D93). The phone page now offers exactly the booth's eight cards of
  `config/frames/v2.ts`, with the same options (colour, logo, tone) on the frame step, the same
  sample photos, a handwriting font drawn once per guest, and the date stamp from the server's
  day (`serverNow` from the page). `MOBILE_FRAMES = V2_FRAMES`; `/api/mobile/upload` accepts only
  those (`mobileOfferedFrame`) and refuses a dropped frame with 400 `frame`. A photo already
  stored as `phone-<old frame>` keeps its id and still hangs in that frame
  (`mobileBoothFrame` reads every known frame).
- **The booth's QR screen** (Figma KIOSK `M1 · 내 사진으로 참여하기 · QR`, 396:1633): the three
  steps are Figma's wording, and the line under the QR card ("운영팀이 확인한 사진만 미디어월에
  걸려요. 회원가입이나 앱 설치는 필요 없어요.") is gone, as in Figma. The Wi-Fi line stays, only
  on a hub without a cloud (the phone cannot open the page otherwise).

Five more lines differed from older Figma screens. The user chose Figma for all of them
(2026-11-23): M4's title "지금은 사진 접수를 잠시 멈췄어요" (replacing the 2026-11-14
"미디어월 게시 신청을 잠시 멈췄어요" on that screen only; the welcome line keeps the switch's name),
the camera-error lead (3e), the video line on the shooting screen (3b), the send-failed lead (8e)
and the English welcome sub-line (1c). English and Chinese follow the new Korean.

## D114 · Media wall tape: the user's own paper tapes, a colour per slot (2026-11-24)

The user generated six paper masking tapes (cream ×2, kraft ×2, pine green, berry red; transparent
PNG) and asked for them in place of the drawn tape of D112, first in Figma, then in code.

- **Figma.** SS 03E holds the six (`Wall/Tape · 마스킹테이프 6종`) and a preview of S01 with the
  photo slots shown, the clothespin parts hidden and a tape on every photo
  (`미리보기 · S01 · 집게 → 마스킹테이프`).
- **Code.** Each tape is stood upright, trimmed and set in the clip's own 44 × 96 box
  (`public/wall/tapes/*.png`, 132 × 288 so it stays sharp on the 2× scene), with the faint shadow
  to +x +y (D101) and the fold over the line baked in, as the SVG had them. `WallClip.images` gives
  the slots the colours in turn (`clipImage`); every picture keeps the same size and `lineY`, so
  no photo moves and `planWallFit` is unchanged. `tape-washi.svg` is gone; the two themes with
  pegs painted in the picture keep them.

## D115 · No clothespin anywhere: tape on every theme and on frame C (2026-11-24)

The user asked for every clothespin to become tape ("빨래집게는 싹다 테이프로 교체").

- **Wall pictures.** `star-of-peace` and `bethlehem` had eight wooden pegs painted on the rope. They
  were painted out in all five pictures of each theme (1×, @2x, board 1× and 2×, preview): each peg's
  box is filled with the real texture beside it (rope twist and sky grain, the rope moved column by
  column onto the line between the box's edges), its low frequencies replaced by a blend of the
  box's own edges, then feathered in. Both themes now hang with `TAPE` and their `line` follows the
  rope (a quadratic fitted to the rope's centre, s.d. under 2 px); `strip.drop` is 16 like the other
  taped themes. The `in-picture` hang stays in the type for a picture that brings its own clips.
- **Old scene.** `night-window` hangs with `TAPE` too; the brass clip (`clip-brass.svg`, `BRASS`,
  `WALL_CONFIG.scene.clip`) is gone.
- **Frame C (빨랫줄).** The four wooden clothespins (`clothespin.svg`) are the wall's tapes
  (`public/frames/tape-*.png`: cream, berry, kraft, pine), 30 px wide, crossing the line at their
  centre, tilted −4°, 3°, −2°, 5°. Only photos already stored use this frame (D113).
- **Figma.** `Template/C · Clothesline` (SS 02) has `Wall/Tape` layers (the pins are hidden and
  renamed, not deleted), and the KIOSK thumbnails follow; SS 03 S02·S04 and SS 03E S02·S04 carry
  `집게 지움 패치 8개` over their pictures; the hidden `05` parts in SS 03E S01–S04 hold tapes.

## D116 · The wall logo has its own place in each picture; the old night scene is gone (2026-11-24)

User: the old "Jeju at 11 p.m." scene has no roots in this event ("근본 없는"), so remove it; and
the logo fixed at the top centre of the screen gets in the way of each picture's character.

- **`night-window` removed.** The theme, its preview, `background-v3.jpg` and the scene's
  `background` field are gone; `WALL_CONFIG.scene` stays as the numbers the layout tests use. A
  stored setting that still names it falls back to the default theme (`getWallTheme`).
- **The logo belongs to the picture.** `theme.wordmark` is now a place in the picture (centre `x`,
  top `y`, `size`, tone), and `planWallFit` fits it like the photos instead of centring it on the
  screen; a recut picture (D91) carries it to the same point. Places, chosen in each picture: the
  plaster above the rope (peace wall), the sky above the chapel between the rope and its cross
  (snowy chapel), right under the star (star of peace), under the star of Bethlehem in cream
  (Bethlehem), burned into the wooden sill under the photos (sunset window), painted on the
  plaster under the window (pastel coast), and a paper tag on the garland under the right-hand
  poinsettia (festive lights) or near the window's left end (winter sea).
- **Tests.** Each theme keeps its logo inside the picture and clear of every photo, clip and
  swing (`tests/unit/wall-themes.test.ts`); on every screen the plan puts it exactly there and on
  screen, above, below or beside the photos (`tests/unit/wall-fit.test.ts`); the wall E2E checks
  the drawn logo against the plan.
- **Trade-off.** A logo far from the photos (the chapel sky, Bethlehem's star) makes the fitted
  area wider, so on a narrow screen the photos come out a little smaller than with a centred logo.

## D117 · The wall shows its own name, 평화의 벽 · THE WALL OF PEACEMAKERS, in two forms (2026-11-25)

User: the wall's English name will be "The Wall of Peacemakers", so the wall's logo changes with
it; the sparkle goes on the line above 평화의 벽, not inside a letter; a one-line form is made too,
the uniform one is chosen; and "the logo keeps changing too: the basic form and the uniform form".

- **The logo is the wall's name, not the booth's.** The wall drew the STUDIO SHALOM lockup; it now
  draws the wall logo made in Figma SS 00 (`THE WALL OF PEACEMAKERS · 평화의 벽 로고` section):
  the basic form `Brand/Wall — THE WALL OF PEACEMAKERS · 영문형` (973:86: THE WALL OF / PEACEMAKERS /
  — ✦ — / 평화의 벽, the sparkle the STUDIO SHALOM star) and the uniform one-line form
  `Brand/Wall — 가로 한 줄 · 균일 (채택)` (978:154). Both are outlined SVGs cut tight to their ink
  (`public/wall/logo-stack.svg`, `logo-line.svg`), drawn as a CSS mask in the theme's tone like the
  old one, so the gold of the divider becomes the tone's colour. The phone card on the wall and the
  holding screen keep the STUDIO SHALOM lockup: they speak for the booth.
- **The form belongs to the picture, so the logo changes with the background.** `theme.wordmark`
  gains `form` (`WALL_LOGO` in `lib/wall/themes.ts` holds each form's file, aspect and main-letter
  height), and `wordmarkBox` uses that form's aspect. Basic form where the picture has a calm
  block of sky or plaster: peace wall (above the rope), snowy chapel (under the rope, clear of
  both crosses), star of peace (beside the star: under it there is no room above the photos on the
  2.4:1 board cut). One-line form where the place is a long low band: Bethlehem (under the star,
  cream), sunset window (the sill), pastel coast (the plaster under the window), and a long paper
  tag on the garland (festive lights, winter sea). When staff rotate the backgrounds, the logo
  alternates between the two forms with them.
- **Legibility rule.** The old rule was a minimum `size`; it is now the height of the main
  capitals (PEACEMAKERS, or the whole line): at least 38 scene px, 36 on a paper tag
  (`tests/unit/wall-themes.test.ts`). The forms are a third to twice the old lockup's height, so
  every place was re-measured against the pictures (composites of every picture and cut with the
  logo and the photo boxes, PR description).
- **Not done.** Time-based alternation inside one background (the logo swapping while the
  picture stays) was not built: each place was chosen for one form, and the other form would not
  fit most of them.

## D118 · The one-line logo takes on the surface it is on (2026-11-25)

User: make the one-line THE WALL OF PEACEMAKERS logo sit in its backgrounds as well as it can.

- **Each surface gets its own treatment, not one ink.** `theme.wordmark.tone` gains `carved`, and
  `theme.wordmark.color` lets a picture set the colour from the surface around the logo (sampled
  from the picture, same hue, much darker or lighter):
  - **Sunset window (wood sill): `carved`, #3a1e0e.** A dark groove multiplied into the grain,
    with the same form 2 px lower screened in warm light, so the lower edge of every letter
    catches the sun like a cut in wood.
  - **Pastel coast (plaster): `ink`, #4b2f1b.** Paint in the plaster's own brown, multiplied, so
    the grain and the light show through.
  - **Bethlehem (night sky): `cream`, #f6dac1, the star's own colour,** with a soft halo: the
    form blurred (`public/wall/logo-*-halo.png`, padded by `WALL_LOGO_HALO_PAD` of the height on
    each side) screened in behind the letters, like the star's light.
  - **Paper tags (festive lights, winter sea).** The tag CSS was defined twice and the older copy
    won, so the paper grain and the twine through punched holes never showed; the stale copy is
    gone. The tag is taller (`labelPad` 0.6 × 0.55 of the logo height) so the holes sit clear of
    the letters, and the festive-lights tag hangs a little lower so the poinsettia above it shows.
- Checked on every picture in Chromium with the real CSS (blend modes, masks), then by the wall
  E2E. Not checked on the LED itself.

## D119 · The drawn rope is a photographed rope, knotted round a nail at each end (2026-11-25)

User: the line the app draws on pictures that have none should look real; they made the rope in
GPT Image from our prompts (a straight jute rope, and its left and right ends knotted round a
brass nail) and asked for it in code.

- **Assets** (`public/wall/rope/`, cut from the three transparent PNGs): `rope-tile.png`, eight
  twists of the straight rope (one twist measured at 123.6 px by autocorrelation) with its start
  cross-faded into what follows its end, so tiles join without a seam; `rope-end-left.png` and
  `rope-end-right.png`, the knots with a short run of straight rope that fades out. All three are
  scaled so the rope's body is 48 px thick (`WALL_ROPE` in `lib/wall/layout.ts` holds sizes, the
  nail anchors and the joins).
- **Layout** (`ropePieces`): an end's knot sits on the line at `rope.x1` and `rope.x2`, the nail
  just above it; between them tiles run end to end, each turned to the curve's slope where it
  starts, and the last is cut short under the right end's faded rope. The sag is gentle (under
  0.5° between neighbours), so the twist runs on unbroken.
- **Drawing**: SVG images in the existing rope layer; one drop shadow down and right with the one
  light (`WALL_LIGHT.rope`). On a dark-tone picture the rope is dimmed (`.wall-rope`), since the
  photographs were lit for daylight. `rope.width` is now the rope's body thickness, 11 px (the flat
  6 px twine and its colour are gone).
- **Tied to the window.** The user asked for the knots to sit on the window frame. Each nail is
  measured onto the frame at the rope's height in the picture (3× crops with scene-px ticks):
  sunset window 722 / 3426 (the wooden posts beside the bows), pastel coast 582 (the light face of
  the left post) / 3430 (the right post under the garland), winter sea 518 (the left post under
  the garland) / 3190 (the right post's wooden face).

## D127 · Review alerts to Telegram, from the server (2026-11-29)

User request: the moment the AI hands a photo to a person, the staff chat gets it with a preview,
the upload time and links, and again after a staff-set wait while nobody handles it; no open
browser needed. Sent from the AI service's verdict and from requests that come all evening
(booth heartbeat, wall poll, overview, cron), one sender per photo by a compare-and-set in the
database. The preview leaving the server for Telegram is the user's decision; it is the staff
thumbnail, no metadata, and only for photos the guest agreed to put on the wall. At most twelve
reminders a photo; a backlog older than a day is not announced one by one. The wall order the
same request asked for is D125 (PR #123); a parallel implementation in this PR was dropped for it.

## D126 · A resting strip may be a partner, so the wall reaches eight more often (2026-11-29)

User: "항상 꽉 채워야하는건 아닌데, 기술적으로 가능하게 변경하고싶다 그거지. 가급적이면 많이
보여주는게 좋으니깐". After D124 a strip went up alone whenever no other strip was free outside its
cooldown, which is most of the time when only a few strips are approved, so eight was rarely seen.

- **The partner may be resting.** When the next photo in line is a strip and no rested strip is
  free, the strip that has been off the wall longest pairs up, if it has been off at least
  `WALL_CONFIG.partnerRestMs` (20 s; the cooldown stays 60 s). A rested strip always comes first.
- **Only the partner.** The photo that leads a place still waits out its full cooldown, and
  nothing goes up alone inside it. Show-now, debuts, the cap of eight and "every other empty
  place still gets a photo" are unchanged.
- **Still not a target.** A polaroid, 2×2 or phone photo hangs alone, and low-spec mode never
  pairs; with few photos the wall may still show fewer than eight.

## D125 · Which photo goes up next: new, today, earlier — staff settings (2026-11-29)

User request (2026-11-29): three-tier priority for the media wall, settings changeable remotely
from /admin with no extra work at the venue (the wall is set up by older staff), tested with
seeded randomness. Replaces D92's half-life in minutes; D92's "how long a photo stays up" stays.

- **One pure picker, two places.** `lib/wall/priority.ts` (`pickNextPhoto`, `priorityOrder`):
  input the photos, the time, the settings, the history of what went up and a random function;
  output the next photo and its tier. The hub runs it in `rotationOrder` (after show-now and
  debuts, D121) to build the feed order. The cloud keeps no exposure log (D52), so there the wall
  runs the same function itself in `stepSchedule` (`ordering: "newest"`), from its own memory
  (`WallSchedule.memory`). The venue iMac opens the cloud wall address, so the second place is
  the one that runs at the event.
- **Tiers.** (1) New: shown fewer than `newPhotoShows` (2) times goes next, fewest showings first,
  then published first. On the hub "shown" is the exposure log; on the cloud it is the wall's own
  memory, so there a photo counts as new only within `debutWindowMs` (30 min) of arriving: a
  photo already there when the wall starts counts from when it was taken, one that arrives later
  from when it arrived. (2) Today, by the Asia/Seoul calendar day of the capture (fixed +09:00,
  no DST since 1988; `seoulDay`): `todayRatio` (70 %) of the other picks, round robin (never
  shown, then shown longest ago), so every photo of the evening gets its turns. Below
  `minTodayCount` (15) photos from today, today's share is `ratio × count / minimum` and earlier
  photos fill the rest. (3) Earlier days: a weighted draw, weight `2^(−age / halfLifeDays)`
  (3 days; 0 = equal), never zero.
- **No repeat.** A photo among the last `noRepeatWindow` (10) picks is not picked again. The
  window is at most N − 1 photos; if that still leaves nothing free (the rest on screen or
  resting) it shrinks one step at a time. The tier draw happens before the window, so a shrinking
  window changes the photo, not the share. The wall's 60 s cooldown still applies on top.
- **Seeded.** The hub seeds from the exposure count and the day, so the order is the same from
  one poll to the next until something goes up. The cloud wall seeds once per page load.
- **The cloud feed.** It sent the newest 60 photos; a wall that picks for itself needs today's
  photos and the earlier ones. It now sends today's newest 300 (`cloudTodayLimit`) and a sample
  of 150 earlier ones (`cloudPastLimit`), drawn with the same age weights by weighted sampling
  (`ln(u) / weight`, u from the photo id and the day), so the sample is the same all day (no photo
  drops out mid-show) and changes at midnight.
- **Settings are data.** Stored in the audited `wallLook` JSON (`priority`), no migration:
  `POST /api/admin/settings {"wallPriority": {...}}`, strict (every field, range, step).
  /admin → 설정 「미디어월 사진 순서」 has the six numbers (with the photo's time on screen), a
  range check in words, 「기본값으로 되돌리기」 and a help section. Saving a background or the pace
  keeps the priority, and saving the priority keeps them. The walls take it up at their next
  poll (2 s display, 5 s public), with no reload.
- **When a setting cannot be read.** A look stored before D125 has none: the defaults, and that
  is not a fault. A stored field that is there but unreadable falls back to the last value that
  worked in that server process, else its default, and /admin shows a red box naming it
  (`priorityProblems`, read side only, never stored). On the wall, a feed without a priority or
  with an unreadable one keeps the last one it had, else the defaults, and says so on the console.
  The emergency switches are not part of this: if the settings cannot be read at all the feed
  fails and the wall stops showing photos after its grace (fail closed, as before).
- **Never by a setting.** A hidden or deleted photo is not in the feed and leaves the screen on
  the next step; nothing in the priority can keep one.
- **What changed in the tests.** F1–F6 (`tests/unit/rotation.test.ts`) pass unchanged with the
  priority in the order (the simulated photos are all one evening's: round robin). F4 "even
  counts" holds within today's photos only: earlier days' photos are a weighted draw by design.
  The D92 half-life tests went with the half-life.

## D124 · Tall strips hang two to a place, up to eight photos at once (2026-11-28)

User: "세로로 길쭉한 템플릿은 맥시멈 8개까지 올릴 수 있도록 개선 필요함". Each place on the line
is sized for the widest photo it may hold (a 2×2 or polaroid frame, `wideMax`, or the phone card),
so a 1:3 strip used less than half of it, and the pictures have four or five places.

- **Two strips to a place.** When the next photo in line is a strip, the next strip in line hangs
  beside it (`partner` in `lib/wall/scheduler.ts`, picked by the same fair order). The pair enters,
  swings about the place's clip and leaves as one; both count as shown and both rest.
- **Inside the place.** `stripPairBoxes`: side by side with a gap of a tenth of a strip, together
  never wider than the widest photo of that place and never taller than a strip (a strip is
  narrowed only when the pair would not fit at full size), so the pair reaches no further than
  any single photo there. Checked at every swing for every theme and cut
  (`tests/unit/wall-pairs.test.ts`); the fit and theme tests are unchanged.
- **At most eight.** A pair is taken only while the wall stays within `WALL_CONFIG.maxPhotos` (8)
  and every other empty place can still get a photo: five places give three pairs and two
  singles. A wall with more places than that still fills every place, one photo each.
- **Safety unchanged.** A photo that may no longer be shown leaves on the next step; its partner
  stays where it hangs. Fairness with every photo a strip (N=60, five places, 3 h): eight up at
  once, counts within one, nothing back within the cooldown.
- **Not in low-spec mode** (fewer images to decode on a weak PC). A photo that is not a strip
  (polaroid, 2×2, phone card) always hangs alone.

## D123 · Faster to the wall, and as many photos at once as the picture allows (2026-11-28)

User: "체감속도 개선해주고, 가급적 많은 사진을 한번에 보일 수 있게 조정 부탁". After D121 the
remaining wait after approval was the wall's own: a 5 s feed poll and a 5 s wait before a debut
may push a photo out. The AI review already sends every shot at once and starts at the consent.

- **Speed.** An enrolled display polls every 2 s (`WALL_CONFIG.pollMs`); the public audience
  stays at 5 s (`publicPollMs`, told by the answer's `audience`). A feed request gives up after
  4 s (`pollTimeoutMs`); polls are chained, never stacked. A debut may push out a photo fully
  visible 3 s (`debutYieldAfterMs`, was 5 s). The booth's status line asks every 1.5 s
  (`kioskStatusPollMs`, was 2.5 s), so "올라갔어요" comes sooner. Display feed limit 30 → 90 a
  minute. Virtual clock, busy evening: approval → photo starting to go up, median 3 → 1 s,
  95 % 6 → 3 s, worst with none ahead 6 → 4 s; 바로 띄우기 6 → 3 s; a hidden photo leaves within
  1 s (was 4 s). The 1.5 s entrance comes on top.
- **More photos.** `planWallFit` no longer stops at the best-scored plan: it hangs the most
  photos whose size stays at least 70 % of that plan's (`morePhotosMinScale`) and whose picture
  still covers half the screen, or as much as that plan does (`morePhotosMinCoverage`). The
  2.4:1 board: 4 → 5 for the two five-place pictures (photos 3 % larger), 3 → 4 for festive
  lights; 16:9 TVs: +1–2 photos at 74–82 % size, with blurred bands where the photos need the
  room; the 32:9 LED: no change (every place already); portrait screens keep two large photos.
  `/wall?photos=N` still asks for at least N. More places than a picture has would need new
  places drawn into the pictures: not done.
- **Unchanged:** the order (F1–F6 hold), the debut rules, consent, moderation, every theme rule.

## D121 · A just-approved photo goes up at once: the debut (2026-11-28)

User: "사람들이 미디어월로 송출하기를 선택하면, 사진이 문제 없이 승인될 경우에는 즉시 사진이
미디어월에 올라가는걸 볼 수 있도록". The AI approves within seconds (D95), but the wall still
waited for a slot to come free (one every few seconds, up to a whole turn) and, behind a backlog,
for every older new photo.

- **What a debut is.** Never shown (no exposure on the hub; on the public address and the cloud
  fallback, never shown by that browser) and taken within `WALL_CONFIG.debutWindowMs` (30 min).
  No approval time is stored (D54), so the capture time stands in; the AI approves seconds after
  it. A late staff approval of an old photo is not a debut: 바로 띄우기 is there for that.
- **Order.** After show-now, before other never-shown photos (`rotationOrder`). The feed lists
  them as `debut` (`debutIds`).
- **The wall makes room.** Like show-now, but gentler: a debut only pushes out a photo that has
  been fully visible `debutYieldAfterMs` (5 s), never a show-now photo, never a debut on its first
  turn; a debut keeps its whole turn. Show-now still comes first and pushes a debut only when
  nothing else is on the wall.
- **Image downloads survive a poll.** A wall image still in flight when the next feed arrives is
  kept (it used to be dropped and fetched again 5 s later). A withdrawn photo is still never cached.
- **Measured (virtual clock, `tests/unit/rotation.test.ts`):** a new photo with none waiting ahead
  is up within 6 s of approval (13 s before); bound `P + 2 + 5 + 2 + 1 = 15 s` (F2). On a real
  wall the image download adds to that. In Chromium against a local hub, a full four-slot wall
  showed the new photo 5.9 s and 8.9 s after approval (two runs) (`e2e/wall-scene.spec.ts`); the venue PC and LED: not
  measured.
- **Unchanged:** the booth's wall status line (올라갔어요 on the server's APPROVED), consent,
  moderation, F1 and F3–F6.

## D120 · The camera engine: the tablet's own tilt is turned back, people before geometry (2026-11-27)

User: the 3D-printed housing holds the iPad mini 4 at an angle; photos lean and converge. The
booth should read the tilt itself and correct it, with no measuring and no settings for staff,
and "the engine may fail, the booth may not". Design and limits: `docs/CAMERA_ENGINE.md`.

- **Where it sits.** One optional argument of `grabFrame` (`correct`). No second capture path and
  no new camera provider; the state machine, compositor, consent and upload are untouched. Off
  (the default) is the old code, call for call (`tests/unit/camera-engine-warp.test.ts`).
- **What is corrected.** Roll in full (0.3–1° dead zone, up to 15°). Pitch only in part: the ask
  is `7.5° · tanh(pitch / 7.5°)`, less for an assumed camera, then cut by Portrait Guard. A
  rotation cannot move the camera, so a face seen from below stays one; a full rectification
  would trade leaning walls for stretched heads. The user's order of priorities puts people
  first.
- **One homography.** `K_target · Rz(roll − Δroll) · S · Rx(Δpitch) · Rz(−roll) · K_source⁻¹`,
  framed so the middle of the picture stays put, enlarged by the least that leaves no empty
  corner. `S = diag(1, cos Δpitch, 1)` keeps the middle's proportions (part of K_target).
- **The preview is CSS.** The same matrix as `matrix3d` on the `<video>`: the compositor does
  the work. A WebGL preview would upload a video frame per frame on an A8.
- **Orientation first, accelerometer second.** `deviceorientation` is already fused and has one
  sign convention; `devicemotion`'s gravity has two. Both are turned into an "up" vector at once.
- **Nothing is remembered.** A settled tilt is not stored between page loads: it settles again
  in about a second, and yesterday's place can never be applied to today's.
- **Off until checked.** Sensor signs, the camera's field of view, Safari 15's WebGL and
  `matrix3d` on a camera `<video>`, and the timings are unverified on the iPad mini 4. The
  setting ships `off`; `/camera-lab` and the checklist in the document are how a person checks.
- **Not done, on purpose:** face detection and content-aware mesh warps (unmeasured on the
  device, and geometry alone stays inside the limits); a perspective drawn with a 2D canvas
  mesh; a corrected session video (the raw stream is recorded; the mini 4 records none).

## D122 · Choosing the frame starts shooting; the flash is always on; no pose guide (2026-11-28)

User: "템플릿을 고르면 바로 촬영들어갈 수 있게 기능 변경. 포즈 추천 기능 삭제, 플래시는 필수로 들어가게
변경." Replaces the ready screen of D71 and the guest's flash switch.

- **No screen before shooting.** 「이대로 찍기」 on the options screen is the last touch before the
  shots: the camera starts (`camera`, the 「카메라를 켜는 중」 screen) and `CAMERA_READY` goes
  straight to the first countdown, at the first empty slot. Phase `ready` and the action
  `BEGIN_SHOOTING` are gone. The options screen stays: it is part of choosing the frame (every
  offered card has one).
- **The flash lights every shot.** The white screen goes up 250 ms before each frame is grabbed,
  as the switched-on flash did; there is no switch and no setting.
- **The pose guide (D71) is removed**: `poseGuide`, `currentPose`, `config/poses.ts`, its copy and
  its styles. No pose is shown during the countdown.
- **What moved.** The session-video line (D72) is shown over the bottom of the picture during the
  first countdown, so the guest is still told while it is recorded and the preview keeps its size.
  The guest's camera choice for booths without staff help mode moved to the camera error screen.
  The 「N초마다 한 컷씩」 line is gone (the strip of shots shows how many are left).
- **Back.** Only while the camera is starting (the footer is hidden once it counts down): back to
  the options. A camera taken again while counting down or resting (`CAMERA_RESTART`: page shown
  again, staff device change) keeps the shots and counts that shot again; never mid-capture.
- **Touches.** The shortest way to the QR is five (cover · frame · options · finish · wall answer),
  six before.

## D128 · 문의 채팅: FAQ first, a model that may only repeat the FAQ, people by Telegram (2026-11-29)

User request: a visitor help page (FAQ → a free open model → staff → Telegram replies), with
"사실을 지어내지 말 것" as the rule over all of it. Guide: `docs/HELP_CHAT.md`.

- **The FAQ is data, and an unknown answer is empty.** Seeded once from `config/inquiry-faq.ts`
  (every answer has its source beside it), then edited in `/admin` → FAQ. Cost and the booth's
  location are not in the code, so they ship empty and the page says "ask staff".
- **FAQ buttons never call a model.** The page shows the stored answer itself.
- **The model cannot say anything the FAQ does not.** Not by instruction: by a check on the
  server (`lib/inquiry/ai/answer.ts`). A reply must cite real entries, use only their numbers,
  carry no link or contact, and share at least 70 % of its wording with them; otherwise the
  entries' own text is shown. The model can also say "not in the FAQ" or ask for a person. It
  has no other output and no tool.
- **Some words always call a person, before the model is asked** (`filter.ts`): removing a photo,
  personal data, a complaint, something broken, lost or someone hurt. So the handoff works with
  the model down, and the model never decides about a deletion. Nothing here deletes a photo:
  staff use the ordinary 숨기기 / 삭제 buttons after looking.
- **Failing closed, out loud.** A timeout, a limit, an error or no provider: the visitor reads
  "지금은 자동 답변이 어려워요" and still has the FAQ and the staff button; `/admin` shows it.
- **Telegram is how staff answer, and only by reply.** One configured chat; a reply to our alert
  goes to the visitor as "STUDIO SHALOM 스태프" (no names), `/note` stays with staff, `/close`
  ends it. The webhook is refused without Telegram's secret header. The screenshot a visitor
  attaches is never sent to Telegram: staff open it in `/admin`.
- **One bot, one chat, with the review alerts (D127).** Both landed the same day. The bot token
  and the chat id are read once (`parseTelegram`, `lib/server/env.ts`); this feature adds the
  webhook secret and needs the chat as a number. The two senders stay separate (`lib/notify`
  sends a photo with link buttons and keeps only codes; `lib/telegram` sends text, replies and
  registers the webhook). In the shared chat only a reply to a 문의 alert reaches a visitor; a
  reply to a colleague is ignored, a reply to a review alert is answered with a "✗". This entry
  was D126 on its branch and was renumbered when it met main.
- **No identity.** No name, phone or account. A conversation is a random token kept after `#` in
  the address and in the phone's storage; the database has its hash.
- **Its own store, not `StorageBackend`.** Like Remote Camera: `InquiryStore` with a memory and a
  Supabase implementation, so the photo backends and their contract tests are untouched.
- **Provider.** Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`, thinking off) first: the
  only one whose no-retention, no-training terms could be read in its own documentation, and the
  account already exists. Its free daily allocation is shared with the photo check, hence
  `HELP_AI_DAILY_LIMIT`. Measured on 2026-11-29 with invented questions (`npm run help:eval`):
  nothing outside the FAQ answered (18 of 18 refused, twice), 11 of 11 in-scope answers from the
  right entry, median about 1 s, 14 to 16 neurons a request; Llama 4 Scout was four times slower
  and missed two.
- **Not done:** a timer for the five-minute reminder (it rides on requests; serverless has no
  timer); FAQ edits in the audit log; Chinese; streaming.

## D129 · 문의: two ways in on the first screen; the chatbot first, a person only after it (2026-11-29)

User decisions, the day D128 went live:

- **"첫 화면에 FAQ 확인 - 문의하기 이렇게 메인 버튼을 이원화하고, 각 버튼을 누르면 해당 내용에 맞게
  리디렉션."** `/help` is two large buttons and nothing else; `/help/faq` and `/help/chat` are their
  own addresses (the phone's back button works, and a chat link is `/help/chat#c=…`; an older
  `/help#c=…` link is sent on to it). One filled button per screen: 자주 묻는 질문 on the first
  screen (the FAQ is the cheaper way and comes first), 문의하기 on the FAQ screen, 보내기 in the chat.
- **"처음부터 상담사 연결을 하는게 아니라 … 문의하기는 기본이 챗봇. 그래도 해결되지 않았을 때 상담사
  연결."** This replaces D128's "상담사 연결 on screen in every state". The button now appears under
  the conversation after the chatbot has answered a question (whatever it answered: from the FAQ,
  "not in the FAQ", or "cannot answer right now"). It is a server rule, not a hidden button:
  `requestStaff` needs a conversation, a conversation begins with a question, and without one the
  call is refused (`ask_first`) and nobody is alerted. Unchanged: the words that call a person at
  once (a photo to take down, personal data, a complaint, broken · lost · hurt) and the handoff
  after two questions in a row the FAQ does not answer. A model outage still ends with a way to a
  person on the same screen.
- **"핸드폰으로 접속할때 ux ui를 좀 더 유저 프렌들리하게."** One thing per screen; the way back is
  always top left; a question shows on the page the moment it is sent, with "답을 찾고 있어요" under
  it; a refused or unsent question goes back into the box; the question box stays above the
  keyboard. Whether that last part holds on a real iPhone is a person's check.
- **Facts.** No cost; the booth is on basement level 1 of 제주성안교회 beside the dining hall;
  「내 사진으로 참여하기」 is abolished. The seed FAQ changed and a data migration
  (`20261129100000_inquiry_faq_facts.sql`) brings a database seeded before that to the same text,
  touching only rows nobody edited. The booth feature itself was not removed here: its staff
  switch is off by default and an off switch shows no button.

## D130 · Session video: the whole shooting, mirrored and cut like the photos, on every booth (2026-11-29)

User request (2026-11-29): "촬영 과정이 소리 없는 짧은 영상으로도 저장될 수 있도록 기능 개선좀", then,
asked what to change: "좌우 반전 맞추기, iPad mini 4에서도 녹화, 틀 칸 모양으로 자르기, 일반적인
인생네컷 부스처럼, 촬영하는 20초(5초*4번)+a 를 무음 영상으로 담아낼 수 있어야해".

1. **The whole shooting, one take.** Recording starts with the first countdown and runs through
   every countdown, capture and rest until the last capture (4 × 5 s + 3 × 2 s: about 28 s);
   `videoSecondsPerShot` is gone. It pauses only while the camera is taken again (phase `camera`
   after `CAMERA_RESTART`) and goes on in the same file.
2. **Looks like the photos.** The booth draws the preview's own `<video>` into a canvas
   (`lib/kiosk/video-canvas.ts`, `FramedVideo`): the shot's centred 4:3 crop, then the slot's
   centred crop (`previewAspect`, the preview window), mirrored with `KIOSK_CONFIG.mirror`, and
   records the canvas's `captureStream`. The photo, its crop and the composite are untouched.
   The canvas stream outlives a camera restart, so the file does too. A browser without
   `captureStream` records the camera stream as before (unmirrored, 4:3 view of the camera).
   Not drawn: the camera engine's tilt correction (D120), and a black-and-white or sepia frame's
   tone (Safari 15 has no `ctx.filter`; per-pixel work every frame is too much for the A8).
3. **Limits close the file and keep it.** At `videoMaxSeconds` (40) or when the next two seconds
   might pass `videoMaxBytes` (3 500 000, unchanged, Vercel), the recorder stops there and keeps
   what it has. Only a file over the cap anyway is dropped (a server would refuse it, 413).
4. **Every booth records, the iPad mini 4 smaller.** Per render budget: 720 px long edge, 24 fps,
   700 kbit/s; iPad mini 4 (`LEGACY_IOS15_RENDER_BUDGET`) 480 px, 15 fps, 450 kbit/s, a ninth of
   the old 1080p pixels. Whether the A8 keeps the camera, the shots and the compositor smooth
   beside it is unmeasured: a person checks it on that iPad. `?video=0` on a booth's address
   turns the video off on that booth alone, without a deploy.
5. **Unchanged:** silent (no microphone, no audio track), best-effort (nothing waits for it), MP4
   first then WebM, the guest's notice line during the first countdown, the upload, storage,
   deletion and the guest page, no video for phone uploads or the wall.

## D131 · The venue wall gets a just-approved photo up at once, enrolled or not (2026-12-03)

User request: "미디어월 업로드 누르고 이상 없다면 그 즉시 바로 게시될 수 있도록 … 지금은 좀 시간차가 큰 것 같아".

What the production data showed (read-only, 2026-12-03): the AI check finishes about 2.3 to 3.1 s
after the guest's yes (median per day since 11-26, 90 % under about 4.4 s; single retries up to
28 s). No wall display had ever sent a heartbeat: the venue screen runs as the **public
audience**, so it still polled every 5 s (D123 only sped up enrolled displays), and on the cloud
and the public wall every photo of the last 30 minutes counted as a debut. After a reload (the
daily one, the show program restarted) those debuts filled every place, a debut never pushes out
another on its first turn, and a photo approved then waited a whole turn (14 s and more). The
E2E written for this failed on the old code (not on the wall within 10 s).

- `publicPollMs` 5 s → 2 s, the same as a display. The public feed limit per address goes
  90 → 240 a minute, so eight viewers behind the venue's one address (the LED and phones on the
  church Wi-Fi) stay under it at that pace; 90 would have refused the fourth.
- A debut is only a photo that became eligible while that wall page was open: the ids in its
  first live feed are not debuts (`knownAtStart` in `components/wall/wall-app.tsx`). The server's
  `debut` list and the scheduler rules (D121) are unchanged.
- When a debut's or show-now photo's picture arrives, the wall takes one scheduler step right
  away instead of waiting up to 1 s for the next tick. The tick stays 1 s.

Measured (E2E Chromium, local hub, same machine): unenrolled public wall, approval → photo on
screen 2.9 s (`e2e/wall-themes.spec.ts` 「D131」); enrolled, full wall 1.9 s and 3.9 s, D125 1.9 s
and 2.9 s. The AI check (about 3 s) comes before that. The real LED, the church network and
Millumin are not measured.

## D132 · 「오래된 사진 내리기」: staff can take photos older than N days off the wall (2026-12-03)

User request: "Admin 페이지에서, 일정 기간 지난 사진은 미디어월에서 안보이게 할 수 있도록 설정".

- One staff setting, `maxAgeDays`, stored inside the audited `wallLook` next to the pace and the
  priority (no migration: `wall_look` is jsonb and already goes through the audited settings
  call). 0 = off, the default: nothing changes until staff turn it on. 0.5 to 30 days in steps
  of 0.5 (12 hours). `POST /api/admin/settings {"wallMaxAge": {"days": n}}`, strict like the
  other wall forms; every other form keeps it.
- Age is counted from the capture time (`createdAt`), in hours, not calendar days: "1" means
  taken more than 24 hours ago. A photo approved late is still as old as when it was taken.
- Applied on the server (`lib/wall/server.ts`, pure rule in `lib/wall/max-age.ts`), for both
  audiences (enrolled display and public), before the rotation, the cloud sample and the
  show-now queue: a photo past the limit is never sent to a wall, an id the wall still shows is
  not echoed back (so it leaves at the next poll, about 2 s), and `/api/wall/photos/[id]/image`
  refuses it (404, like any photo that is not on the wall). The limit wins over a staff
  「지금 띄우기」: the button is refused with `too_old_for_wall` (409, said in Korean on the card)
  instead of queuing a request no wall would follow.
- It only ever takes photos away. It never changes the photo, its moderation state, its
  consent, its QR link or its retention: lower the limit or turn it off and the photos come back
  at the next poll. An unreadable capture time counts as too old while the rule is on.
- /admin → 설정 「오래된 사진 내리기」 shows, before saving, how many of the wall's photos the
  value would take down. The page receives only counts per half day (`ageBuckets`), never ids
  or times.

## D133 · 「등장 효과」: a new or called-up photo arrives out of a light; staff match effects to templates (2026-12-04)

User requests: "사진이 올라갈 때, 미디어월 오른쪽 구석에서 마치 빛이 날라와서 사진으로 자리잡는 … 애니메이션",
"앞으로 올라가는 사진부터 적용", then, after reviewing a prototype over several rounds: "너가 추천하는
효과(들)을 최종적으로 반영하고, 이거를 admin에서 내가 효과를 설정할 수 있도록 … 각 템플릿과 효과를 내가
매칭할 수 있어야하고, 특정 사진을 다시 불러올때도 내가 조종할 수 있도록".

- **Effects are data** (`config/wall-entrance.ts`): 걸림 `hang` (no light, the old entrance),
  실려 옴 `carry`, 막 열림 `wipe`, 네 컷 `cuts`. The prototype's 혜성 낙하 and 핵폭탄 were for fun and
  are not on the wall. Timings are the prototype's (light 1.45 s, lower right corner → clip).
- **Who gets one.** Only a photo's debut (D121/D131) and a 「지금 띄우기」 entrance, one photo
  arriving alone. A photo coming round again, a pair of strips, the plain phone card, low-spec
  mode and reduced motion keep the ordinary hang or fade.
- **Staff match templates and effects** in /admin → 설정 「등장 효과」: one effect per frame card a
  guest can choose today, and one for everything else. Stored as `entrance` inside the audited
  `wallLook` (no migration); `POST /api/admin/settings {"wallEntrance": {"default", "cards"}}`,
  strict. A look saved before D133 gets the default matching (필름 · 35mm 필름 · 밈 → 네 컷,
  체크 → 막 열림, 폴라로이드 and the rest → 실려 옴). 네 컷 takes its bands from the frame's own slot
  rows (`cutBands`); a one-photo frame plays 막 열림 instead.
- **Staff choose it per call.** The photo card has 「등장 효과」 beside 「지금 띄우기」: 틀 설정대로 or
  one effect. `POST …/show-now {"effect"}`; stored with the request (migration
  `20261204190000`: `wall_show_now_queue.effect`, `asked_at`, `done_at`, a three-argument
  `ftl_wall_show_now`; the two-argument one stays for code deployed before it), audited with
  the effect in `details`. The button rests 8 s and can then be pressed again.
- **「지금 띄우기」 now reaches the public wall address.** Production showed six requests from
  12-03 still queued: the venue screen is the public audience (D131), which was never sent
  show-now and cannot acknowledge one (it only reads, D86). The public feed now lists a
  request for `WALL_CONFIG.showNowPublicWindowMs` (2 min) after staff asked (`asked_at`), only
  for photos that audience may see anyway, and the wall shows each asking once (it remembers
  photo id + asking time). An enrolled display still reports, and its report now marks the
  request fulfilled (`done_at`) instead of deleting it: it leaves the display queue as before,
  and is kept 10 minutes so a display showing the photo first cannot take the request away from
  the public wall (`recentShowNow`). A photo staff asked for arrives alone, never in a pair.
  A request made while that wall is closed or paused simply runs out.
- **How it is drawn** (`components/wall/entrance.tsx`): the effect is a layer inside the photo's
  figure with its own copy of the photo, Web Animations, transform and opacity only. The real
  photo is held back by CSS and takes over at a fixed time (`--fx-done`), so a script that fails
  still ends with the photo on the wall. The feed carries `effects` (show-now ∪ debut) and
  `showNowAt`; the scheduler records the effect on the slot when the photo goes up
  (`WallSlot.fx`), so a later feed cannot change an entrance under way.
- It only changes how a photo arrives: never which photo is eligible, its state, consent or QR.

- **혜성 낙하 `comet` and 핵폭탄 `nuke` are on the wall too** (the same day, the user: "엥 혜성이랑
  핵폭탄 효과는?" … "넣어줘"). They are in no default matching: they play only where staff choose
  them, for a template or for one 「지금 띄우기」. The photo is simply there when the light lands;
  the stage shakes, the photos already hanging are thrown and settle, and 핵폭탄 adds a flash over
  the whole stage and a cloud behind the new photo. Whether that suits the room is the user's
  call at the venue. Merged without waiting for CI at the user's word ("ci 없이"); checked
  locally (typecheck, lint, unit, the 「D133」 E2E with frames looked through).

- **A template may have several effects, drawn at random** (the same day, the user: "각 템플릿
  별로 선택한 2개 이상의 효과가 랜덤으로 나오는 기능도 추가해줘"). `entrance.default` and each
  `entrance.cards[id]` are lists (one effect stored before this reads as a list of one; the API
  takes either). /admin → 설정 「등장 효과」 has a tick per effect for every template; at least one.
  With two or more, each arrival draws one (`pickEffect`): a debut by the photo's id, a
  「지금 띄우기」 by the id and the time staff asked, so every poll of the feed agrees about one
  arrival and calling a photo up again may bring another effect. An effect staff choose for one
  call still wins. No migration (`wall_look` is jsonb).

Measured: unit tests (`tests/unit/wall-entrance.test.ts`, the wall repository contract, the hub
routes) and Chromium E2E (`e2e/wall-themes.spec.ts` 「D133」, `e2e/hub.spec.ts`), with frames of
each effect looked through by eye. Not measured: the church LED, its PC's frame rate, Millumin.

## D134 · The 2.4:1 LED shows one picture, edge to edge (2026-12-05)

The user, with a photograph of the LED in 이기풍홀: the wall looked like a picture laid over a
blurred, enlarged copy of itself, with bands above and below. Asked for: one continuous space, no
band, the crosses kept, at least four photos, photos no smaller.

Cause, measured with `planWallFit` at 3096 × 1290: three of the eight themes left 166–172 px
bands above and below (26 % of the board), two more 30 and 65 px.

- Peace wall and snowy chapel had a full-height board cut, but it had four places and the 32:9
  picture five, so D123 ("as many photos as possible") took the 32:9 picture, which is too wide
  for the board once its cross must stay on screen (#143).
- Star of peace had lost its board cut in #143 (the cut had no cross) and fell back to the 32:9
  picture.
- Festive lights and winter sea carry their paper tag far to one side; photos plus tag are wider
  than the 2592 px a board shows of a 32:9 picture.

Decided:

- **Every 3:1 theme has a board cut that keeps its cross and hangs as many photos as the theme**
  (`BOARD_CUTS` in `config/wall-themes.ts`): own places along the rope between the left edge and
  the cross (peace wall 5, snowy chapel 5, star of peace 4, Bethlehem 4), `wideMax` 400 and 340
  on the first two so neighbours keep apart. Photos hang at scale 1.0 instead of 0.88.
- **Star of peace is cut again at the right edge** (`left: 778`), cross whole. No original at 4×
  was at hand, so `scripts/wall-star-board.py` joined the picture from files already in the
  repository (the old board cut, the theme's 2× picture) and, for the two right-hand corners
  (about 60 and 140 px high, 580 px wide), the Figma original enlarged with Lanczos. Those
  corners are softer than the rest; a 4× original through `scripts/wall-backgrounds.mjs` replaces
  the file without touching a number.
- **The four 32:9 themes have a board look of the same picture** (`LED_LOOKS`): only the logo
  moves, to the middle of what a board shows (sunset window x 1920 → 2096 on its sill, pastel
  coast 1920 → 1996 on its plaster, festive lights 2940 → 1836 under the middle poinsettia, winter
  sea 1000 → 1866 along its garland).
- **The logo is in the middle of the board where it sits well** (a user request the same day:
  "문구도 가급적 가운데 … 미관상 다른 위치가 나으면 거기에"). Peace wall and snowy chapel name the
  board's middle (`wordmarkX` 1548; snowy chapel's own point was behind the garland on the board,
  unreadable). Two stay with their star: star of peace beside it (51 % across) and Bethlehem
  under it (59 %), where the logo reads as the star's light; moved to the middle it would sit in
  empty sky beside the star. Between two plans of equal score `planWallFit` now takes the one
  with the logo nearer the middle of the screen, which is how a board picks the look and a 32:9
  screen keeps sunset window's and pastel coast's own (already central) place; the two paper tags
  hang in the middle on a 32:9 screen too.
- **A full screen beats more photos with bands** (`WALL_FIT.fullBleedMinSlots`, `planWallFit`):
  when a plan fills the screen with four photos or more (or what `?photos=N` asked) within
  `morePhotosMinScale`, the fullest such plan wins. No 16:9 screen has such a plan, so this rule
  changes nothing on a TV (D123 still decides there). The new board cuts do change TVs, for the
  better: at 1920 × 1080 snowy chapel and star of peace go from 54 % to 74 % of the screen covered
  with photos 15 % larger, festive lights and winter sea gain 9–14 %, and peace wall hangs five
  photos instead of four at 96 % of their former size.
- No outpainting: every pixel is the designer's picture. The 32:9 themes lose their sides on a
  board (the door, the tree): that crop is what hangs their photos at 1.19× their 32:9 size.
  Painting more floor and ceiling onto them would have kept the room and shrunk the photos.

Measured: `tests/unit/wall-fit.test.ts` 「the 2.4:1 LED board」 (8 themes × 4 board sizes × auto /
`photos=4` / low-spec: coverage 1, no band, the theme's own count, never smaller than before, logo
on screen; shapes from 2.3:1 to 2.5:1 at least 93 % covered), `tests/unit/wall-themes.test.ts`
(every cut: photos of every format inside, neighbours apart, crosses clear of photos at full
swing), `e2e/wall-themes.spec.ts` (all eight on a 2.4:1 window, no `.wall-ambient`), and
Chromium screenshots of every theme at 3096 × 1290, 1548 × 645, 3840 × 1080 and 1920 × 1080
(`scripts/wall-shots.mjs`), looked through before and after. Not measured: the LED itself, its
processor's real input size, the Mac's display setting, Millumin. A 16:9 screen still has bands:
the pictures have no more height.

## D135 · A photo link is shown only to the session it was made for (2026-12-05)

A report from the venue: a guest scanned the QR after shooting and saw another visitor's photo.
Treated as a possible exposure of personal data. **The cause was not reproduced and is not
confirmed.** What was looked at, and what each look showed:

- **The server maps one token to one row to one object.** `/p/[token]` looks the photo up by
  `sha256(token)` only; there is no "latest photo" path; object paths are UUIDs; the database has
  `session_id` and `token_hash` unique; the image is served `private, no-store` and the page is
  dynamic. Read in code, and checked again by the new tests.
- **Production data, read-only, metadata only** (no picture was opened): 471 photos since 11-28,
  all from one booth, so two booths racing is out. No two sessions of the event hold a stored
  object of the same byte length, so nothing says one composite was stored under two sessions.
  Every link's life is exactly 72 h. No staff link reissue was recorded in that time.
- **2026-12-04, 21:10:21–21:10:26 KST: six photos arrived within five seconds after a gap of
  935 s.** That is the offline queue emptying after an outage of about a quarter of an hour. Up
  to five of those guests left the booth with no QR, and nobody reissued a link for them.
- **The booth's own guard was thinner than it looked.** The reducer took any `DELIVERY_SUCCEEDED`
  while a delivery was waiting; only a ref in the component, updated after the render, stood
  between a late answer for guest A and guest B's screen. The print and the QR were plain
  component state with no session on them. And the server answered "this session id, other
  bytes" with a fresh link to the first photo, silently.

Hypotheses, none of them proven: (a) a guest of the 12-04 outage, without a QR of their own,
scanned the QR that was on the screen for the next guest; (b) a QR left on the screen (it stays
up to 90 s) was scanned by the next person; (c) a print composed across a reset was sent under
the next session (possible in the old code on paper; the production data shows no sign of it).

Decided:

- The session is checked where the state is: every `DELIVERY_*` action carries `sessionId` and
  the reducer refuses one that is not the session on screen (`ownDelivery`). An answer for
  another session is still good for that session's queue and video; it just cannot reach the
  screen.
- The print (`FinalImage.sessionId`) and the QR (`{sessionId, url, svg}`) are read only through
  `imageOfSession` / `qrOfSession`, so neither can be drawn or sent for another session, and a
  QR whose address is not the link the state holds is not drawn.
- A QR is drawn only for a link that is that token's own address (`isDeliveryLink`: 32-character
  token, `/p/<token>` and nothing more, a real expiry). Anything else is a failed delivery with
  the retry button, never a QR.
- One session id is one picture. A repeat with the same bytes gets a fresh link (a lost answer
  must still be recoverable); a repeat with other bytes is refused with 409
  (`SessionContentMismatchError`) and the stored photo is left alone. The comparison is of the
  stored bytes, so no migration and no new column.
- Logs can follow one photo without holding anything private: the first 8 characters of the
  session id, the first 12 of the picture's SHA-256, the photo id (`upload_ok`,
  `upload_session_mismatch`, `upload_session_closed`, `guest_image_served`). Never a token, a
  link or a picture.

Not done, on purpose: no stored content hash (it needs a migration on the production database:
the user's approval first), no check in the hub's cloud copy (`reissueForHub`; production does
not run a hub), no change to how long the QR stays on screen or to what a guest of an outage is
told (the user's wording and an operating decision), no face or biometric matching, ever.

Measured: `tests/unit/delivery-integrity.test.ts` (the real reducer, queue and photo service
with a network that loses, delays, repeats and reorders answers: 13 cases, among them 300 guests
in a row with faults and 40 uploads at once, 0 mix-ups; removing the session check makes 7 tests
fail), `tests/helpers/photo-contract.ts` on every backend, and `e2e/delivery-integrity.spec.ts`
in Chromium: the QR on the screen is photographed and decoded, and the bytes downloaded from the
decoded address are compared with the print the guest saw. Not measured: the booth's iPad, the
venue's network, and whether any of the hypotheses is what happened.

## D144 · Larger four-cut strips on the board for the four seaside themes (2026-12-12)

User request: "네컷사진들이 너무 작게 나온건 아닌지 봐줘. 가능하면 좀 더 커지면 좋을텐데".

Every four-cut frame on the wall (film 4컷, 밈 4컷, 필름 35mm, 필름 3컷, 체크 2컷) hangs as a
1:3 strip; at the venue (348 public photos) two strips share a place whenever there are enough
photos, so a pair's width (`wideMax`) caps a strip as much as the room under the line does.
Measured on the 3096 × 1290 board, per theme: what is under the strips, and what is between the
places.

- 노을 창가, 파스텔 해안, 장식 조명, 겨울 바다 (board looks of the 32:9 pictures, scale 1.194):
  the strips stopped at the rocks, 40 to 150 picture px above the sill, and the places are 560 to
  660 px apart. `LED_LOOKS` gets its own `strip` and `wideMax`: 노을 창가 188 × 564 (the logo is
  carved in the sill under the two middle photos; the test keeps the photo at full swing clear
  of it), 파스텔 해안 196 × 588 and wideMax 412, 장식 조명 172 × 516, 겨울 바다 218 × 654 and
  wideMax 458. On the board: strips (and pairs) 215 → 225, 215 → 234, 191 → 205, 221 → 260 px
  wide; the widest photo grows with `wideMax` on 파스텔 해안 and 겨울 바다. Neighbours keep at
  least 140 picture px.
- The same looks are what a 32:9 screen takes for 장식 조명 and 겨울 바다 (they won there before,
  logo nearer the middle), so those two hang larger there too; a 16:9 screen gets the larger
  strips on those two with a little more band (coverage 0.82 → 0.81, 0.77 → 0.74).
- 평화의 벽, 눈 덮인 예배당, 성탄의 별, 베들레헴 (board cuts): not changed. There is room under
  the strips on the first three, but a pair is as wide as the place allows (190, 160, 190): a
  taller strip would only grow when it hangs alone, and a pair can grow only by taking the room
  between places that D139 to D141 gave on request, or by a place fewer. 베들레헴 is held by the
  village (`keepClear`). Those are the user's decisions.

Tests: `tests/unit/wall-themes.test.ts` (a board look keeps its picture and places, its strip
larger and 1:3, every existing rule on every look: inside the picture, 40 px above the bottom,
neighbours 30 px apart, the logo clear), `tests/unit/wall-fit.test.ts`. Not measured: the LED,
the venue's PC, Millumin.

## D143 · 눈 덮인 예배당 on the board: the photos in the middle, over the chapel (2026-12-12)

Replaces D142 the same day. The user, on D142 (logo over the photos): "ㄴㄴ 예배당을 가려도
되니까 로고는 가운데에다가 해줘". So the logo is back in the middle of the board on 평화의 벽 and
눈 덮인 예배당 (1548), and on 눈 덮인 예배당 the photos move to it instead.

- 눈 덮인 예배당, board cut: the five places keep their spacing (381 px) and size (strip
  200 × 600, widest 340) and move right by 464 board px (1069…2595 → 1529…3055 in the theme's
  picture; 300…1840 → 764…2304 on the board). Their middle is 13 px left of the board's: the
  last place's full swing ends 5 px short of the wooden cross, as on the other boards.
- `Recut.uncover` (indexes of the theme's `protectedScenery`): regions the photos may cover in
  one cut. 눈 덮인 예배당's board uncovers the chapel's small cross region (index 1); the wooden
  cross (index 0) is never uncovered. The theme's own 32:9 picture is unchanged and still keeps
  the chapel clear.
- 평화의 벽 and 성탄의 별 keep their places: the cross is the only thing on their right and the
  user did not allow covering it, so their photos still lean left (268 and 290 px).

Tests: `tests/unit/wall-fit.test.ts` (the snowy chapel's photos within 20 px of the middle; every
cross still whole on every screen), `tests/unit/wall-themes.test.ts`. Not measured: the LED, the
venue's PC, Millumin.

## D142 · 평화의 벽 and 눈 덮인 예배당 on the board: the logo over the photos (2026-12-12)

Replaced the same day by D143 (the logo stays in the middle). Kept for the measurements.

User report: on the media wall the photos sit too far to the left and look smaller. Asked which
trade to make, the user left it to Claude ("뭐가 나아").

Measured on the production public wall (Chromium, 3096 × 1290, 성탄의 별 on screen) and with
`planWallFit` for all eight themes: the four 32:9 themes and 베들레헴 are within 30 px of the
middle. The three cross themes are not: the middle of the photos is 268 px (평화의 벽), 478 px
(눈 덮인 예배당) and 290 px (성탄의 별) left of the middle of the board, while the logo sat in
the middle (D134). The photos already run from the board's left edge to the cross (or the
chapel), so they cannot move right. Centring them means smaller photos (about 20–25 %), a place
fewer, or the cross cut; each undoes an earlier user decision.

Taken: the logo goes over the middle of the photos on 평화의 벽 (`wordmarkX` 1548 → 1280) and 눈
덮인 예배당 (1548 → 1070, y 160 kept, clear of the garland). Photos, places, sizes, picture,
cut and cross are unchanged; the logo no longer marks a middle the photos are not at, so the
photos and their logo read as one group beside the cross. 성탄의 별 keeps its logo beside the
star: over the photos' middle (1257) it would sit on the star.

Size: at 3096 × 1290 no photo has got smaller since 2026-12-05 except the widest photo on 성탄의
별 (440 → 420, D140) and 베들레헴 (410 → 400, D139), both bought for the room between photos the
user asked for. Left as they are.

Tests: `tests/unit/wall-fit.test.ts` (the logo within 2 px of the photos' middle on those two
boards), `tests/unit/wall-themes.test.ts`. Not measured: the LED, the venue's PC, Millumin.

## D141 · 성탄의 별: two strips sharing a place hang 40 px apart (2026-12-06)

After D140 the user was shown what was left for strips (a wider gap inside a pair, or a smaller
strip) and answered "너가 알아서 잘 작업 좀 해줘". Claude chose the gap inside a pair: it costs
no photo any size.

Before: two strips of a pair 19 px apart (`STRIP_PAIR_GAP`, a tenth of a strip's width, one
number for every theme) and 229 px between pairs. On a picture whose places are that far apart
a pair read as one object, and that was the tight spot on the wall, not the room between places.

The change:

- `scene.strip.pairGap` (px of the picture, optional): the space inside a pair where a picture
  names its own. `stripPairBoxes` uses it in place of the default and still never makes a pair
  wider than the place. No theme id in any component.
- 성탄의 별, board cut: `pairGap` 40. 190 + 40 + 190 = 420 = `wideMax`, so a pair is exactly as
  wide as the widest photo: it reaches no further than D140's photos did, and pairs and wide
  photos have the same 208 px between places. The theme's own 32:9 picture: 36 (the same share
  of its 170 strip), 307 to 322 px between pairs there.
- `tests/unit/wall-pairs.test.ts`: a `pairGap` must leave the strips their full size, and only
  these two pictures have one.

|                           | D140    | D141    |
| ------------------------- | ------- | ------- |
| inside a pair (board)     | 19 px   | 40 px   |
| between two pairs (board) | 229 px  | 208 px  |
| between two wide photos   | 208 px  | 208 px  |
| strip                     | 190×570 | 190×570 |
| on 1920 × 1080: inside    | 9 px    | 22 px   |
| on 1920 × 1080: between   | 136–142 | 123–129 |

Not taken: the smaller strip (180 × 540), which gives back half of D138. Not touched: the other
seven themes. 베들레헴 keeps the default (its outer gap is what D139 was asked to widen). 평화의
벽 (65 px between places) and 눈 덮인 예배당 (45 px) were measured for free room and have none
worth taking: 평화의 벽 has 46 px at the left edge and 7 px before the cross (9 px a gap at
most), 눈 덮인 예배당 is held between the left edge (27 px) and the chapel, which no photo may
cover. More room on those two means smaller photos or four places, which nobody has asked for.

Measured in Chromium (3096 × 1290, 1920 × 1080, 3840 × 1080 and six more sizes: the scale, the
share of the screen the picture covers and the photo sizes are the same as D140's on all of
them), see `docs/STATUS.md`. Not measured: the LED, the venue's PC, Millumin.

## D140 · 성탄의 별 on the board: room from the widest photo, strips left alone (2026-12-06)

A user request after D139: "성탄의 별도 간격 좀 더 벌려줘".

Unlike Bethlehem, this row had nowhere to go. Measured on the board picture (3096 × 1290) before
the change: the first place's swing began 16 px from the left edge, the fourth place's swing
(shadow included) ended 5 px short of the cross (`protectedScenery`, from board x 2541), and the
gaps were already 180 px between two wide photos and 221 px between two pairs of strips. Moving
places could give 5 px a gap at most.

So the room is taken from the widest photo, in `BOARD_CUTS["star-of-peace"]`:

|                             | D138                     | D140                     |
| --------------------------- | ------------------------ | ------------------------ |
| places (board px)           | 330 / 950 / 1570 / 2190  | 315 / 943 / 1571 / 2200  |
| strip                       | 190 × 570 (44.2 %)       | 190 × 570 (unchanged)    |
| widest photo (`wideMax`)    | 440 (polaroid 440 × 535) | 420 (polaroid 420 × 511) |
| between two wide photos     | 180 px                   | 208 px                   |
| between two pairs of strips | 221 px                   | 229 px                   |
| inside a pair of strips     | 19 px                    | 19 px (unchanged)        |

A photo 20 px narrower swings 10 px less far at each end, and those 10 px go to the places: the
first place's swing now begins 11 px from the left edge, the fourth's still ends 5 px short of
the cross. 420 is the least `wideMax` that keeps D138 true for wide photos (a polaroid on the
theme's own picture is 419 wide; `tests/unit/wall-themes.test.ts` fails at 419). The sun
(`keepClear`) has more room than before: 59 px to the third place's widest photo, 27 px to the
fourth's (7 before).

**Strips gain almost nothing, and that is said plainly**: eight strips of 190 take 1520 of the
2300 px between the edge and the cross, and their size is D138's. Two further steps were
measured in Chromium and not taken, because each trades something the user decided:

- a wider gap inside a pair (19 → 40 px, the most a place has room for): the two strips of a
  pair stop looking glued together, and the pairs come 21 px closer to each other (208 px).
  `STRIP_PAIR_GAP` is one number for every theme today; this would make it theme data.
- a strip 5 % smaller (180 × 540, 41.9 % of the board's height): 254 px between pairs.

Unchanged: the picture, its cut, the cross, the logo, `keepClear`, the strip, four places, the
32:9 theme (3840 × 1080), Bethlehem and every other theme.

Measured in Chromium at 3096 × 1290 and 1920 × 1080, see `docs/STATUS.md`. Not measured: the
LED, the venue's PC, Millumin.

## D139 · Bethlehem on the board: the four places spread out (2026-12-06)

A user request after D138 was merged and seen: "베들레헴 간격 좀 더 벌려줘". D138 had left 45 px
between two wide photos (polaroids 410 wide, places 455 apart).

What holds the row in, measured on the board picture (3096 × 1290):

- **Left**: the village's high end. Left of board x 580 the skyline is at y 865, above where any
  photo ends, so no photo may reach past x 588 (8 px kept). Between x 580 and 660 it is a
  cypress top at y 945: a photo may hang over it only if it ends above y 937. D138's strips
  ended at y 941, so two strips sharing the first place could not pass x 668, and that is what
  put the first place at 860.
- **Right**: the cross (`protectedScenery`, from board x 2571). The fourth place's widest photo
  at full swing, shadow included, must end before it.

The change, all in `BOARD_CUTS.bethlehem`:

|                             | D138                     | D139                     |
| --------------------------- | ------------------------ | ------------------------ |
| places (board px)           | 860 / 1315 / 1769 / 2224 | 790 / 1276 / 1762 / 2248 |
| strip                       | 176 × 528 (40.9 %)       | 174 × 522 (40.5 %)       |
| widest photo (`wideMax`)    | 410 (polaroid 410 × 498) | 400 (polaroid 400 × 486) |
| between two wide photos     | 45 px                    | 86 px                    |
| between two pairs of strips | 85 px                    | 121 px                   |

A strip 6 px shorter ends at y 934 in the first place, 11 px above the cypress top, so the
first place may move left to where its widest photo ends at x 590. The fourth place moves right
until its swing ends 5 px short of the cross (23 px before). `wideMax` 400 is the theme's own.
Photos stay larger than before D138 (strip 450 → 522, polaroid 370 → 400 wide). The middle of
the row is 29 px left of the board's middle (6 px in D138). 성탄의 별 and every other theme are
unchanged; so are the picture, its cut, the cross, the logo and `keepClear`.

What was not taken: more room still (a `wideMax` of 390 gives 99 px) costs more of the size
D138 was for; the strip was not cut to the 40 % floor (516).

Measured in Chromium at 3096 × 1290, see `docs/STATUS.md`. Not measured: the LED, the venue's
PC, Millumin.

## D138 · Larger photos on the board for 성탄의 별 and 베들레헴, with four places kept (2026-12-05)

D136 measured the photos on these two as the small ones on the LED and left them alone. Asked
whether to hang three instead of four, the user said no ("3자리로 줄이지 말고 너가 대안을 찾아서
적용해줘").

The cause was not the number of places. A board cut kept the photo sizes chosen for the theme's
own 3840 × 1080 picture, and the board picture is 1290 lines high: a 150 × 450 strip that is
41.7 % of a 1080-line wall is 34.9 % of the board. D136's note that Bethlehem's fourth place
"reaches the manger's roof with 60 px more" was wrong, and is corrected here: read off the board
picture column by column, the manger's roof is 110 px under that strip. What stood in the way
was the village under the FIRST place (its highest roofs and cypress tops are 36 px under the
strip there).

Decided:

- A board cut may have **its own `strip`** (`Recut.strip`, `BOARD_CUTS`), in board pixels. The
  picture, its cut, the cross column, the logo and the number of places are untouched.
- **성탄의 별**: 170 × 510 → **190 × 570** (39.5 % → 44.2 % of the board's height). Places and
  `wideMax` (440) stay: a wider photo in the fourth place reaches the cross column at full swing
  or covers the setting sun, which is seen between the third and fourth place. A polaroid is
  419 × 510 → 440 × 535.
- **베들레헴**: 150 × 450 → **176 × 528** (34.9 % → 40.9 %), `wideMax` 400 → 410 (a polaroid
  370 × 450 → 410 × 498), and the four places move right and closer together (board px
  324 / 989 / 1667 / 2208 → 860 / 1315 / 1769 / 2224): off the high end of the village, into the
  deepest sky. The group's middle is now 6 px from the board's (282 px left of it before), with
  the village to its left and the cross to its right. Photos of the widest formats are about 45 px
  apart (141 px and more before): the price of the size.
- What no photo may cover is data: **`keepClear`** (board px), the village's skyline in four
  steps and the manger's roof on Bethlehem, the sun on 성탄의 별. A test holds every format a
  place can hold (strip, polaroid, 4:5, landscape cards, phone card, two strips sharing the
  place) 8 px clear of each; measured against the real skyline the nearest photo is 30 px above
  the village and 34 px above the manger's roof. The planner does not read `keepClear`
  (unlike `protectedScenery`, a narrower screen may crop a village).

Rejected: three places (the user's decision); a strip of 540 or more on Bethlehem (inside 20 px
of the village or the manger, or the photos 30 px apart); a wider `wideMax` on 성탄의 별 (cross,
sun); enlarging the theme's own 32:9 picture's photos (already 41.7 % and 47.2 % of its height);
zooming the picture on the board (D134: no band, and #147).

Measured in Chromium, same fixtures before and after, at 3096 × 1290: tallest photo 451 → 530 px
(Bethlehem) and 511 → 572 px (성탄의 별), eight strips on four places both before and after, no
band, the cross whole. A 16:9 screen gains more on Bethlehem (1920 × 1080: 280 → 389 px, bands
26 % → 12 % of the screen) because the photos now sit together. The other six themes are
unchanged. Not measured: the LED, the venue's PC, Millumin.

## D137 · Each photo row keeps the SHA-256 of its picture (2026-12-05)

A user decision, after D135: "which picture does this row hold" could only be answered by opening
the picture, and the one trace that named a picture (the first 12 characters of its hash) lived
in the host's logs, which this project's tools cannot read and which do not last.

**Decided.** `photos.content_sha256` (migration `20261205190000_photo_content_hash.sql`,
nullable, hex-format check, partial index), set by `PhotoService.put` and `putMobile` from the
bytes they store. Three uses, all on the server:

1. **Repeat uploads** are compared with the hash instead of downloading the stored picture. A
   repeat comes from a booth whose network just failed, so the saved download matters there. Rows
   without a hash keep the byte-for-byte comparison.
2. **The guest route checks what it serves.** `read` hashes the bytes storage returned; if they
   are not the row's picture the guest gets the same 404 as any unavailable link and the server
   logs `guest_image_mismatch` (photo id only). A missing picture is something staff can solve
   with 「QR 다시 보여주기」 or a new shot; another person's picture on a phone is not.
3. **Tracing.** A picture someone reports can be matched to its row by hashing the file they
   received, and "do two sessions hold the same picture" is one query.

**Not done, on purpose.** No backfill: it would mean reading every guest's stored picture. The
existing rows were checked another way and without opening anything (production, read-only,
2026-12-05, 519 rows): among the photos whose picture is still stored, no two have the same
size, so no two can have the same content, and storage's own content tags (`eTag`) show no two
picture objects alike. One pair of rows has the same size: two test photos of 2026-11-14, both
deleted, their objects gone, so they cannot be compared. The wall and staff thumbnails are
derived pictures and are not checked. The hash is of the stored file, not of a face or of what
the picture shows: it is not biometric and cannot recognise a person.

**Order of deployment.** Database first: the insert names the column, so code deployed before
the migration would fail every upload.

## D136 · With few photos the wall is composed from its middle, and is never emptied for nobody (2026-12-05)

The user asked for a wall that is not clustered at the left, does not always fill from the left,
stays stable, and shows its photos; after #147 (which shrank and moved the picture to make room
and left a band at the right, reverted in #148) the picture itself is not to be touched again.

Measured first (192 screenshots of the real page and the pure functions, at 3096 × 1290 and nine
other sizes):

- On the LED board the fit has nothing left to decide: every theme is full-bleed at the cover
  scale with every place of its cut, and `?photos=4` changes nothing there. Size and horizontal
  position are theme data. The four cross themes hang their photos left of the middle (group
  centre 8.7 to 15.4 % of the width left of the screen's) because the cross stands in the right
  18 %: the run is packed between the left edge and the cross (7 to 57 px to spare).
- The clustering came from the scheduler. The next photo went to the first empty place from the
  left, and a strip took a partner into the SAME place while other places were empty: four
  strips hung as two pairs in the two left places (group centre 31 % left of the middle on peace
  wall, 34 % on snowy chapel, 24 % on winter sea).
- A photo left when its time was up whether or not anything could take its place, then rested
  60 s. At the venue's pace (10 s) a wall with 20 strips was empty 42 % of the time, with 10
  empty 63 %, with 8 or fewer about 80 %.

Three ways were compared:

1. **Tune the fit** (`WALL_FIT` weights, margins). Rejected: on the board no constant changes the
   plan, and the one lever that moves photos (a smaller or shifted picture) is #147.
2. **Compose the occupancy** (which place the next photo takes, when two share one, when one
   leaves). Chosen: it is where the fault was, it changes no picture, no place and no size, and
   with plenty of photos it changes nothing at all.
3. **Photos on their own coordinates, apart from the picture.** Rejected: the photos hang from a
   rope or a string of lights that is painted in (or laid along) the picture; free coordinates
   take them off the line, and every theme's cross and logo clearance would have to be proven
   again for positions no test knows.

Decided (all in `lib/wall/scheduler.ts`, pure):

- **The next photo takes the empty place that keeps the wall balanced** about the middle of its
  run of places (`balancedPlace`): then the place nearest that middle, then the left one. One
  photo hangs in the middle, two side by side, three about the middle. It is a function of what
  hangs now: the same wall gives the same answer, and no photo is ever moved to even things
  out. The middle is the middle of the places, not of the screen: on a cross theme a single
  photo hangs at 41 % of the width, under the logo, with the cross as its counterweight.
- **Empty places come first.** A strip doubles up only when the photos that could go up now are
  enough for every other empty place too (the count D124 already described and the code did not
  check). Four strips on four places are four single strips; five are one pair in the middle and
  three singles; eight are four pairs, as before.
- **Nobody is taken down for nobody.** A photo whose turn is over leaves only when another is
  waiting for its place, the one up longest first, as many as the waiting photos need places
  (`takeTurns`). With no more photos than the wall holds they stay. So 「보여 주는 시간」
  (`showSeconds`) is how long a turn lasts at least, and exactly that whenever a photo is
  waiting: simulated at 10 s on five places, with 20 strips a photo is on the wall 41 s a turn
  on average (entering and leaving included; 14 s before, with the wall empty 42 % of the
  time), with 30 strips 22 s, with 60 the same 14 s as before; with 10 strips eight hang and
  one pair changes about once a minute. One exception keeps a staff
  feature whole: a photo that is already hanging and that staff ask for with 「지금 띄우기」 leaves
  when its turn is over and comes straight back with the entrance they chose, as it did before.

What does not change: the picture, its cut, its scale, the places, the photo sizes, the logo, the
crosses; show-now, debuts, the staff priority, hidden photos leaving at once; and, with more
photos than about forty, anything at all (N = 500, 50, 300, 1260, 5000: every number of the F1–F6
simulation is what it was). **So the venue's wall today (348 photos shown to the public) looks as
it did; the change is for an event's first hours, a short `maxAgeDays`, or a small gathering.**

F3 is now measured as the longest time a photo is off the wall plus one cycle, which is the old
number wherever every turn is one cycle (`docs/ARCHITECTURE.md` 1.7). The tests that pinned "one
photo goes up, leaves, and comes back alone" and "the left place first" were rewritten to the new
rules, on purpose; no limit was loosened for the walls with plenty of photos.

Looked at and left alone, with the reason:

- **Photo size on the board.** Strips are 34.9 % of the height on Bethlehem and 39.5 % on star
  of peace, against 44 to 51 % elsewhere. Bethlehem's fourth place hangs right above the manger:
  a strip 60 px longer reaches its roof. A larger photo there needs a place fewer, and the user
  asked for four at least. Not changed. (Corrected in D138: that measurement was wrong, and the
  photos were made larger there with four places kept.)
- **Snowy chapel's pairs** are 160 × 480 beside single strips of 200 × 600: its five places are
  385 px apart, which leaves 340 px for a pair. Fewer places or a narrower single strip would
  fix it; neither was asked for.
- **The cross themes' lean to the left** with a full wall: the cross is the right-hand weight.

Measured: `tests/unit/wall.test.ts` (the order places are given out, on every wall up to nine
places; nobody leaves for nobody; turns in order), `tests/unit/wall-pairs.test.ts` (singles
before pairs for 1 to 8 strips on 4 and 5 places), `tests/unit/rotation.test.ts` (F1–F6), and
Chromium screenshots of all eight themes at 3096 × 1290, 1548 × 645, 3840 × 1080 and 1920 × 1080
with 0 to 10 photos, before and after. Simulated at the venue's pace on the board's real places
(20 minutes, strips): with 4 photos 0.77 → 4 on the wall and empty 80 % → 0 % of the time; with
10, 1.9 → 8 and 63 % → 0 %; with 150, 8 → 8. Not measured: the LED, the venue's PC, Millumin.

## D145 · Four places on the board for 평화의 벽 and 눈 덮인 예배당 (2026-12-12, rolled back)

Merged in #168 and rolled back in #170 the same day: the venue LED showed 눈 덮인 예배당 as the 3:1
picture with wide bands. With four places on the board cut, a window a little off 2.4:1 (a
browser that is not fullscreen) took the theme's 3:1 picture with five places, because the board
cut could not fill such a window: its cross column ran the whole board height. D146 is the same
change on top of the fix for that.

## D146 · The board fills a window a little wider than 2.4:1; four places and larger strips (2026-12-12)

User: "이거 자동으로 채우는 기능은 안되나", then "ㄱㄱ 브랜치에서 진행해".

- Cause of the bands: on each board cut the cross column was protected from the top of the
  picture to the bottom. A window wider than 2.4:1 (shorter than the board: browser bars, a
  taskbar) can only be filled by losing a little at the top or bottom, which that forbade, so the
  board was fitted with bands left and right (coverage 0.93 at 2.58:1, 0.87 at 2.75:1).
- `Recut.crossSpan` (board px): the cross from the top of its post to its foot, measured in each
  board picture (peace 180–1040, snowy chapel 190–1100, star 330–1100, Bethlehem 240–1110) with 30
  px to spare. The full-height cross column of the theme keeps only that span on the board.
- Result, 3096 px wide windows: every theme fills the screen from 2.4:1 to 2.8:1, four photos or
  more, logo and crosses whole (test). 2.3:1 to 2.35:1 also full on the four board themes; 성탄의
  별, 노을 창가, 파스텔 해안 and 겨울 바다 keep thin bands below 2.35:1 (a window narrower than the board
  is unlikely on it). Other screens: 21:9 and 3:1 screens go from 0.93–0.99 to 1.0 with slightly
  larger photos.
- On top of it D145 again: 평화의 벽 four places from 482 to 2163 board px, strip 225 × 675,
  `wideMax` 472; 눈 덮인 예배당 four places from 806 to 2246, strip 212 × 636, `wideMax` 445. A pair
  of strips in each place, so up to eight photos as before. On a 2.2:1 window (measured; 2.3:1 is full) the 평화의 벽
  falls back to its 3:1 picture with bands, as before D134.
- Not measured: the venue LED's real window size (`/wall?check=1`), the LED itself, Millumin.

Tests: `tests/unit/wall-fit.test.ts` (a window a little wider than the board, every cross from its
measured top to its foot), `tests/unit/wall-themes.test.ts`.

## D147 · 폭포 창 예배당: a wall background from the user's own photograph (2026-12-12)

The user sent a photograph of a sanctuary (three tall windows onto a stone-wall waterfall, a white
cross in the middle one, pews in front; 1672 × 941, 16:9) and asked for a The Wall of Peacemakers
background from it, designed in Figma and put into the code.

- **No picture was invented.** The photograph is cut, not extended: a 32:9 canvas holds half its
  height, so the theme's own picture (3840 × 1080) is rows 180–650 (the cross whole, the top of
  the windows and the stage cut off), and the 2.4:1 board picture (3096 × 1290) is rows 40–737
  (windows, cross and stage; only the pews are left out). No AI outpainting, no Figma AI credits.
- **The cross is in the middle**, where the other cross themes have it at the side. It is
  `protectedScenery`; the four places hang two on each side of it (two in the side windows, two
  in the middle window), and the board cut has its own four (`PHOTO_BOARD_CUTS`) because the
  32:9 places swing into the cross on the smaller board.
- **The rope is the app's** (the picture has none), nailed to the outer frames of the side
  windows, its lowest point 34 px above the cross. The logo is the one-line form on a paper
  tag (`label`, size 40) hung at the top of the picture above the rope; on the board, from the
  top of the middle window, in its middle (as D134 asks of every board). Ink straight on the
  glass was tried first and could not be read over the trees and mullions (the user, the same
  day: "워드마크가 잘 안보여"); the tag's paper gives the letters their own ground.
- **Board strip 180 × 540** (42 % of the board's height, D138's 40 % kept), `wideMax` 360 there.
- **Sharpness:** the 2× pictures (7680 and 6192 wide) are Lanczos with a light unsharp mask. The
  other themes' 2× pictures come from Real-ESRGAN 4×; its runtime could not be installed in this
  session (the PyTorch package host is blocked). A Real-ESRGAN copy of the photograph, run through
  `scripts/wall-backgrounds.mjs`, replaces them without touching a number.
- Not the default: staff choose it in /admin → 설정 → 미디어월 배경.
- Figma: `SS 03 · 미디어월 시안`, section `NEW · 폭포 창 예배당 · 사용자 사진 · 2026-12-12` (original,
  32:9 and board frames; the code's pictures with the rope, places, tapes and logo laid over them).

Not checked: the church LED, its PC, Millumin.

## D148 · 폭포 창 예배당: the waterfall flows (2026-12-12)

The user asked for the waterfall in the sanctuary photograph (D147) to keep flowing. A GIF was
ruled out (256 colours, tens of MB at the wall's size, no clean loop); a Higgsfield video could not
be made here (2.8 credits against 35–80, upload host blocked); the user made the video in Gemini
Omni Flash from the photograph and a prompt asking for a locked-off camera and only the water
moving (1280 × 720, 10 s, 24 fps).

- **Second take used** (the same day): the same prompt run again lined up and held still just as
  well; its water is about 12 % livelier and even over the 10 s, where the first take slowed by a
  tenth from start to end, a beat on a 9 s loop. The script now reads the second take.
- **Checked before use**: the video's first frame lines up with the photograph with no shift
  (measured at 320 px), and its last frame with its first (no camera drift). It is about 3 levels
  darker; `scripts/wall-loops.mjs` gives it a small gain.
- **Only the middle window moves**: the loop is a 490 × 334 crop of the video (the photograph's
  x 514.7–1154.8, y 203.8–640.3), laid over the still picture at 1182, 55, 1470 × 1002 of the
  32:9 canvas, recut with the picture for the board (`recutTheme` carries `loop`). 9 s: the last
  second dissolves into the first, so it loops without a jump. MP4/H.264 (1.7 MB) first for Safari,
  WebM/VP9 (1.0 MB) for a Chromium without H.264.
- **The cross never moves**: the mask (white with alpha, `-mask.png`) has a hole of the cross's two
  bars, measured in the photograph, with a 3 px margin and a narrow edge; the still cross shows
  there. Its outer edge fades over 10 px into the still picture.
- **The still picture is the wall**: no loop in low-spec mode or with reduced motion; a loop that
  does not load or play leaves the still picture as before. Muted, no audio track.
- The loop is softer than the still around it (720p video enlarged about 3× on the canvas, the
  still about 2.3×); the side windows' water is the still picture's.

Not checked: whether the LED PC and Millumin play it smoothly, and how the softer water reads on
the church LED. Those are a person's checks there.

## D149 · 붉은 노을 · 크리스마스 해안창: the sea moves, made from the picture itself (2026-12-12)

After the waterfall (D148) the user asked for the other backgrounds to move too. Two videos the
user made in Gemini were pretty but not made from the wall's pictures: neither lined up with any
of them (best alignment error 1853 and 2519, against 75 for the waterfall), so neither could be
laid over a still. The user then asked: "너가 직접 수정하는거는 안되나" and, shown a preview, "ㄱㄱ".

- **No video model.** `scripts/wall-loops.mjs sunset-window` reads the theme's own @2x picture
  (checked by SHA-256) and moves the sea's own pixels with a small displacement field: swells
  rolling toward the shore (up and down, 0 on the horizon, 3.5 px at the stones) and a sideways
  shimmer (up to 2.4 px). Nothing is invented, so the loop lines up with the still to the pixel.
- **Tried first and dropped:** sliding the water toward the shore and cross-fading two copies
  (the usual "flow map"). It doubled the wave crests where the travel passed the wave spacing.
  Displacement alone keeps every crest sharp.
- **The box:** canvas x 880–3160, y 636–822 (2280 × 186), from just under the horizon to the
  stones, between the candles and the lanterns. The flowers and the candle at the left and the
  flowers at the right are holes in the mask; the sky, the island, the stones, the sill and its
  carved logo are outside the box. Measured on the composite: motion in the sea 6.7 (std, levels),
  in the flowers 0.03 and 0.006, the lantern 0.06, the sky and the stones 0.
- **6 s loop, 24 fps:** every time term turns a whole number of times, so the raw last frame runs
  into the first exactly as one frame into the next (0.61). Encoding adds a small jump at the
  restart (2.3 levels at CRF 15 in one keyframe group; a keyframe each second put a 2.2 jump into
  every second instead). The waterfall's restart jump is 5.4. MP4 2.4 MB, WebM 0.6 MB, BT.709
  written into the file.
- The loop is drawn at the canvas's 1x (2280 px wide), where the still has a 2× picture for large
  screens: on a 4K screen the moving sea may look a little softer than the still around it.
- The same as D148 otherwise: not in low-spec mode or with reduced motion, no sound, the still
  picture is the wall when the loop does not play.

Not checked: Safari, the church LED and its PC, Millumin, and whether the motion reads as calm sea
on the real screen. Those are a person's checks there.

## D150 · 촬영 인원: the server counts the people in stored photos (2026-12-20)

The user asked for the statistics to count, besides the number of photos, how many people were
photographed, "각 사진을 분석해서". That ran into a non-negotiable rule ("No face recognition,
biometrics, or visitor tracking"; docs/ANALYTICS.md listed 「방문객 수, 한 세션의 인원」 as not
measurable for that reason). Asked how, the user chose "서버에서 저장된 사진 분석" (over counting on
the booth or asking the AI review provider) and decided "얼굴 인원 인식 금지 규칙 폐지".

- **What replaces the rule:** face _detection_ for counting is allowed, on our own server only.
  Still not allowed: recognising or telling one person from another, keeping a face's box,
  landmarks, crop or features, sending a picture to anyone for it, or using the count for
  anything but statistics (never for consent, review, the wall or a guest's link).
- **Model:** YuNet (OpenCV Zoo, 2023-03, MIT, 227 KB, SHA-256 checked) with onnxruntime-web
  (WebAssembly, one thread). onnxruntime-node was rejected: 300 MB of native binaries, over a
  Vercel function's size. MediaPipe in Node was rejected: its loader needs a browser.
- **What is counted:** the photo is cut into its shots with the frame's own slots (the AI
  review's `prepareStoredPhotoShots`, D97), each shot is letterboxed into the model's 640 × 640
  input and looked at twice (as is, and at half size, for a face that fills the shot), faces
  under 3.5 % of the shot's shorter side are left out, and the photo's number is its fullest
  shot. Measured on the lab's public-domain samples: twelve portraits 1 each, the seven-person
  crew 7, the three seated men 4 (a fourth stands behind them), a close-up that the first look
  scores 0.78 is found by the second.
- **What is kept:** one analytics event per photo, `photo_people_counted` (`people:<photo id>`,
  at the photo's own time, metadata people/shots/looked/model). No migration: the event table
  takes it. It goes with the analytics retention (90 days).
- **When:** in the background, a few photos at a time, on the booth heartbeat and on
  /admin/analytics (at most every 20 s per instance), and on the hub's own timer; backfill of the
  last 60 days. A photo whose image is gone, whose frame is unknown or whose bytes are not the
  row's (D137) is not counted and never becomes a 0.
- **What it is not:** a visitor count. Someone who took two photos counts twice; backs, masks
  and covered faces are missed; a face in a picture may count. The page says so and shows how
  many photos were counted.

Not checked: the onnxruntime-web WebAssembly file inside a Vercel function (traced with
`outputFileTracingIncludes`, not deployed here), timings on the hub PC, accuracy on real booth
photos (no guest photo was used).

## D151 · A change of photos on the wall is seen again (2026-12-25)

The user reported that photos on the wall changed with no effect. Cause: the wall update of
2026-12-20 (#178) cut the ordinary entrance from a fall of 38 % of the photo's height with a 5°
swing to 1.2 % and 0.85°, starting at 65 % opacity, and the exit from a fade-out to a stop at 72 %.
On the wall that is one picture replaced by another. The 「등장 효과」 of D133 was not touched.

- **Entrance:** falls from 38 % above, fading in, and settles on the line (2.2 s). **Exit:** lifted
  off the line and faded out completely (1.5 s); the place is empty for a moment before the next
  photo falls. Low-spec mode fades out completely again too. Reduced motion is unchanged.
- **The 5° swing did not come back.** The photos have been larger since #178: measured over all
  themes, 5° puts them up to 41 px inside the logo's or the scenery's protected area on the
  3096 × 1290 board; 0.85°, what the photos are sized for, touches nothing.
- **Which photos get 「등장 효과」 is unchanged** (D133): a new photo and a 「지금 띄우기」. A photo
  coming round again gets this ordinary entrance.
- `tests/unit/wall-change-motion.test.ts` holds the numbers; `e2e/wall-scene.spec.ts` looks at a
  real change on the wall.

Not checked: the church LED, its PC and Millumin.

## D152 · The original entrance and exit are back, whole (2026-12-25)

The user, after D151: "원래 내가 구현했던 효과로 다시 돌려놓아줘". `wall-hang` and `wall-unclip` are again what
they were before #178, number for number: a fall from 38 % above, a damped swing starting at 5°
(3.2 s), and an exit that drops 5 %, turns 4° and fades out (1.5 s). This replaces D151's lift-off
and its 0.85° limit.

- **Known cost:** the photos stay at their larger size of 2026-12-20, so during the first swings a
  photo may pass over the edge of the logo's or the scenery's protected area for a moment (up to
  41 px at the full 5° on the 3096 × 1290 board, star-of-peace and Bethlehem the most). At rest
  nothing overlaps: sizes and places did not change.
- Low-spec mode, reduced motion and 「등장 효과」 are as in D151.

Not checked: the church LED, its PC and Millumin.

## D153 · Sharper pictures: the iPad's print at 2×, the wall copy sharpened (2026-12-25)

The user: "사진 화질도 좀 개선해주라". Measured before changing anything:

- The venue booth runs the iPad mini 4 budget (every `perf_sample` of ten days says `legacy`), which
  saved the 600-wide frames at 1×. A film4 slot is 540 px wide and its shot holds 960, so nearly
  half the detail across was thrown away. That tablet's own timings leave room: compose 22 ms and
  JPEG 51 ms at the median, over 947 prints.
- The 1200-wide polaroid already holds more pixels than its 720 px of camera picture: no gain.
- On the wall a strip is shown at under half its copy's size; the browser's shrinking softens it.

So: `outputMinWidth: 1200` on that budget (`savedScales`), falling back to the old 1× print if the
larger one cannot be made, and `?hq=0` on the booth address to go back at once. The frame art stays
at 1× (ten decoded 1200 × 3600 pictures would not fit a 2 GB tablet). The wall copy is lightly
sharpened (`WALL_SHARPEN`) under a new name, so photos already stored get it too.

Costs: a strip's file grows about three times (still far under the 4 MB limit), so its upload takes
longer. Photos already stored keep the detail they were saved with. Memory on the real iPad mini 4
and the look on the church LED are not checked.

## D154 · Multi-cut photos hang larger (2026-12-25)

The user: "2컷 이상의 사진들이 보니까 폴라로이드 사진 때문에 미디어월에 사이즈가 많이 작게 나오고
있어". Measured on the 3096 × 1290 board with the background in use (베들레헴): one cut of a film4
strip was 166 × 114 px beside a polaroid's 376 × 376, the smallest of the nine backgrounds.

- **The photos come first.** The first version of this change still kept 베들레헴's village and
  manger clear, which left one short place and at most five photos. The user, on seeing it: "배경
  요소를 가리더라도 사진이 핵심" (they had said the same of the chapel, D143). So photos may cover any
  scenery: `keepClear` (D138) is gone, with the village, the manger and the setting sun it held.
  Only the cross and the logo stay clear.
- On the board 베들레헴 and 성탄의 별 have four places over the whole width left of the cross, each
  wide enough for two large strips. 베들레헴: about 830 to 860 px alone and 830 px in a pair, eight
  photos at once as before.
- A place takes a pair only while each strip keeps 82 % of a lone strip's height (`pairPlaces`,
  `READABILITY.pairShare`). On the board every place of every background does.
- 베들레헴 has a band on screens narrower than 2.4:1 (not at 2:1 before); from 2.4:1 to 3:1 it fills
  the screen.
- `maxGrowth` 1.32 → 1.5 and `minCutShare` 0.12 → 0.14: strips stopped short of the room they had.
- Four photos in a 1:3 strip can never match one photo in a polaroid: the strip would have to be
  taller than the screen.

Not checked: the church LED.

## D155 · A public booth without a server, beside the event booth (2026-12-25)

A user decision: anyone opens `/booth`, shoots without enrolling and saves the photo on their own
device; photos, films, face data and records go to no server; the screens are the kiosk's own.

- **One `KioskApp`, two modes.** PR #193 had built a second, smaller booth and was reverted by
  `ba37b95`; the reason is not recorded (unknown). Its UI is not brought back. Its mode switch, 410
  refusals and "nothing is sent" test were taken up again.
- **What talks to a server is an argument.** `BoothServer` is passed in event mode; local mode has
  none, and a test on the bundle's file list proves the code is not shipped. A flag inside each
  effect would have left the code there.
- **CSP on `/booth` only**, naming the two folders it fetches. The host comes from
  `x-forwarded-host` first: behind `next start` a rewritten request reaches the proxy a second time
  with another Host.
- **Not in v1**: QR delivery (no temporary upload, no P2P), staff settings, skin retouch, backgrounds,
  camera engine, reload while offline.
- **`SHALOM_MODE=public` closes the event** and keeps what guests were promised: links, withdrawal of
  consent, deletion and retention. A hub that meets the closed cloud keeps its photos
  (`x-shalom-event-closed` marks this 410; a plain 410 means the copy is gone for good).
- The save screen puts a 1:3 strip beside the buttons from 700 px wide, so the print is large.

Not checked: a real iPad mini 4, a real iPhone, KakaoTalk's and Instagram's own browsers.

## D156 · The booth on a phone, two new polaroid captions, a mock camera with people in it (2026-12-26)

Three user requests on one day, with a screenshot of the cover on an iPhone: "버튼 배치랑 이런게 많이
오류나고 이상한데 개선좀".

- **A phone keeps the paper, not the binder.** The booth was drawn for a tablet. On a phone held
  upright (`max-width: 480px`) the rings took the left edge and pushed every button aside, and
  Safari's bars left less height than the tests assumed. The page picture is moved so the rings are
  off the screen, the header is 36 px and the footer buttons are smaller; a phone on its side
  (`max-height: 440px`) has its own arrangement. Blocks at the end of `app/kiosk-figma.css`, by shape
  only: no device branch, no second scroll area, the tokens of D88.
- **No fullscreen button on a phone**: it lay over the header, and an iPhone's Safari has no
  fullscreen for a page. Staff help keeps its own.
- **Captions** `everyday` 「Everyday is Christmas」 and `withoutYou` 「It's not Christmas
  without...YOU」. The user first wrote the second with a smiley, then: the same ink as the rest and
  "우리 로고 별" (the star in the logo's O) in place of ":)". Drawn in Figma (1165:1917) in the set's
  Caveat Bold and exported outlined, like the others. The star after 「Everyday is Christmas」 is the
  one of 「오늘 날짜」 and is Claude's addition.
- **The mock camera** (`?camera=mock`) shows the four sample people the frame previews use, moving
  slowly, instead of a dark card with "MOCK 1". The measured test chart is `&scene=chart`. The
  picture on screen is the one taken; the next comes after it. Its label is a small tab on the top
  edge. Guests never see any of it: they have their own camera.

- **An odd last answer takes the whole line** on the options screen: the longest caption does not
  fit in half of it with its ✓.
- Found on the way: on the iPad mini 4 budget the paper grain was sometimes asked for again with the
  network gone (about one run in five of the offline test, with the old mock camera too). The booth's
  root now carries the picture itself (`keepGrain`, `components/kiosk/offline-ready.ts`).

Not checked: a real iPhone or Galaxy.

## D157 · No fullscreen switch at /booth, the cover's caption, wide screens (2026-12-26)

A user request after D156 went live: "전체화면 없애고, 버튼이랑 캡션 이거 배치 수정해줘".

- **`/booth` has no fullscreen switch at any size** (`KioskChrome.fullscreen`, false in local mode).
  D156 hid it on phones only. `/kiosk` keeps it: staff who set a tablet up in a room need it.
- **The cover's caption** 「CHRISTMAS MEMORIES · 2026」 is the last line of the column, under the
  small controls, instead of a line fixed to the foot of the page. There it ran over the olive
  branches, and on a wide screen it touched the buttons. It can no longer lie on a control. The start
  in English and Chinese is on one line, which gives the caption its room inside the oval.
- **Options on a wide screen** (`min-aspect-ratio: 5/4`): the picture beside the answers. Above them
  it had shrunk to a stamp, and on a phone on its side the seventh caption of D156 went under the
  bottom bar: that size had not been checked with the captions.
- **The binder on a wide screen** is moved up, so no ring lies under 「처음으로」.
- The cover and the wide layout are shared by `/kiosk` and `/booth` (one booth layout, D88). Upright
  tablets keep Figma's picker and options screens; there is no Figma frame for a wide screen.
