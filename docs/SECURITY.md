# Security model (Phase 2–4)

Scope: a church Christmas event with one to a few kiosks, guest phones on any network, and a few
volunteer staff. The goal is proportionate protection for guests' photos, not enterprise
security.

## Assets

1. **Guest photos.** These are images of people, including children. They are the main asset.
2. **Upload capability.** Anyone who can upload can fill storage, or later put content in the
   wall moderation queue.
3. **Server secrets:** Supabase service-role key, kiosk session secret, enrollment secret, cron
   secret.

## Threats and what stops them

| Threat                                                           | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone guesses photo links                                      | 192-bit random tokens (`crypto.randomBytes(24)`). Guessing is infeasible. Per-IP rate limit on guest routes.                                                                                                                                                                                                                                                                                                                                                                                                    |
| A leaked DB dump or file listing reveals links                   | Only `sha256(token)` is stored. Object paths are random UUIDs, not tokens.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A guest learns the storage location or forms a direct bucket URL | The bucket is **private** (`public = false`, no storage policies for anon/authenticated). Bytes go through `/p/[token]/image` on the server. No signed URLs or paths are ever sent to clients (tests assert this).                                                                                                                                                                                                                                                                                              |
| Probing which tokens existed                                     | Unknown, malformed, expired and deleted all return the same 404 page or response.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Random internet clients upload                                   | `/api/photos` requires an enrolled-kiosk session (HttpOnly cookie, HMAC-signed, expiring, checked against a non-revoked `kiosks` row).                                                                                                                                                                                                                                                                                                                                                                          |
| Secrets shipped in frontend JS                                   | No secret has a `NEXT_PUBLIC_` name. The enrollment secret is typed by staff into a form and compared server-side. E2E checks the served JS bundles for secrets.                                                                                                                                                                                                                                                                                                                                                |
| CSRF using the kiosk's cookie                                    | `SameSite=Lax` (cross-site POST/fetch never carry it), plus an `Origin` check on every state-changing route. Uploads also need a non-simple content type and custom headers, which trigger a CORS preflight that is never approved.                                                                                                                                                                                                                                                                             |
| Lost or stolen kiosk tablet                                      | Revoke it: `POST /api/operator/kiosks {"action":"revoke"}`. This works immediately because every request checks the row. Rotating `KIOSK_SESSION_SECRET` invalidates every kiosk at once.                                                                                                                                                                                                                                                                                                                       |
| Enrollment secret brute force                                    | Minimum 20 characters (recommended: 32 random). Rate limit: 10 tries per 15 minutes per IP. Every failure is logged.                                                                                                                                                                                                                                                                                                                                                                                            |
| Replayed upload                                                  | Idempotent by `session_id`: one row and one object. A replay only rotates the token of a row created **by the same kiosk** while its link is still active. Another kiosk gets 409. The session id only exists in the kiosk's memory and IndexedDB.                                                                                                                                                                                                                                                              |
| Oversized or malicious body                                      | Body is read with a hard 4 MB cap regardless of `Content-Length`. Allowlist of `image/jpeg`/`image/png`. Magic bytes are checked, and JPEG must end with EOI. The frame id must be known and the session id must be a UUID. The bucket also enforces size and MIME limits.                                                                                                                                                                                                                                      |
| Anon Supabase key leaks (if ever added to the frontend)          | RLS is enabled with no policies, and all table privileges are revoked from `anon`/`authenticated`. The integration tests prove anon can't select, insert, list, sign or download.                                                                                                                                                                                                                                                                                                                               |
| Broken production config (e.g. localhost QR)                     | `parseServerConfig` refuses non-https or private-network `PUBLIC_BASE_URL`, missing or weak secrets, and disabled kiosk auth in production. The kiosk shows a staff error and logs `config_invalid` at boot.                                                                                                                                                                                                                                                                                                    |
| Photos kept forever                                              | Retention cron deletes the objects and marks rows `DELETED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Wall abuse                                                       | Consent can only be set by the kiosk that took the photo. YES → `PENDING`. Nothing auto-approves. A DB constraint makes `APPROVED` impossible without consent.                                                                                                                                                                                                                                                                                                                                                  |
| An unmoderated or withdrawn photo reaches the wall               | `/api/wall/feed` returns only `wall_eligible_photos` (APPROVED ∧ consent ∧ not deleted). The image route re-checks the row on every request. A hidden or deleted photo leaves the screen within one poll (10 s). After 2 min offline the wall drops every cached photo.                                                                                                                                                                                                                                         |
| PAUSE WALL / SHOW HOLDING SCREEN ignored by a stale display      | Applied on the server: the feed sends no photo ids and the image route returns 404 while either switch is on.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Anyone opens /wall or its APIs                                   | By design since D86: the page needs no enrollment. The feed and image routes classify every request. An enrolled display gets `wall_eligible_photos`; anyone else is the **public audience** and gets only `wall_public_photos` (the wall rule AND consent given with the public-wall notice on screen), and nothing at all while staff have the public wall switched off (the default). Photos consented before D86 can never become public. Responses carry ids only — no tokens, storage paths or kiosk ids. |
| An anonymous wall viewer changes what the wall shows             | It can only read. `/api/wall/shown` and the heartbeat need a kiosk session (401). The public feed is always newest-first and ignores `?on=`. Per-address rate limits on feed and image.                                                                                                                                                                                                                                                                                                                         |

Wall rotation (Phase 2-3): `/api/wall/shown` accepts only photo ids from an enrolled display
(never from the public audience),
same-origin, at most 50 per report and 60 reports a minute. A forged report can only change the
order of photos that are already approved; it can never add a photo to the wall. "지금 띄우기"
is a staff API, refused for anything not approved with consent, and audited.

## Kiosk enrollment flow

```
staff opens /kiosk/enroll on the kiosk device
  → types device name + KIOSK_ENROLL_SECRET (server-only env)
  → POST /api/kiosk/enroll  (same-origin, rate-limited, constant-time compare)
  → server inserts kiosks row, sets
      ftl_kiosk=v1.<kioskId>.<iat>.<exp>.<HMAC-SHA256>; HttpOnly; SameSite=Lax; Secure; Max-Age=90d
  → redirect /kiosk
every upload/consent: verify HMAC + exp + kiosks.revoked_at is null
sliding renewal: a fresh cookie when < 1/3 of lifetime remains
```

Guests never see any of this. On an expired or revoked device, `/kiosk` shows a staff screen, and
uploads already queued wait in IndexedDB ("기기 등록 필요") until the device is enrolled again.

## Staff (Phase 3)

| Threat                                      | Mitigation                                                                                                                                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anyone with a Supabase account opens /admin | Authorization requires an **active `staff_members` row**, checked server-side on every page and API. Public signup is disabled and OTP uses `shouldCreateUser: false`. A non-staff login is signed out and its cookies expired in the same response. |
| Discovering who is staff                    | The OTP endpoint answers identically for every email and only sends codes to active staff.                                                                                                                                                           |
| OTP guessing                                | 6-digit codes expire in 10 min. Supabase Auth limits verification, and our endpoints add per-IP / per-email limits.                                                                                                                                  |
| Ex-staff keeps access                       | Deactivation is checked on the next request (tested), not at token expiry.                                                                                                                                                                           |
| Stolen staff session cookie                 | Cookies are HttpOnly, SameSite=Lax and Secure. Sessions refresh via `proxy.ts`. Sign-out revokes the refresh token.                                                                                                                                  |
| CSRF on staff actions                       | Every staff mutation requires same-origin + `application/json` (forces a preflight that is never approved).                                                                                                                                          |
| Kiosk ⇄ staff confusion                     | Staff APIs ignore the kiosk cookie, and kiosk APIs ignore the staff session (both tested).                                                                                                                                                           |
| Silent, unaccountable changes               | Audited mutations commit with their `audit_events` row in one SQL transaction. The log is append-only (trigger + grants). Actors are stored as ids, not names.                                                                                       |
| Deleted photo lingers                       | Tombstone first (link dead), then bytes removed. The retention job retries leftovers. DELETED is terminal in app and DB.                                                                                                                             |
| Staff images leak                           | Server proxy after the staff check; `private, no-store`; thumbnails are private objects too. No storage URL ever reaches a browser.                                                                                                                  |
| Enrollment code reuse / guessing            | One-time, 15 min, SHA-256 stored, atomic consume, rate-limited per IP, ~40-bit space.                                                                                                                                                                |
| Supabase user JWT used against PostgREST    | RLS on every table with no policies, and privileges revoked from `authenticated` (tested with a real user JWT).                                                                                                                                      |

## Shared administrator password (D84)

`/admin` opens with `KIOSK_ENROLL_SECRET`, the same password that enrolls a booth (a user
decision: one credential to hand to volunteers, no second administrator password).

| Threat                                   | Mitigation                                                                                                                                                                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password guessing                        | Refused for /admin when shorter than 12 characters (use 20+ random). Constant-time compare. Per address: 30 attempts and 8 wrong passwords per 15 min. No global lock on purpose (it would let a stranger lock the operators out). Failures logged, never the value. |
| A booth session used as an administrator | Separate cookie (`ftl_admin`) and a separate MAC key (admin-only label + the password). A kiosk or PIN cookie never verifies as an administrator, under either cookie name (tested).                                                                                 |
| An administrator session used as a booth | Kiosk routes read only `ftl_kiosk`. Logging in enrolls nothing; enrolling sets no administrator cookie (tested).                                                                                                                                                     |
| Password in the browser                  | Typed into one field, sent once over the same origin, cleared after every attempt. Not in any bundle, storage, cookie or log (E2E checks storage and cookies).                                                                                                       |
| CSRF / cross-site login                  | Same-origin + `application/json` on the login route and on every staff mutation; `SameSite=Lax`, HttpOnly, Secure.                                                                                                                                                   |
| The password leaks                       | Change `KIOSK_ENROLL_SECRET`: every administrator session ends at once (the key depends on it). Enrolled booths keep working; new enrollments need the new value.                                                                                                    |
| A copied session cookie                  | Valid until it expires (12 h, `ADMIN_SESSION_HOURS`) or a secret changes. Sign-out only clears the browser that signs out: the session is stateless.                                                                                                                 |
| Who did it?                              | Every action through a shared session is audited under one fixed id (공용 관리자). The log cannot say which person. Use the personal login (`/admin/login?staff=1`) where that matters.                                                                              |

## Hub staff login (FTL_ROLE=hub)

| Threat                                | Mitigation                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PIN guessing                          | 6 digits, trivial PINs refused (`000000`, `123456`…). scrypt hash. **5 wrong PINs per person per 15 min**, keyed by staff id (not IP), plus 20 tries per IP. Wrong PIN, unknown person and inactive person look identical.     |
| PIN or hash leaks                     | Only the scrypt hash is stored, apart from the staff row; it never appears in staff lists, API responses or audit rows (tested).                                                                                               |
| Someone claims a fresh hub            | The first staff member needs the one-time setup code printed in the hub's own console. It works only while the hub has no staff, once, rate-limited, same-origin.                                                              |
| Forged or replayed staff cookie       | `s1.<id>.<iat>.<exp>.<pinSetAt>.<hmac>`, HMAC key derived from `KIOSK_SESSION_SECRET` with a staff-only label, so kiosk cookies never verify as staff cookies (tested). Every request re-checks an active staff row.           |
| Ex-staff or a leaked PIN keeps access | Deactivation and PIN resets end existing sessions on the next request (`pinSetAt` must match). Default session 14 h (`STAFF_SESSION_HOURS`).                                                                                   |
| Lost USB backup stick                 | It holds guest photos and staff PIN hashes (scrypt), never `.env.local` secrets or guest tokens (only hashes). Kept by the event lead; the mirror forgets deleted photos on the next run; deleted after the event (RUNBOOK 8). |
| Booth help mode used as a back door   | `/api/kiosk/help` needs the kiosk cookie and a staff PIN, shares the per-person wrong-PIN limit with the login, and issues no cookie: the booth menu only touches the booth (camera, its queues, reload).                      |
| Sniffing on the venue LAN             | The hub serves plain HTTP, so cookies are not `Secure` there. The LAN must be the dedicated, password-protected router (D42), never the congregation Wi-Fi.                                                                    |

## Hub → cloud QR copy (`/api/hub/*`, D43, D57)

| Threat                                            | Mitigation                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone else uploads to or deletes from the cloud | `/api/hub/*` needs `Authorization: Bearer HUB_SYNC_SECRET` (constant-time compare, at least 32 chars, must differ from the kiosk and cron secrets). Without the secret configured the routes answer 404. Failures are logged and rate-limited. |
| A leaked hub secret                               | It can only upload, reissue or delete **hub copies** (no kiosk). It cannot read photos, list anything, touch kiosk uploads, consent, moderation or staff. Rotate it on both sides; the hub keeps its queue meanwhile.                          |
| A lost hub laptop                                 | It holds the hub secret, not the Supabase service-role key. Guest tokens are never stored on the hub, so old QR links cannot be recovered from it.                                                                                             |
| Photos in transit                                 | `CLOUD_BASE_URL` must be https in production.                                                                                                                                                                                                  |
| A rescan kills a guest's QR                       | Per-photo lock on the hub: the kiosk's QR request and the background worker never upload the same photo twice at once.                                                                                                                         |
| Staff delete does not reach the cloud             | Queued as `DELETE_PENDING` and retried until the cloud confirms; shown on the hub overview ("삭제 대기 N건").                                                                                                                                  |

## Remote Camera (D100, `docs/REMOTE_CAMERA.md`)

| Threat                                  | Mitigation                                                                                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A stranger links their phone to a booth | Pairing needs a staff-made code: 8 random characters (≈8.5e11), single use, 10 minutes, one live code per kiosk, only its SHA-256 stored. Guessing is limited to 10 tries per address and 60 per 10 minutes overall; wrong, used and expired codes give the same 400. |
| A stolen or leaked camera cookie        | `ftl_camera` is HttpOnly, SameSite=Lax, Secure on https, 30 days, signed with its own key (derived from both booth secrets). Revoking the pairing in /admin kills it at once: every call re-checks the pairing row.                                                   |
| A booth, phone or visitor acts as staff | The mailbox accepts staff commands (`cmd`) only from the admin route; booth and camera messages are parsed per sender (`parseSignal`). Booth, camera and staff cookies never stand in for each other.                                                                 |
| Someone watches or records the stream   | No public streaming. Video and photos travel phone → iPad over DTLS-encrypted WebRTC and never through the server. The server stores only short-lived signaling (2 min) and numbers/codes. Audio is never requested.                                                  |
| A photo is kept without a decision      | The phone holds a finished photo in memory only until the booth acknowledges it (or 60 s). The server never sees it. The staff "test capture" thumbnail (160 px) is dropped after two minutes.                                                                        |
| Oversized or malformed signaling        | Bodies ≤ 40 KB, SDP ≤ 24 KB, strict schema per message type, per-pairing mailbox cap (300), per-booth and per-camera rate limits.                                                                                                                                     |
| A damaged or forged photo is used       | A photo is accepted only for the pending request id, with the announced length and CRC-32 (damage check; authenticity comes from DTLS + pairing). Late results are dropped.                                                                                           |
| Replay of an old offer or command       | A restarting page skips the mailbox backlog; offers older than 20 s are ignored; messages carry a per-connection id and are discarded when it does not match.                                                                                                         |
| TURN credentials                        | Only from the `REMOTE_CAMERA_ICE_SERVERS` server setting, sent to a paired camera and an enrolled booth only. A wrong value is ignored (default STUN) and shown to staff.                                                                                             |
| Need to stop it                         | `REMOTE_CAMERA_DISABLED=1` makes every route a 404; revoke the pairing; remove `?camera=remote` from the booth address.                                                                                                                                               |

The QR carries the code in the address (`/camera/remote?code=…`), so a request log (Vercel) can contain a code. It is single use and dead after 10 minutes, and the page removes it from the address bar at once.

Not covered: a compromised venue Wi-Fi can see that a WebRTC link exists and its endpoints, not its
content. The phone page is public HTML (it holds no secret). Nothing was tested on Apple devices.

## The booth without a server (`/booth`, D155)

No cookie, no secret, no store. The page's CSP allows fetches to `/looks/` and `/frames/` only, so
even a mistake in its code cannot reach `/api` or another site; the header is on `/booth` only. Saved
files stay on the device they were saved on: the save screen says so, and on a shared tablet
whoever runs it has to clear them. `SHALOM_MODE=public` refuses new pictures on the server (410), so
an event booth left open somewhere cannot add any. Details: `docs/LOCAL_BOOTH.md`.

## Accepted limitations

- **Rate limits are per server instance** (in memory). On Vercel each instance counts separately
  and resets on cold start. The real protections are kiosk auth, 192-bit tokens and a long
  enrollment secret. If abuse is ever observed, move the limiter to a Postgres table; Redis is not
  needed.
- **One shared password for booths and /admin** (`KIOSK_ENROLL_SECRET`, D84, the user's
  decision). Whoever can enroll a booth can moderate, delete and change settings, and the audit
  log shows the shared operator, not a person. It also still enables the old operator API. Keep
  it long and random, give it only to people who run the event, and rotate it afterwards.
- **The public wall address is public.** With the public wall on (D86), anyone who has the address
  sees the photos whose owners agreed to that, for as long as they are approved. Nothing stops a
  viewer from taking a screenshot. The switch is off by default and staff can turn it off at any
  time; the address is not linked from anywhere and is marked `noindex`.
- **One staff role.** Every active staff member can do everything in /admin, including adding and
  deactivating other staff. Keep the list short.
- **Email is the staff login factor.** Whoever controls a staff mailbox can log in. Use personal
  mailboxes, not shared ones.
- **Anyone holding a guest link can view the photo** until it expires. That is the product: the
  link is the credential. Default lifetime is 72 hours.
- **The kiosk device itself is trusted.** Someone with the unlocked kiosk can upload. Physical
  supervision is assumed.
- `x-forwarded-for` is trusted for rate-limit keys. That is correct behind Vercel; on a bare
  server (the hub) it can be spoofed, which only weakens the per-IP limits. The per-person PIN
  limit does not depend on it.
- **Hub PINs are shared verbally.** Whoever learns a staff member's PIN and reaches the venue LAN
  can act as them until the PIN is reset. Reset PINs after the event and when staff change.
