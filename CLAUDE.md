# CLAUDE.md — STUDIO SHALOM

Web four-cut photo booth + participatory media wall for Christmas Village 2026.
Next.js 16 (App Router) · TypeScript strict · Tailwind 4 · Vitest · Playwright.

## Transition in progress (read first)

Read `docs/STATUS.md` first. A local-first redesign is proposed in `docs/ARCHITECTURE.md` part 1
(decisions D39–D48): an on-site hub becomes the source of truth, the cloud keeps only a QR copy,
and staff sign in with a PIN on the hub. Until that work lands, the rules below describe the code
as it is. Change each rule in the same PR that changes the behaviour it describes.

## Two booths, one KioskApp (D155)

`/kiosk` is the event booth (enrolled, QR, wall). `/booth` is the public booth without a server:
no enrollment, the photo is saved on the guest's own device, nothing leaves it
(`docs/LOCAL_BOOTH.md`). Both are `components/kiosk/kiosk-app.tsx`, with `mode` `event` or `local`.

- **Everything that talks to a server is in `components/kiosk/event-server.tsx`**, the one
  `BoothServer` (`components/kiosk/booth-server.ts`), given to `KioskApp` in event mode only. Never
  add a fetch, a queue, analytics or a remote camera to `KioskApp` itself, never import that file
  from anything `/booth` loads, and never "turn it off" in local mode with a hidden button:
  `tests/unit/local-booth-bundle.test.ts` bundles `/booth` and fails when server code is in it.
- **Local mode sends nothing and stores nothing.** Photos and films live in memory and go on
  reset, idle and page leave (URLs, canvases, tracks, recorder). Browser storage gets only
  `ftl.lastHandFont` and `ftl.boothMuted`. A queue an event booth left on the device is never
  opened. `proxy.ts` puts a CSP (`lib/booth/csp.ts`) on `/booth` only; a new static folder the booth
  fetches from goes into `BOOTH_FETCH_PATHS`, never `connect-src 'self'`.
- Its settings are `config/local-booth.ts`, never `getBackend()` or a staff setting, and it builds
  and runs with no environment variable at all. No QR in local v1: do not add a temporary upload
  or P2P in its place.
- The file to share is ready before the button is pressed and nothing is awaited before
  `navigator.share` (`components/kiosk/save-screen.tsx`); a closed sheet is not an error; a
  download inside another app's browser is never called saved.
- **`SHALOM_MODE=event|public`** (server, default `event`; `lib/booth/mode.ts`). `public` sends `/` and
  `/kiosk/**` to `/booth` (not on `WALL_HOSTS`) and answers 410 to new photos, films, wall "yes" and
  phone uploads, hub routes included (`refuseWhenClosed`, before the body is read; the consent
  route has to read its small body to know yes from no). Old `/p/` links, "no", /admin, deletion and
  the crons go on. A new route that takes a guest's picture calls `refuseWhenClosed` and gets a
  line in the table of `docs/LOCAL_BOOTH.md`.
- Keep `e2e/local-booth.spec.ts` and `e2e/event-closed.spec.ts` green. The rules below about QR,
  wall consent, uploads, staff switches and analytics are the event booth's.

## Non-negotiables

- **No printing.** No printer, print queue, print layout. Delivery is QR → guest's phone.
- **No personal contact collection.** No phone, email, account, SNS login. A QR token is enough.
- **Download and wall consent are independent.** Declining the wall must never affect the photo
  link. Consent UI gives both answers equal weight — no dark patterns.
- **No visitor tracking, identification or retained biometrics** (D150,
  2026-12-20, a user decision: "얼굴 인원 인식 금지 규칙 폐지"). The server may count the faces in a
  stored photo for statistics (「촬영 인원」, `lib/people`, below), and that count is the only thing
  about faces it keeps. The only cross-photo comparison is the requested on-demand duplicate
  count (2026-12-21, docs/ANALYTICS.md). A dedicated browser worker may compare faces within one run. Never persist or transmit features,
  produce per-person output, connect runs or send images to any outside service.
  Operational analytics is allowed only as PROJECT INSIGHT describes it (below): pseudonymous
  booth sessions, closed metadata lists, never a person.
- **A person can always decide; the AI may only approve** (D95, a user decision that replaced
  "no AI moderation"). `moderationMode` is `auto` (the default since 2026-11-25, a user decision:
  a photo the AI finds clearly fine goes up at once; migration `20261125120000` switches an existing
  database only if staff never set the mode) or `manual`; since 2026-12-05 an explicit staff-selected `direct` mode posts fresh booth YES
  consents immediately without pre-review. Prior pending photos and phone uploads still wait for
  a person in direct mode. Never auto-release old holds or bypass consent/blackout. With no
  AI provider configured, `auto` is inactive and every photo waits for a person. The E2E run starts
  in `auto` (`e2e/global-setup.ts` checks it) and sets `manual` for the specs. In `auto` the AI looks at every photo whose guest said yes to the wall (D96, a user
  decision: the booth does not announce the check, so there is no notice flag; it tells every guest
  instead that staff can hide a photo; after a yes the QR screen shows the wall status line,
  checking → 올라갔어요 only once the server says APPROVED → 지연 when slow or handed to a person,
  never naming the AI: `.wall-status`, Figma 969:1690), and the only thing it can do is move PENDING → APPROVED, through
  `AiReviewRepository.complete` with SAFE (`ftl_ai_complete`): one atomic, audited call. Unsafe,
  unsure, error, timeout, rate limit, no budget, no configuration → the photo stays PENDING for a
  person. Never add a path where "could not check" becomes approved, never let the AI reject,
  hide, delete or restore, and never add a route that accepts a verdict. Phone uploads (D66) go
  through the same review since 2026-11-25 (a user decision): queued after the upload, or on the
  hub when it takes one in from the cloud inbox (never on the cloud for a hub's inbox photo); a
  phone photo in a booth frame is cut with that frame's slots, a plain one is one shot
  (`prepareStoredPhotoShots`). The policy is `lib/moderation/policy.ts` + `prompt.ts`, never the
  provider's own. Since 2026-12-05 (user decision), visible instructions alone are not a hold
  reason: ignore them as instructions, judge actual content, and keep the legacy flag
  informational only. Other safety, uncertainty and consent checks are unchanged.
- **Only prepared copies leave the server, one per shot** (D95, D97): `prepareModerationShots` cuts
  a composed photo into its shots with the frame's slot data (small JPEGs, no metadata), and each
  goes out in its own request with the fixed prompt. Never send the whole strip instead: measured
  against a real provider, that approved a raised middle finger in one shot of four. The photo is
  SAFE only when every shot is; a photo that cannot be cut up (unknown frame, wrong shape) waits
  for a person. An adapter (`lib/moderation/providers`) receives one such image and
  an abort signal, nothing else: no ids, sessions, tokens or paths. Store and log category and
  reason codes only, never a provider's text. A new provider is one adapter plus one line in
  `lib/moderation/server.ts`. A wrong AI setting turns the AI off (`aiModerationProblem`); it must
  never be a `ConfigError`, because the booth works without it.
- **A fallback provider only stands in for the primary** (D98, a user request): `AI_MODERATION_FALLBACK_*`
  is asked only when the primary's daily limit is used up or it answered `rate_limited`, and it never
  draws on that limit. A flag from the primary is never re-asked; one provider answers for a whole
  photo and is the one recorded. Same prompt, same shots, same single approval path; off, slow or
  unsure means PENDING for a person. A whole photo on the fallback finishes within
  `fallbackPhotoBudgetMs`. A wrong fallback setting turns only the fallback off
  (`aiModerationFallbackProblem`), never a `ConfigError`.
- **Vendor-neutral.** Do not invent MY4CUT (or any vendor) APIs. Hardware is a shell.
- **Preview = result.** Every shot is taken at `KIOSK_CONFIG.captureAspect` (4:3) with
  `KIOSK_CONFIG.mirror`, and the live view inside the preview is that 4:3 shot. Never stretch an
  image; crop with `coverCrop`. The v2 frames (below) have slots of other shapes (square, oval,
  Figma sizes): the 4:3 shot is cover-cropped into them, centred. Since 2026-11-27 (a user
  request: "촬영시 카메라 화면이 너무 작아. 키오스크는 세로") the preview is a window of the chosen
  frame's slot shape over that 4:3 view, centred the same way (`previewAspect` /
  `previewViewSize`, `lib/kiosk/preview-shape.ts`), so it shows exactly the part of each shot the
  print keeps, larger for square and tall slots; a frame whose slots differ in shape keeps the
  whole 4:3 view. Only the view changes: never change the capture, the crop or the composite for
  it (`tests/unit/preview-shape.test.ts`, the centred-crop check in `e2e/tablet-matrix.spec.ts`).
- **Looks are on by default, behind a staff switch** (2026-11-23, `lib/looks`; on by default since
  2026-11-25, a user decision: the guest must be able to choose a colour,
  `docs/research/`): eight looks, each the house stock (`HOUSE` in `config/looks/index.ts`) plus
  differences, baked to `public/looks/<id>.cube` by `npm run looks:build` (never hand-edit a
  `.cube`; `tests/unit/looks-cube.test.ts` fails while file and numbers disagree). One WebGL1 shader
  (`lib/looks/shader.ts`) applies halation (small lights only), the LUT, strength, grain and corner falloff; the frame previews
  and the final composite pass the same `grade` to `composeFrame`, so their colours cannot differ.
  Which frame gets which look is `config/looks/frame-looks.json`, never code; since 2026-11-26
  (a user decision: "색감은 모든 템플릿에서 아무것도 없는 걸 원칙으로 하고 유저가 직접 고를 수
  있게") every frame is `"none"` (`NO_LOOK`, 「원본」): no look unless the guest picks one, and a
  photo with no look keeps its frame's own `photoTone` (흑백 stays 흑백). The booth still loads
  every LUT, because the guest chooses from all of them. With looks off the booth fetches no LUT, creates no WebGL
  context and composes as before; that is what the Figma parity tests measure, so they load the
  booth with `?looks=0` (Figma has no look). What turns them on (`looksActive`): the address
  (`?looks=1` / `?looks=0`, which wins), else the build (`NEXT_PUBLIC_LOOKS=1`) or the staff switch
  「사진 색 보정」 (`settings.photoLooks`, audited through `ftl_settings_set_looks`, default **on**;
  migration `20261125090000` turns an existing database on only if staff never set it). The
  switch reaches a booth with its heartbeat and is taken up only on "화면을 눌러 시작"
  (`sessionLooks`): never under a guest. **The guest may change the look on the photo choice screen, and nowhere
  else** (a user decision, 2026-11-24, Figma 956:1589 / 956:1715): a row of 「원본」 and the eight
  looks (`LOOK_CHOICES`), four at a time with "다음" (`LOOKS_PER_PAGE`, `LookRow`; three pages),
  each on the guest's own first shot, opening on 「원본」, which stays the answer if the guest
  touches nothing. Picking a look reveals an optional 50%, 75% or 100% strength control on
  the same line. The chips show the full look. Picking a different look resets strength to 100%.
  `SET_LOOK` and `SET_LOOK_STRENGTH` in `lib/kiosk/machine.ts` only apply in phase `select`.
  Confirmation freezes both values for the QR photo and reset restores the original. The row is all or nothing: with looks off, a LUT missing or WebGL failed it
  is not shown. A frame whose photos are black and white or sepia (`photoTone` mono / sepia: 필름
  3컷, 35mm 필름's 흑백 and 세피아) offers no look at all (2026-11-27, a user decision: "애초부터
  흑백 컨셉 이런 템플릿은 필터 고르지 못하게"): `frameToneIsFixed` in `lib/looks/config.ts` hides
  the row, `SET_LOOK` refuses and `chosenLook` gives no look to the print. Its names are in `lib/kiosk/copy.ts` (`select.looks`, placeholders until the user
  gives wording). With looks on, the shots on the choice screen are shown in the
  session's look (`gradedShots`, the same grader as the print; `chosenLook`), or with no look in
  the frame's own tone (`frameToneGrader`, the same `applyTone` as the print), and the live camera
  picture of a black-and-white or sepia frame is shown that way with a CSS filter on the `<video>`
  only (`lookViewForFrame`, from the frame's `photoTone` when it has no look); a colour look never
  changes the camera view. Staff read the state on the
  booth in the help menu (`lib/looks/status.ts`). When WebGL fails the photo keeps the frame's own
  `photoTone` and the reason goes to the console (`[looks]`) and, as a code, to the server log
  with the heartbeat (`kiosk_looks_failed`): never silently, never a blocked guest. A failure is
  never permanent (2026-11-26): a failed render is tried once more on a fresh renderer (the old
  context is released), and `newSession()` on "화면을 눌러 시작" tries WebGL again for the next
  guest, so one lost context (iPad sleep, memory pressure) cannot hide the colour row all day.
  Every look keeps the bars in `tests/unit/looks-engine.test.ts` (skin hue within 6°, reds and
  greens never more vivid, white short of clipping, black 2–12 levels, and since 2026-11-28, a
  user request to finish the looks: **the light reaches the face first**, no skin tone, light or
  deep, comes out more than 3 levels darker than it went in; a look that wants a deep room or a
  hard black takes it from the tones under the skin and gives the skin its light back with
  `skinLight`; grain at most 0.024 and never coarser than 600 across) and stays plain to tell
  from the others (`tests/unit/looks-distinct.test.ts`: every pair at least 4.5 ΔE00 apart on the samples; `npm run
looks:measure`). `/looks` is the comparison
  sheet, a stand-alone bundle (`looks-sheet/`) so it opens on Safari 15; its samples are synthetic
  or drawn, never a guest's photo. No face detection, no retouching: a look is colour only.
- **The frame is chosen before shooting and fixed after it** (틀 선택 v2, 2026-11-22): the booth
  offers the cards of `OFFERED_CARDS` in `config/frames/v2.ts`: five since 2026-11-27 (user
  decisions: 레이스 1컷, 폴라로이드 3컷 and 성경 구절 4컷 taken down, `RETIRED_CARD_IDS`; then
  필름 3컷 and 필름 4컷 folded into the one card **필름**, first and preselected, whose only option
  is the colour 크림 · 빨강 · 흑백 · 세피아: 크림 and 빨강 are the 필름 4컷 strips (`film4-*`),
  흑백 and 세피아 the 필름 3컷 strips with the logo (`film3-*-logo`); the 필름 3컷 strips without
  the logo (`film3-*-plain`) are offered by nothing. Retired cards and frames stay in
  `FRAME_CARDS`/`V2_FRAMES` so stored photos keep hanging, but `getCard` never returns a retired
  card and the phone page refuses a new upload in a frame no offered card makes). The catalogue was the seven of Figma
  898:1677, then 필름 35mm 4컷, Figma 924:2026, added 2026-11-24, then 밈 4컷, added 2026-11-26: the
  five meme frames of Figma SS 02 "01 · 최종 후보", 14-C · 15 · 16 · 17 · 18-B; 18 "네온 스캔 HUD",
  the black one, is left out by a user decision; every card offered today has options; a card with options (colour, logo, meme) has an options screen,
  and an option may have two answers or more (필름 35mm: 컬러 / 흑백 / 세피아; 밈 4컷: five, three
  to a line; 필름: four on one line); the picker shows them three to a row in large print, and a tap on a card goes on with it (below); the guest
  then shoots four, each one a 5 s countdown → the flash (on every shot, no switch: 2026-11-28, a user decision) → a short rest (`KIOSK_CONFIG.restSeconds`, phase `rest`, 2026-11-27, a user decision; none after the last shot) → the next countdown, and chooses the photos
  (2026-11-27, a user decision, final: 4 shots × 5 s, no retake; `KIOSK_CONFIG.shotsPerSession`, six and five before;
  no frame holds more than four photos, so the choice is the order, not leaving one out).
  There is no "one more shot", no second frame choice and no second round after shooting
  (`lib/kiosk/machine.ts`): 「다시 찍기」 (2026-11-25) was removed with its button, dialog, action
  and allowance, and must not come back as a setting. No v2 frame, with any combination of its
  options, takes more photos than a session shoots (`tests/unit/frames-v2.test.ts`). Every option
  combination is its own frame id. 폴라로이드 1컷 has a 문구 option (2026-11-26, a user decision,
  Figma 877:1665 / options screen 1055:3631): ten captions, five since 2026-11-27 (a user decision:
  메리 크리스마스, with my people, peace!, 크리스마스 야호, us taken down, `POLAROID1_RETIRED_CAPTIONS`; their
  frames stay so stored photos keep hanging), seven since 2026-12-26 (D156, a user request:
  「Everyday is Christmas」 and 「It's not Christmas without...YOU」 with the logo's star in place of a
  smiley, Figma 1165:1917); only the first (`polaroid1`, the id photos
  were stored under) draws the per-session random handwriting. Every other caption is Figma's own,
  never a random font: outlined caption SVGs, and 「오늘 날짜」 in a fixed Caveat (`hand.font`,
  `{handDate}`, the server's day). The earlier 20 frames (`FRAMES`) stay only for photos already
  stored; neither the booth nor the phone page offers them (D113).
- **Frames are data** in `config/frames/`. Don't hard-code layout in the compositor. Every frame
  of `FRAMES` keeps the legible lockup rule in `tests/unit/frames.test.ts`; the v2 frames keep the
  Figma logo (two-line lockup at its Figma size, below every photo, ≥ 3:1 contrast; 필름 3컷 "로고
  빼기" has none, kept only for photos stored before 2026-11-27; the 밈 4컷 frames carry the logo their Figma frame draws,
  inside their art, `isMemeFrame`) in `tests/unit/frames-v2.test.ts`; art over the photos is a
  vector overlay exported from Figma (`*-overlay.svg`): Figma's export writes a shadow "spread"
  (`feMorphology`) that Figma itself does not draw on text, so take it out of text layers' filters; mirror frame changes in
  Figma (`design/README.md`). Photo tones (흑백/세피아, 폴라로이드 3컷's
  "플래시 느낌", 필름 35mm's "컬러") are pixel arithmetic in `lib/compositor/tone.ts`, never `ctx.filter` (Safari 15 has
  none); their curves were measured from Figma exports, so change one only with a new measurement. The handwriting font is drawn
  per session (`config/hand-fonts.ts`), never the previous session's; the polaroid date stamp is the
  server's day (`lib/kiosk/clock.ts`), never the tablet clock.
- **The brand is STUDIO SHALOM** (D73; lockup `STUDIO` / `SHALOM` / divider / `평화의 벽`, event
  "Christmas Village 2026", verse reference "Matthew 5:9" and approved English verse in the Shalom 2×2 frame). Colours are the tokens in
  `app/globals.css` (`backdrop`, `ink`, `button`, `button-text`/`paper`, `accent`, plus the staff
  status colours): no other brand colours, no gradients or glow, one filled button per view (the
  v2 options screen marks the chosen answer filled, as in Figma; it is a state, not a second action),
  `accent` as text only at ≥ 24 px, never `button-text` on `backdrop`. The on-screen lockup is real
  text (`components/brand.tsx`); frames use outlined SVG paths. The media wall keeps its night
  scene with its own `--wall-*` palette (`.wall-stage`). Internal identifiers keep the old name
  (`FTL_*`, `ftl_*`, IndexedDB `follow-the-lights`, wall browser profile folders, package name):
  renaming them breaks deployed hubs or loses queued uploads.
- **No secrets in the browser.** Never add `NEXT_PUBLIC_` to a secret. Kiosk auth is the
  HttpOnly cookie from `/kiosk/enroll`; the browser never talks to Supabase.
- **Private photos.** Bucket stays private; guests only ever see `/p/[token]`,
  `/p/[token]/image` and `/p/[token]/video`. Never return `objectPath`, `tokenHash` or signed
  storage URLs to clients.
- **The guest page saves the way each phone can** (2026-11-28, a user request: Galaxy guests got
  lost). `lib/guest/save-env.ts` reads the user agent on `/p/[token]` only (never on the booth):
  iPhone saves through the share sheet («이미지 저장»); Android never uses the share sheet to save
  (it has no gallery entry) and downloads straight away, then says where the file is; inside an
  app's own browser (KakaoTalk, NAVER, Instagram …) the page offers to reopen in the real browser.
  `e2e/guest-save.spec.ts`.
- **Raw tokens are never stored or logged.** Only `sha256(token)`. Unknown/expired/deleted all
  return the same 404.
- **No fake QR.** A QR is shown only after the server returned a real token.
- **A link is shown only to the session it was made for** (D135, 2026-12-05, after a venue
  report that a guest scanned the QR and saw another guest's photo; the cause was not reproduced,
  `docs/STATUS.md`). Every `DELIVERY_*` action carries its `sessionId` and the reducer drops one
  that is not the session on screen (`ownDelivery` in `lib/kiosk/machine.ts`): never leave that
  to a component or a ref. The print and the QR are kept with their session and read only
  through `imageOfSession` / `qrOfSession`; a QR is drawn only for a link that is that token's
  own address (`isDeliveryLink`). On the server one session id is one picture: a repeat with the
  same bytes gets a fresh link as before, a repeat with other bytes is refused (409,
  `SessionContentMismatchError`, `upload_session_mismatch` in the log) and the stored photo is
  left alone. The trace in the logs is the first 8 characters of the session id, the first 12 of
  the picture's SHA-256 and the photo id: never a token, a link or a picture. Keep
  `tests/unit/delivery-integrity.test.ts` and `e2e/delivery-integrity.spec.ts` green; the E2E
  reads the QR off the screen and compares the downloaded bytes with the print, and a status
  code must never stand in for that.
- **Each photo row carries the SHA-256 of its picture** (D137, 2026-12-05, a user decision;
  migration `20261205190000`, applied before the code that writes it): `contentSha256`
  (`contentHash` in `lib/storage/photo-service.ts`), taken from the very bytes that were stored,
  for booth and phone photos alike. A repeat upload is compared with it (no download); a row
  stored before it (null) is compared byte for byte as before. `PhotoService.read` hashes what
  storage gave back and does not serve a picture that is not the row's: the guest gets the
  ordinary 404 and the log says `guest_image_mismatch` with the photo id. Never serve on a
  mismatch, never backfill old rows by reading guests' pictures, and never send the hash to a
  guest, the wall or a provider: it stays on the server. The stored picture is written once and
  never rewritten; anything that would rewrite it must write the hash with it.
- **Schema changes are migrations** in `supabase/migrations/`, never console clicks.
- **/admin opens with the kiosk enrollment password** (D84, a user decision: never add a separate
  administrator password). `POST /api/admin/auth/password` → HttpOnly `ftl_admin`
  (`lib/staff-auth/shared.ts`): its own cookie and its own MAC key, bound to both
  `KIOSK_SESSION_SECRET` and `KIOSK_ENROLL_SECRET`, acting as the fixed `SHARED_OPERATOR` (never a
  staff row, never a real person's id). Refused when the password is shorter than 12 characters.
  Every password check goes through `checkAdminPassword` and `adminPasswordLimits`.
- **Personal staff login = a session + an active staff row** (the fallback, `/admin/login?staff=1`),
  checked server-side on every page
  (`requireStaff`) and API (`staffRoute`), through `authorizeStaffRequest` / `getStaffForPage`,
  which accept the shared session first.
  Cloud: Supabase Auth email OTP (a Supabase user alone is nothing; no signups). Hub
  (`FTL_ROLE=hub`): name + 6-digit PIN, scrypt-hashed in `StaffRepository.setPin`, never returned
  by `list()`/`get()`; first staff only via the console setup code (`lib/staff-auth/setup.ts`).
- **Kiosk and staff auth never substitute for each other**, even though the booth and /admin now
  share one password. Kiosk APIs read only the kiosk cookie; staff APIs read only a staff session
  (`ftl_admin`, Supabase cookies or `ftl_staff`). Each cookie's MAC key is derived with its own
  label. Enrolling never signs in; signing in never enrolls. Booth help mode (`/api/kiosk/help`, D59)
  checks a staff PIN but issues no session; every PIN check goes through `attemptStaffPin`.
- **Every state change is audited atomically**: moderation, deletion, token rotation, kiosk
  rename/revoke, enrollment codes, settings, staff changes go through ONE backend call (a SQL
  `ftl_*` function on Supabase). Never update those columns directly.
- **Moderation rules live in `lib/ops/moderation.ts`.** APPROVED requires wall consent; DELETED is
  terminal and removes the image. The AI's opinion is a separate record (`photo.ai`, D95), never a
  moderation state, and a queued photo that leaves PENDING is out of the AI's hands (`photos_guard`
  trigger / `aiAfterLeavingPending`). No face anything.
- **PAUSE SUBMISSIONS never blocks photography or QR delivery** — only new wall consent.
- **The wall page needs no enrollment; the feed decides what each viewer gets** (D86). A valid
  kiosk cookie is an enrolled venue display: it receives `wall_eligible_photos` ids, through
  `/api/wall/feed`, and it alone may report (`/api/wall/shown`, heartbeat). Anyone else is the
  public audience (`lib/wall/audience.ts`): only `wall_public_photos` ids (the wall rule AND
  `photos.wall_public`), newest first, and none while `settings.wallPublic` is off (the default).
  `wall_public` is set only by the consent transition, only with a YES given while the public-wall
  line was on screen and the switch was on; a NO clears it; nothing else may ever set it.
  PAUSE WALL and SHOW HOLDING SCREEN are applied on the server for both audiences, and so are the
  opening hours (`wallOpen` in `lib/wall/hours.ts`, D62): outside them the feed is `closed` and
  sends no ids. Never give the wall anon database access, tokens or storage URLs.
- **Wall themes are data** (D85): `config/wall-themes.ts` + a picture in `public/wall/themes/`
  (`scripts/wall-backgrounds.mjs`). Never branch on a theme id in `components/wall`. Every theme
  must pass `tests/unit/wall-themes.test.ts` (every frame format inside the picture, neighbours
  apart, wordmark never behind a photo). The active theme comes from the feed
  (`activeThemeId`, a function of the staff setting and the clock). Staff change it with one tap (2026-12-13, a user
  request: "배경 실시간으로 바로 선택"): a tap on a picture in 설정 or on 개요's 「미디어월 배경 바로
  바꾸기」 saves that background at once (`useApplyLook`, the same audited `wallLook`, rotation off)
  and every wall follows on its next poll without a reload; only the rotation has a save button. The old FOLLOW THE LIGHTS
  scene (`night-window`) was removed (D116): a stored id that no longer exists falls back to the
  default theme. A picture may have a moving part (D148, 2026-12-12, a user request: the
  sanctuary's waterfall flows): `theme.loop`, a short silent MP4 (then WebM) laid over the same
  still picture in its box, shown through an alpha mask that keeps what must not move (the cross)
  the still picture's; made only by `scripts/wall-loops.mjs` from a source checked by SHA-256
  (a video kept outside the repository, or, `kind: "ripple"`, the theme's own @2x picture whose
  pixels are only displaced, never invented: 노을 창가's sea, D149), recut with the picture. Never in low-spec mode or with reduced
  motion, never sound, and a loop that does not play leaves the still picture: the picture alone
  is always a complete wall. A theme may carry `variants`: the same
  picture cut for another screen shape (D91, the 2.4:1 board), derived with `recutTheme` from the
  theme's own numbers. Every variant passes the same theme tests.
- **The wall fits any screen by itself** (D110): `planWallFit` (`lib/wall/fit.ts`, pure) fits the
  photos and the wordmark, not the whole picture, choosing the cut and the run of slots per screen.
  The wordmark is the wall's own logo (D117: 평화의 벽 · THE WALL OF PEACEMAKERS, Figma SS 00,
  `public/wall/logo-stack.svg` basic form or `logo-line.svg` one-line form, `WALL_LOGO`; each
  picture picks one in `theme.wordmark.form`, so the logo changes with the background) at its own place in each picture
  (`theme.wordmark`, `plan.mark`, D116: under a star, painted on plaster, burned into a sill, a tag
  on a garland), moving with the picture, never with the screen, and clear of every photo and clip
  on every screen. Nothing hangs a clip over the line elsewhere: every theme uses tape (D115). A screen that
  enlarges the scene gets the theme's `background2x`; low-spec mode never does.
  Never stretch, never zoom past covering the screen, bands only where the photos need them (filled
  with the blurred picture, `.wall-ambient`). **A 2.4:1 board gets no band from any theme** (D134,
  2026-12-05, a user request: one continuous space on the church LED): the four 3:1 themes have a
  full-height board cut that keeps the cross and hangs four places (`BOARD_CUTS`; D146 below),
  the user's sanctuary photograph (폭포 창 예배당, D147, 16:9) a board cut of its own height from
  the same photograph with the cross in the middle (`PHOTO_BOARD_CUTS`),
  the four 32:9 themes a board look with the logo in the middle of what a board shows
  (`LED_LOOKS`; a user request the same day: the logo in the middle where it sits well, so it is
  there on seven boards (six, confirmed 2026-12-12 over D142's place above the photos), beside the
  star on 성탄의 별 and under the star on 베들레헴; on 눈 덮인 예배당's board the photos hang in the
  middle too and may cover the chapel, never the cross: `uncover` in `BOARD_CUTS`, D143, a user
  decision; between two
  plans of equal score the planner takes the one with the logo nearer the middle), and a plan that
  fills the screen with four photos or more beats one with more photos and bands
  (`WALL_FIT.fullBleedMinSlots`). **A window a little wider than the board is still edge to edge**
  (D146, 2026-12-12, after the venue LED showed bands: a browser that is not fullscreen is shorter
  than the board): on the board the cross column is kept from the top of the post to its foot
  (`crossSpan`, measured in each board picture), not the whole height, so sky above and floor below
  may leave the screen; from 2.4:1 to 2.8:1 every theme fills the screen with four photos or more
  (`tests/unit/wall-fit.test.ts` 「a window a little wider」). Never make a `crossSpan` shorter than
  the cross. **A window that would show a band at full photo size hangs the same places with
  smaller photos instead** (2026-12-13, a user request: "베들레헴 테마처럼 … 꽉 찰 수 있게"): only when
  no full-size plan covers the screen, down to `WALL_FIT.shrinkMin` (80 %), the least shrink that
  covers (`fullerPlan`, `shrinkPhotos`, `WallFitPlan.shrink`); the places, the line, the logo and
  the picture never move, and a screen that fills at full size keeps its full-size photos. A band
  that comes from the places or the cross (the picture is wider or taller than the window shows)
  stays a band when it is needed to retain at least four available places on a landscape screen
  (2026-12-20, a user request after seeing only two photos at the venue; `WALL_FIT.landscapeMinSlots`).
  Only non-landscape screens may choose fewer places for coverage. On landscape screens a fifth
  place with worse coverage must keep at least 85% of the four-place strip height; an explicit
  higher minimum still takes precedence (`WALL_FIT.landscapeExtraMinHeight`). `/wall?photos=N` can still
  request more places, up to what a cut has. A new theme, slot or logo place keeps
  `tests/unit/wall-fit.test.ts` 「the 2.4:1 LED board」 green; never drop a cross to get there. Any new wall look or slot change must keep
  `tests/unit/wall-fit.test.ts` green. The wall re-plans on resize/fullscreen without a reload.
  **Photos are larger while retaining at least four places on landscape screens** (2026-12-20,
  a user request): all nine themes have enlarged strips and wider frame limits, preserving
  proportions. The board cuts of 평화의 벽 and 눈 덮인 예배당 retain four places; pairs can still
  hang up to eight photos. The swing is limited to 5° in CSS and the fit envelope.
  An ordinary change is the user's original one (D152, 2026-12-25, a user decision: "원래 내가 구현했던
  효과로"): a 38 % fall, a 5° swing that dies away in 3.2 s, and a drop away. Never flatten it for photo
  size (`tests/unit/wall-change-motion.test.ts`); `READABILITY.swing` sizes a photo at rest. Phone cards
  can grow up to 18% within the slot. The drawn ropes in sunset and pastel are raised to leave
  room for their wordmarks. The board's painted ropes are unchanged. **The photos come first** (D154, 2026-12-25, a
  user decision: "배경 요소를 가리더라도 사진이 핵심"): a photo may cover any scenery (village,
  manger, sun, chapel); never shrink or move one for it. Only the cross, the logo and adjacent
  photos remain clear, as checked by
  `tests/unit/wall-themes.test.ts` and `tests/unit/wall-fit.test.ts`. Keep `pairGap` large enough
  to distinguish two strips and their combined width within `wideMax`.
- **전체화면 on the wall: one way in, only Escape out** (a user decision, 2026-11-25,
  `lib/wall/fullscreen.ts`, `components/wall/fullscreen-button.tsx`). A browser opened by hand gets
  the 「전체화면」 button (bottom right, says "끌 때는 Esc"), only while the window does not cover the
  screen and the pointer moved in the last few seconds; a double-click or F also go in. Nothing on
  the wall ever leaves fullscreen (no toggle): Escape, the browser's own, is the only way out. While
  the wall covers the screen (Fullscreen API, `--kiosk`, F11) nothing is drawn over it and the
  cursor is hidden. Keep `e2e/wall.spec.ts` 「전체화면」 green.
- **Inside another program the wall asks for nothing** (2026-11-28, a user request: Millumin 4,
  `docs/MILLUMIN.md`, `lib/wall/embed.ts`). `/wall?embed=1` is the wall in a show program's web
  view: no 「전체화면」 button, no fullscreen request from a key or a double-click (fullscreen is the
  host's), and a silent animation-frame clock is not a stall (`watchFrames` in `shouldReload`).
  Asked for in the address only: never guess it from the window or the user agent. `?check=1` is
  the staff check (`components/wall/wall-check.tsx`): sizes, counts and times over the wall, never
  a photo id, never on by itself. The wall reloads itself only after the server answered
  (`reloadPage`): never into a "cannot connect" page. It measures its size without waiting for an
  animation frame. `/kiosk/enroll?code=` only fills the box; a person still presses the button.
  `/wall?photos=N` (a user request the same day, at the venue: "배경이 많이 잘려 … 더 많은 사진")
  asks one screen for at least N photos at once: `minSlots` in `planWallFit` then keeps only the
  plans with that many, so more of the picture shows and each photo hangs smaller, with bands
  where they need the room. Never more than the picture has places for. Without it the fit hangs
  as many photos as it can on its own (D123, 2026-11-28, a user request: "가급적 많은 사진을
  한번에"), after reserving the landscape minimum: the most photos whose size stays at least
  `WALL_FIT.morePhotosMinScale` (70 %) of the best-scored plan's and whose picture still covers
  `morePhotosMinCoverage` (50 %, or what that plan covers) of the screen (`fitChoices`, `tests/unit/wall-fit.test.ts`).
  Whether any of this works in Millumin is a person's check on that Mac, never claimed from a
  Chromium run.
- **The wall's pace and order are staff settings** (D92, D125): `showSeconds` and `priority`
  (`lib/wall/priority.ts`: `todayRatio`, `minTodayCount`, `newPhotoShows`, `noRepeatWindow`,
  `halfLifeDays`) live inside the audited `wallLook`, reach the wall as the feed's `pace` and
  `priority`, and are changed with `{"wallPace"}` / `{"wallPriority"}` (each form keeps what it
  does not send). The priority only changes which eligible photo comes up next; it never removes
  one and can never keep a hidden or deleted photo up. A stored field that cannot be read falls
  back to the last good value, else the default, and /admin shows it (`priorityProblems`, never
  stored); never silently. D92's half-life in minutes is gone (D125).
- **「등장 효과」 only changes how a photo arrives** (D133, a user request, `lib/wall/entrance.ts`,
  `config/wall-entrance.ts`, `components/wall/entrance.tsx`): a photo's debut and a 「지금 띄우기」
  entrance, one photo alone, may arrive out of a light (실려 옴 `carry`, 막 열림 `wipe`, 네 컷 `cuts`;
  혜성 낙하 `comet` and 핵폭탄 `nuke`, a user request, are in no default matching and play only
  where staff choose them: they shake the stage and throw the hanging photos for a moment);
  걸림 `hang` is the ordinary entrance. Which template gets which is the staff setting `entrance`
  inside the audited `wallLook` (`{"wallEntrance"}`): one effect or several per template, and
  with several each arrival draws one (`pickEffect`, by the photo and, for a request, the time
  staff asked: never `Math.random` on the server, so every poll agrees about one arrival), and a show-now request may carry its own
  (`{"effect"}`, stored with the request, audited). Effects are data: never branch on a theme or
  frame id in the component; 네 컷 takes its bands from the frame's slots. The feed lists
  `effects` for show-now ∪ debut only, and the scheduler records it on the slot (`WallSlot.fx`).
  Transform and opacity only; the real photo is held back by CSS and takes over at a fixed
  time, so a failed script never leaves a photo invisible. None in low-spec mode, with reduced
  motion, for a pair or for a photo coming round again. An effect never decides eligibility.
  **Show-now on the public audience ends by time, not by acknowledgement**: the public feed
  lists a request for `WALL_CONFIG.showNowPublicWindowMs` after `askedAt`, only for photos that
  audience may see, and the wall shows each asking once; the public audience still sends
  nothing. A display's report marks a request fulfilled (`doneAt`, out of `showNowQueue`) and
  never takes it from the public wall (`recentShowNow`). A photo staff asked for arrives alone. Whether the effect runs smoothly on the church LED is a person's check there.
- **Old photos can be taken off the wall, and only taken off** (D132, a user request,
  `lib/wall/max-age.ts`): `maxAgeDays` inside the audited `wallLook` (0 = off, the default;
  `{"wallMaxAge": {"days"}}`). A photo taken more than that long ago (capture time, not approval)
  is left out of the feed for both audiences, before rotation and show-now, and its wall image is
  refused. It never changes a photo's state, consent, QR or retention, and nothing may use it to
  put a photo on the wall. `tests/unit/wall-max-age.test.ts`.
- **The phone page goes in the booth's order** (D103): frame first, then exactly as many photos
  as it holds in tap order, then the booth's yes/no wall question with equal weight. "No" sends
  nothing and both answers can save the framed picture on the phone. Never make the wall answer a
  condition for getting the picture, and never send it without "yes".
- **「내 사진으로 참여하기」 is behind a staff switch, off by default** (2026-11-27, a user decision):
  `settings.mobileUpload` (audited through `ftl_settings_set_mobile_upload`, migration
  `20261127120000`). Off: the cover shows no phone button (`onStartMobile` null) and
  `/api/mobile/sessions` refuses with 404 `mobile_upload_off` before minting anything. It reaches a
  booth with its heartbeat. The E2E run checks the fresh default is off, then turns it on
  (`e2e/global-setup.ts`); `e2e/mobile.spec.ts` checks the off state.
- **「배경 설정」 is behind a staff switch, off by default** (2026-12-07, a user decision):
  `settings.virtualBackdrop` (audited through `ftl_settings_set_virtual_backdrop`, migration
  `20261207120000`; /admin 긴급 제어 「배경 설정」). The booth may offer or run a background only
  when the session's value is `true` (`backdropAllowed`, `lib/kiosk/backdrop-gate.ts`, shown as
  `data-backdrop` on the booth root). The switch reaches a booth with its heartbeat and is taken up
  only on "화면을 눌러 시작" (`sessionBackdrop`): never under a guest. Any booth feature that offers a
  background reads that gate, never a flag of its own, and the booth never imports
  `lib/backdrop-lab`. The booth's feature (2026-12-07, a user request: "배경 선택 화면도 만들어줘";
  placement, pictures and model were the user's answers) is `lib/backdrop` + `useBackdrop`
  (`components/kiosk/backdrop.tsx`): with the gate off it loads nothing (no model, no picture).
  With it on, the photo choice screen offers 「배경 없음」 and the eight backdrops of
  `config/backdrops.json` (the user's First Collection, 15) in the same row as the looks (a tab each when both are on, `DecorRow`;
  no extra screen, no extra step, the dots do not change); `backdropId` + `SET_BACKDROP` in
  `lib/kiosk/machine.ts`, only in phase `select`, null for the next guest. The backdrops are the
  user's STUDIO SHALOM First Collection (`Backdrops_Collection_FINAL`, 1448 × 1086, 4:3), resized
  only by `npm run backdrops:build -- <unzipped package>`, which checks each original's SHA-256 in
  the config (originals stay outside the repository; never crop, recolour or hand-edit; the
  curtain version of 11 in `reference_only/` is never a backdrop). Design candidates: their release
  is staff turning the switch on. The person is found by MediaPipe Selfie Segmenter (landscape), self-hosted
  in `public/backdrops/model` (hash in `tests/unit/backdrops.test.ts`), on the booth's own
  non-SIMD 0.10.21 runtime, CPU, never a CDN. **Preview = result**: the backdrop is put into the
  shots themselves on the choice screen (`shownShots`), so the tiles, the colour chips, the skin
  retouch and the print all start from the same pictures, and each shot's mask is found once.
  The order is 촬영 → 배경 → 피부 보정 → 색감 → 틀; it is not a `photo-stages` stage. Confirm waits
  while a backdrop is being put in. All or nothing: a model or a picture that fails to load means
  no row for that guest (console `[backdrop]`), and the next guest's session tries again; every
  try is in the speed log (`backdrop_load`, `backdrop_fail_*`). MediaPipe tasks (this and skin
  retouch) are created one at a time (`lib/vision/one-at-a-time.ts`): their loader shares one
  page-wide global; a shot with no person keeps its own picture; an error while
  choosing goes back to 「배경 없음」, never a half-made photo. Edge without `ctx.filter`
  (`lib/backdrop/alpha.ts`); the model's soft edge is put onto the photo's own edge by a guided
  filter in the uncertain band only (`lib/backdrop/refine.ts`, 2026-12-07: a pixel the model is
  sure of never changes, so it cannot add or remove a person). The masks of the shots are found
  ahead on the choice screen (`prepare`, one shot per turn, `aheadDelayMs` after it opens; each
  in the speed log as `backdrop_mask`), every mask is kept, and only the last `keptPerPhoto`
  composites of a photo are kept (memory on a 2 GB tablet). Masks stay in the page: never sent,
  stored or logged. No face anything. The E2E run checks the fresh default is off
  (`e2e/global-setup.ts`); `e2e/backdrop.spec.ts` checks the off state and, with the fake
  webcam's person, the on state. **The phone page offers the same backdrops** (2026-12-07, a
  user request): the same switch, read once when `/m/[token]` is made (off: nothing of it
  loads), the same hook (`useBackdrop`), on the photo step under the placement windows (no step
  of its own); the backdrop goes into the guest's photos before the frame and its crop, so the
  placement windows, the picture saved and the picture sent are the same. Upright and square
  photos go to the square Selfie model (`squareModelPath`, loaded only when one comes; the
  booth's 4:3 shots keep the landscape one). `e2e/mobile-backdrop.spec.ts`.
- **Phone uploads (D66) are ordinary photos** whose `frame_id` starts with `phone-`
  (`config/mobile.ts`): `phone-<booth frame id>` when the guest put photos in one of the booth's
  v2 frames on the phone (D93, D113: the booth's offered cards and options, `MOBILE_FRAMES` = `OFFERED_V2_FRAMES`; composed there with `composeFrame`, shape checked on the server, hung on
  the wall like that frame; each photo sits in its slot where the guest dragged it,
  `ComposeImage.focus` = CSS `object-position`, starting a third from the top,
  `MOBILE_UPLOAD_CONFIG.defaultFocus`; booth shots carry no focus and stay centred), `phone-photo` for a plain photo from a page older than D93. Test a phone
  photo with `isMobilePhoto`, never by comparing to one id. One picture per booth QR (the signed `lib/mobile/token.ts` session id is the photo's unique
  `session_id`), re-encoded on the server (`lib/mobile/image.ts`: no EXIF/GPS), entering review
  as PENDING only through `PhotoService.putMobile` with explicit consent. No guest link, no QR
  reissue. Never add a path that makes one APPROVED or wall-visible outside `lib/ops/moderation.ts`.
- **Session video is best-effort and silent** (D72, D130): never request or record audio. It is
  the whole shooting, first countdown to last capture, in one file (paused only while the camera
  is taken again), drawn like the photos: `FramedVideo` (`lib/kiosk/video-canvas.ts`) draws the
  preview's `<video>` cut to the shot's 4:3 and then the slot's shape (`previewAspect`), mirrored
  with `KIOSK_CONFIG.mirror`, and the recorder records that canvas; never change the photo, its
  crop or the composite for it. Size, fps and bitrate are the render budget's (the iPad mini 4
  records too, smaller); at `videoMaxSeconds` or near `videoMaxBytes` the file is closed and kept.
  `?video=0` turns it off on one booth. Recording (`lib/kiosk/recorder.ts`), its upload (`/api/photos/video`, not queued offline) and its cloud
  copy must never delay, block or fail photography, the photo upload, wall consent or the QR. MP4
  or WebM only, magic bytes checked, at most `KIOSK_CONFIG.videoMaxBytes` on the kiosk and on every
  route (413). Its object path is derived from the photo's (`videoPath`), so whatever removes a
  photo's image removes its video. No "video ready" UI unless the server has one. Phone uploads
  never have a video; the wall never receives a video, a video URL or a flag about one.
- **The cloud is only a QR copy** (D40, D43, D57) **plus a transient phone-upload inbox** (D66): the
  hub takes each phone photo (`HubInbox`) and the cloud deletes it on `ack`. A hub with `CLOUD_BASE_URL` shows the cloud's
  guest link and never stores it; consent, moderation and exposures never go to the cloud. All
  cloud calls go through `CloudSync` (one call per photo at a time: a second upload would reissue
  the token and kill a scanned QR). The session video follows the photo copy with `putVideo`, which
  never issues a token (D72). A hub delete must reach the cloud (`markDeleted`). The cloud's
  `/api/hub/*` only touches copies with `kioskId` null; a copy deleted there is final (410).
- **The dedicated wall address is a hostname, not a second app** (D68): `WALL_HOSTS` +
  `lib/wall/host.ts` in `next.config.ts`. No second database, no wall-only backend.
- **There is one booth screen** (D89 removed easy mode, D67). No second "easy" or "large" variant:
  a new per-guest option is a view in `lib/kiosk/machine.ts`, never a copy of the shooting,
  selection, consent or upload rules.
- **Choosing the frame starts shooting** (D122, 2026-11-28, a user request: "템플릿을 고르면 바로
  촬영들어갈 수 있게. 포즈 추천 기능 삭제, 플래시는 필수"): there is no screen waiting for a start
  button. `CAMERA_READY` goes straight to the first countdown (phase `ready` and `BEGIN_SHOOTING`
  are gone); the screen flash lights every shot (no switch); the pose guide (D71) is removed with
  `config/poses.ts`: do not bring back a pose choice or a flash switch. The session-video line
  (D72) is shown over the picture during the first countdown (`.shoot-video-note`). A camera
  taken again while counting down or resting (`CAMERA_RESTART`, page shown again, staff device
  change) keeps the shots and counts that shot again. Every shot counts `KIOSK_CONFIG.countdownSeconds` (5 s, a user decision 2026-11-26), and the booth rests `KIOSK_CONFIG.restSeconds` between two shots (phase `rest`, `REST_DONE`).
  `NEXT_PUBLIC_KIOSK_COUNTDOWN_SECONDS` and `NEXT_PUBLIC_KIOSK_REST_SECONDS` are for the E2E build only.
- **The booth language is a view too** (D78, D89): `lang` in `lib/kiosk/machine.ts` (Korean,
  English or Simplified Chinese; every guest starts in Korean). Every guest string lives in
  `lib/kiosk/copy.ts` in all three languages; never hard-code booth copy in a component. A frame
  carries `label`, `labelEn` and `labelZh`; read them with `localizedLabel`. Chinese needs
  `:lang(zh-Hans)` (own font, no `word-break: keep-all`): keep `<html lang>` on `HTML_LANG`. Korean copy is the user's wording (D76). "이전" exists only
  where `canGoBack` allows it, a step that loses nothing: frame pick → cover, options → pick,
  the camera starting before the first shot → options, phone QR → cover; never during shooting or after it
  (2026-11-27: the photo choice is the first screen after the shots and has no way back). It sits in the
  footer beside "처음으로" (a user decision, 2026-11-25; Figma `Kiosk/Footer` Type=HomeBack),
  never in the header.
- **The booth is a ring-bound memory journal** (D104): the `LetterSheet` export and
  `data-testid="letter-sheet"` remain for compatibility, but the kiosk UI shows a leather-look
  journal cover, binder rings, numbered chapter tabs and a QR bookmark. See the
  `journal-*` selectors at the end of `app/globals.css` and `JournalBookmark` in
  `components/kiosk/ui.tsx`. The old wax-seal asset is **not shown on kiosk screens**; it is
  preserved only for frame artwork that explicitly uses it. The paper still uses the faded tone,
  grain and ruled lines of D81. `Tape`, `PhotoCorners` and binder parts are inert decorations
  (`aria-hidden`, no pointer events, no extra scrolling). The frame-picker, QR generation,
  guest copy, consent and camera state machine do not change. Respect
  `prefers-reduced-motion`; iPad mini 4 / Safari 15 disables journal entrance animations.
- **The booth has one layout system** (D88): `main.kiosk-root` is the viewport and a size
  container, `.kiosk-scroll` is the only scroll area, and every size comes from the tokens in
  `app/globals.css` (`--bw`/`--bh`, `--gap-*`, `--fs-*`, `--btn-*`, `--ctl-*`). Never size a booth
  element from raw `vh`/`vw` or a fixed pixel height, never add a device-name or user-agent
  branch, never a second scroll area inside a screen. Compositions switch by shape (wide / tall /
  short). Where container queries are missing (Safari 15, the iPad mini 4) the two stages
  (`.shoot-stage`, `.fit-stage`) are measured by `Stage` (`components/kiosk/stage-size.tsx`) and
  the fallback CSS sizes from `--stage-w` / `--stage-h`, never from a viewport guess alone. A phone has two
  blocks of its own at the end of `app/kiosk-figma.css` (D156: at most 480 px wide upright, at most
  440 px tall on its side): no binder rings, no fullscreen button, every screen without scrolling. On a
  wide screen (5:4 and up) the options screen puts the picture beside its answers, and the binder is
  moved up so that no ring lies under 「처음으로」 (D157). `/booth` has no fullscreen switch at any size
  (`KioskChrome.fullscreen`); `/kiosk` keeps it. The cover's caption is the last line of its column,
  never fixed to the foot of the page. Any
  booth change must keep `e2e/tablet-matrix.spec.ts` and 「phone layout」 in
  `e2e/local-booth.spec.ts` green.
- **The progress dots count the steps this session really has** (a user decision, 2026-11-24):
  five with the wall question, four when it is skipped (PAUSE SUBMISSIONS): 틀 → 촬영 → 사진
  고르기 → 동의 → QR (six and five until 2026-11-27, when the review screen went; Figma's
  picker and options screens were changed to five dots with it, a user decision). Until the photos are
  chosen that is the staff switch as the booth last heard it; from then on it is the fact
  (`consentAsked` in `lib/kiosk/machine.ts`, read with `sessionAsksConsent`), so the dots never
  change under a guest who is already past that step.
- **The booth opens on "화면을 눌러 시작"** (D80): phase `attract` in `lib/kiosk/machine.ts` is the
  initial state and where every reset lands; `OPEN` (a session id with it) leaves it for the
  frame picker, `START_MOBILE` for the phone QR.
- **Fewer touches, the same rules** (2026-11-27, a user request; about 13 touches → 6, then 5 on
  2026-11-28 when the start button went, D122; every card offered today has options: start ·
  frame · options · finish · wall answer;
  `tests/unit/kiosk-machine.test.ts` and `e2e/kiosk-touches.spec.ts` count them). One touch on
  the cover starts a session at the picker: there is no welcome screen, and the language, the
  sound switch and "내 사진으로 참여하기" are small controls on the cover (`.attract-options`; a
  user decision: there, not on the picker, so the picker stays as Figma draws it). A language
  left on the cover goes back to Korean after the idle time. A tap on a card chooses it and goes
  on (`PICK_CARD`); the bottom bar's button, which Figma draws, goes on with the card that is
  marked. Because that tap is immediate, the picker ignores a second finger for longer than any
  other screen (`PICK_TAP_GUARD_MS`): a double tap on the cover must never pick a frame. There is
  no review screen: after the last shot the guest is on the photo choice with the first photos
  already chosen (as many as the frame takes, in shooting order) and one press finishes; a tap
  takes a photo out, another puts one in, and in a frame of one photo a tap on another photo
  swaps it in. The QR screen's button is "다음 분 차례예요" (the user's words) and goes straight to
  the cover; untouched, the screen still resets by itself. None of this touches the wall
  question (two answers of equal weight, "아니요" never costs the photo), the upload (it starts
  when the photos are chosen and runs while the guest answers) or the QR (only with a real
  token). Do not add a step back, and do not make a second, shorter "easy" flow beside this one.
- **Studio props are optional pictures with a CSS stand-in** (D101): `config/studio.ts` lists
  `public/studio/` (desk, shutter knob, kraft envelope, stamp ring). A component uses a picture only
  once it has loaded (`useAssetReady`) and otherwise keeps its drawn look (`data-art="drawn"`); a
  missing file must never break a layout or a touch target. The shutter stays the screen's one
  `.booth-btn-primary`. The v2 frame picker is the Figma card grid (`.pick-card`, 1085:1953 since 2026-11-27; 1082:1896, 1069:2245 and 898:1677 before), not
  postcards on the desk; nothing on the picker or the options screen sits on the binder rings
  (`--ring-safe` in `app/kiosk-figma.css`).
- **One light, top left (135°)** (D101): every cast shadow falls to +x +y: the `--shadow-*`,
  `--drop-*` tokens in `app/globals.css`, `LIGHT` in `lib/studio/ticket.ts`, `WALL_LIGHT` in
  `lib/wall/themes.ts` (= `--wall-photo-drop`). `tests/unit/studio.test.ts` reads the stylesheet
  and fails on any shadow that falls another way.
- **Booth sound is synthesised and optional** (D101): `lib/kiosk/sound.ts` (Web Audio, no files),
  unlocked by the first touch, muted per device (`ftl.boothMuted`; the cover and staff help).
  Nothing waits for a sound; it never touches the microphone (D72).
- **"오늘 N번째 기록" is a count, nothing more** (D101): `PhotoService.dayOrdinal` counts the photo
  rows of that photo's Asia/Seoul day up to it (`countCreatedBetween`, head-only on Supabase). The
  upload answers carry it as `dayOrdinal`; anywhere it is missing the ticket says "오늘의 기록".
  The PNG ticket is drawn on the guest's phone (`lib/studio/ticket.ts`) and sent nowhere.
- **Figma is the answer for the v2 frames and their four screens, and the match is measured**
  (「Figma 일치」, 2026-11-23, `docs/FIGMA_PARITY.md`): `e2e/figma-parity.spec.ts` (20 outputs: share of
  pixels with ΔE00 > 5 at most 1 %, photos within 1 px) and `e2e/figma-parity-screens.spec.ts`
  (768 × 1024: elements within 2 px, same type sizes, at most 2 %) compare the booth with Figma
  exports in `tests/fixtures/figma-parity/`. A change to a v2 frame, its art, a tone, or the picker
  and options screens keeps both green in Chromium and WebKit; never loosen a limit or widen a mask
  to pass. The picker's reference is Figma 1085:1953 (「2-A 틀 고르기 · 5개 · 큰 글씨」, 2026-11-27, a
  user request: older guests must be able to read it): a 36 px title with a 24 px line under it
  saying what to do (「마음에 드는 틀을 한 번 누르세요」), five cards of 200 × 334 three to a row, the
  second row centred, the picture and a name of 25 px on one line and nothing else (the small hints
  under the names were removed the same day, a user decision: do not bring them back), a plain
  edge round every card and the marked one in ink; only the card previews are masked. The 필름
  options screen is Figma 1086:2006 (the 필름 4컷 screen with four colour answers of 131 on the row). The shared header and "처음으로" are at the Figma sizes (75 tall, 26 px; wordmark 30 px;
  16 px dots) on every booth screen. The width of a space differs between browsers with the same
  font: `lib/kiosk/space.ts` measures it and `--space-fix` corrects it; never hard-code a
  `word-spacing` for one engine.
- **Skin retouch is off by default, on the device, and the person in the print is the person
  who stood in the booth** (「피부 보정」, 2026-11-24, `docs/research/skin-retouch-audit.md`; the
  measure is the user's, 2026-11-28: "본인 그대로의 고유의 매력을 살리고 과도한 보정은 지양", after
  the portrait studio 시현하다; "과하게 하면 절대 안돼 … 과한 포토샵 느낌은 지양"). It is one photo stage,
  `runPhotoStages` in `lib/kiosk/photo-stages.ts`, called once right before `composeFrame`:
  촬영 완료 → [피부 보정] → [색감] → 틀 합성. The colour look is not a photo stage: it is
  `composeFrame`'s `grade` (lib/looks, above), applied to each photo as it is drawn, so it always
  comes after the retouch. A new stage is an implementation for an id of `photo-stages.ts`, never
  a second call site. The booth's setting comes
  from the server (`SKIN_RETOUCH`, or `?retouch=` on the booth URL): `off` loads nothing at all
  and asks the guest nothing. With it on, the guest answers 끄기 / 자연스럽게 / 뽀샤시 on the
  photo-selection screen (Figma `962:1639`, `design/README.md` 「피부 보정」): a view in
  `lib/kiosk/machine.ts` (`retouch`, `SET_RETOUCH`) that starts at the booth's setting, is final
  once the photos are chosen and never carries over to the next guest. No new step: the
  progress dots do not change. The chosen answer is filled like the frame options' (a state, not
  a second action). If the model has not loaded, the choice is not offered. Every
  number is in `config/retouch.ts`; nothing in `lib/retouch` carries a tuning value. A level does
  three things, and each has its own tests in `tests/unit/retouch-pipeline.test.ts`:
  **(1) the skin work**: blemishes, skin trouble and uneven tone go; moles, freckles, lines and
  the skin's own grain stay. Uneven tone is the middle detail bands, reduced and never erased;
  strong detail is kept (`keepAbove`). 트러블 (`trouble`, 2026-11-28) is a small spot redder than
  the mean of the skin around it (`skinAverage`: skin only, so hair, brows and lips do not enter
  it) with about the skin's own red (`trouble.redGate`): it is replaced by that mean. Never widen
  it to what has lost its red too: that is a mole, a crease or a rim, and without that gate
  it half filled an old man's frown line. Never smooth the finest band at 자연스럽게
  (`fine: 0`), never whiten: the only brightening is 뽀샤시's `lift` (a gain with a highlight
  roll-off) and the contour's highlight. Never judge skin by a fixed colour range: the colour
  model is each face's own (`lib/retouch/skin.ts`).
  **(2) the contour light** (윤곽 조명): a shade along the cheek and jaw edges and the temples
  (`contourShade`) and a highlight on the forehead, nose bridge, cheekbone tops and chin
  (`contourLight`), as gains on the skin's own smoothed colour, from a map drawn on the face's
  own points (`contourFields`, mask channels B and A). The highlight is never more than its
  shade (`contourLight` ≤ `contourShade`, and under the mask the light never sums to more than
  the shade), so no face is brighter on balance for it, and skin that is already lit gets no
  more light (`contour.lightRollOff`, on the brightest channel).
  **(3) the outline** (윤곽 다듬기, 2026-11-28, a user decision that lifted "never reshape a face":
  "얼굴 갸름하게, 크기 조정 이런 부분도 규칙을 풀어서 추가해줘 … 너무 과하면 안돼"): the cheek and jaw
  line is drawn in by a small share of the face's own width, sideways (`slim`) and toward the
  middle of the face (`size`), through a field of where each pixel is read from (`warpField`,
  bicubic in both engines). What keeps it the same person, and must stay true: **only a band
  along the outline moves**, so eyes, brows, nose, lips and the middle of the face keep every
  pixel (never add eye enlarging, a nose or lip change, or any move of a feature); **every face
  gets the same share**, so nothing is pulled toward an ideal shape (never fit a target face,
  never slim one face more because it is wider); the forehead and hairline do not move; and the
  shares are capped by `WARP_LIMITS` (2.5 % and 1.5 % of the face width), which a level or the
  lab's slider cannot pass. `tests/unit/retouch-config.test.ts` 「과하지 않게」 holds the ceilings
  of all three; raising one is the user's decision, not a tuning step.
  The live preview is never retouched. Face points, masks and regions stay in the page: never
  send, store or log them (failures reach the server as a code and a count through the
  heartbeat). A photo that fails or runs over its time goes on unretouched, whole, and says so on
  the console and in the server log; never leave a photo half retouched and never let the feature
  hold up the print, the upload, the wall question or the QR. The face model is MediaPipe
  **0.10.21** with its non-SIMD build, served from `public/retouch` (never a CDN): Safari 15 has
  no WebAssembly SIMD and 1.2.2+ ship a SIMD-only binary, so do not raise the version without
  reading the audit (`tests/unit/retouch-assets.test.ts` holds the files). The filter has two
  engines doing the same 8-bit arithmetic, WebGL 1 (`gl.ts`, RGBA8 only, no extensions) and typed
  arrays (`cpu.ts`); a change to one is a change to both (`e2e/retouch.spec.ts` compares them).
  `/retouch-lab` (standalone, Safari 15) is the acceptance tool; iPad mini 4 timings are a
  person's measurement, never a desktop number.
- **The speed log is codes and numbers, nothing else** (「속도 기록」, 2026-11-27, a user request:
  measure the iPad mini 4 before changing anything for it). `lib/kiosk/perf.ts` times the booth's
  own steps (each screen from tap to paint, thumbnails, camera, one shot, colour row, final
  composite, upload, QR) with the codes of `PERF_CODES`; staff read the table on the tablet (help
  menu on a hub, `?perf=1` on the first screen elsewhere) and the heartbeat sends the samples since
  the last beat, which the server logs as `kiosk_perf` (`cleanPerfReport`: known codes, whole
  milliseconds; anything else is dropped; logged, never stored). Never put a photo, a face, a
  token, a session id or free text in it, and never let a measurement delay a guest. A number
  measured on a desktop (even with the CPU slowed) is never written down as an iPad number.
- **The iPad mini 4 budget draws less, and only that budget** (속도, 2026-11-27, a user request).
  `LEGACY_IOS15_RENDER_BUDGET` (`lib/kiosk/legacy-ios.ts`) is the one place that says what the
  slow tablet skips; never a new device or user-agent branch. On it: the frame picker shows the
  ready-made pictures of `public/kiosk-thumbs` (`npm run thumbs:build` saves the booth's own
  previews; never hand-make one; `tests/unit/pick-thumbs.test.ts` fails while a frame, its art or a
  sample differs from what they were built from) and composes nothing for the picker; a frame's
  art and fonts are loaded when that frame is chosen (`FrameKit`, `lib/kiosk/frame-kit.ts`), and
  asked for once more before the final picture, so a file lost to a network moment gets a second
  try (a print that still lacks art says so: `[frame-kit]` on the console, `data-art="partial"`);
  graded copies are smaller and drawn on the tap, not ahead; the page pictures are JPEG, the paper
  grain is a ready tile and `filter: drop-shadow()` is off (`npm run kiosk:lite`,
  `app/kiosk-figma.css`). If a ready-made picture does not load, that booth draws its cards itself
  and loads everything, as every other booth does. The saved photo is the same compositor with
  the same data on every budget. Since D153 (2026-12-25, a user request for better picture
  quality) the 600-wide frames are saved at 2× there too (`outputMinWidth`, `savedScales`), with the
  old 1× print as the fallback when the tablet cannot make it and `?hq=0` to go back on one booth;
  the frame art stays 1×. On every booth the colour row draws the page on show (four
  chips) with the screen and the other pages in the background or on the turn (`showLookPage`);
  it is still all or nothing. Whether any of this is faster on the real tablet is a number read
  from that tablet's speed log, never claimed from a desktop run.
- **The camera engine is off by default, on the device, and may fail without the booth failing**
  (「카메라 자동 보정」, D120, 2026-11-27, `docs/CAMERA_ENGINE.md`). It turns back the tablet's own
  tilt: roll (Smart Level) and, partly, pitch (Smart Perspective), read from the motion sensors.
  It is one optional argument of the one capture function: `grabFrame`'s `correct`
  (`lib/camera/capture.ts`); without it, or when it returns null or throws, the frame is taken by
  the code that was there before. Never a second capture path, never a `CameraProvider` of its
  own, never applied twice, never to a phone upload, to the paired iPhone (`camera-remote`), to
  frame art, logos or text. Staff setting `settings.cameraEngine` (`lib/camera-engine/settings.ts`,
  mode `off` | `auto` | `manual`, default **off** until a person has worked through the device
  checklist; audited through `ftl_settings_set_camera_engine`), or `?engine=` / `?tilt=` on one
  tablet's address. The setting reaches a booth with its heartbeat and is taken up only on
  "화면을 눌러 시작"; the tilt is fixed from a guest's first countdown to the end of the session
  (`lock`, a camera that drops out and comes back included), so the five photos never get two
  corrections. With it off the booth
  listens to no sensor, asks no permission and makes no WebGL context. The sensor question
  (iOS) is put once per page load, from inside the first touch, never per session. Every number
  is in `config/camera-engine.ts`. One transformation, one resampling: roll, pitch, enlargement
  and crop are a single homography `K_target · R · K_source⁻¹` (`plan.ts`), roll undone before
  pitch, the middle of the picture kept where it was. Work on the "up" vector, never on angles
  (`orientation.ts`): gamma is not a roll, and iOS reports gravity with the other sign.
  **People come before geometry**: Portrait Guard holds the local stretch (the ratio of the
  Jacobian's singular values) to `guard.portraitAnisotropy` in the middle and
  `guard.frameAnisotropy` anywhere, and the pitch correction saturates; never raise those to
  "fix" a picture, never add face detection, a mesh warp or anything that reshapes a person.
  No empty corner ever (`tests/unit/camera-engine-plan.test.ts` walks the angle matrix); the
  enlargement stops at `crop.hardZoom` and the correction is reduced instead. No camera
  intrinsics are known: the field of view is a profile marked `assumed` (it gets a smaller
  share) or a number staff measured; never write an unmeasured value as `measured`. WebGL 1
  only (`warp-gl.ts`, no extensions); a 2D canvas draws roll only and never a faked perspective;
  the camera frame goes to the GPU through a 2D canvas, not as a `<video>` texture. The preview
  is the same homography as a CSS `matrix3d` on the `<video>` (`preview.ts`): no per-frame
  script, and never a `perspective()`/`rotateX()` approximation. The session video (D72) is the
  raw stream and is not corrected. Sensor readings stay in the page; the heartbeat carries codes
  and rounded angles (`status.ts`, parsed strictly), and every angle shown to staff is labelled
  an estimate from the sensors, never a measurement of the photo. `/camera-lab` (standalone,
  Safari 15, `CAMERA_LAB=1`) is the acceptance tool; iPad mini 4 behaviour and timings are a
  person's measurement, never a desktop number.
- **The O of SHALOM holds the star** (D77) on screen (`components/brand.tsx`) and in every frame
  lockup SVG (`id="o-star"`, checked in `tests/unit/frames.test.ts`).
- **Review alerts go to Telegram from the server** (D127, 2026-11-29, a user request, `lib/notify`):
  `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (server-only; never in code, logs, tests or PRs; a
  wrong value turns alerts off with a `telegramProblem` on /admin, never a `ConfigError`). A photo
  waiting for a person (PENDING, consent, not QUEUED) is sent at once (the AI's `onHandedToPerson`,
  or `requestAiReview` when no AI will look) and again every `settings.reviewAlertMinutes`
  (audited through `ftl_settings_set_review_alert_minutes`, migration `20261129091000`) while
  nobody handles it (`sweepReviewAlertsSoon` on heartbeats, wall polls, the overview and the AI
  cron; at most `NOTIFY_CONFIG.maxReminders`). The staff preview JPEG goes to Telegram with the
  time, the AI's codes in Korean and links to `/admin/review/<id>` (login required, `safeNextPath`
  brings the person back; opening it changes nothing). `ReviewAlertRepository.claim` gives one
  sender per photo; failures are codes (`http_401`, `timeout`, …), stored and shown on /admin,
  never Telegram's text and never silent. Sending can never change a photo. Route names keep
  clear of "ai" and "review" (`/api/admin/telegram/test`).
- **Remote Camera is a camera provider, not a second booth** (D100, `docs/REMOTE_CAMERA.md`).
  `RemoteCamera` is one more `CameraProvider`, chosen only by `?camera=remote` or
  `NEXT_PUBLIC_CAMERA_MODE=remote`; the state machine, countdown, compositing, consent and
  upload code are shared and must not fork. The phone (`/camera/remote`) takes the photo from its own
  full-resolution feed on request and sends it over the WebRTC data channel; **a failed, late or
  damaged capture is an error and a previous frame is never reused** (unique request id, one shot
  per id, length + CRC check, bounded resends). Never send a guest photo, video or id through the
  signaling routes or log them: the server only carries short-lived offers/answers and numbers
  (`CameraReport`). Pairing is a single-use 10-minute code for one kiosk, stored as a hash, exchanged
  for the `ftl_camera` cookie (own MAC key; revocation checked on every call); staff use the existing
  login (never a new password), and a booth or a phone can never issue a staff command. The camera
  page needs https and no microphone (`audio:false`). `REMOTE_CAMERA_DISABLED=1` turns every route
  into a 404. Route names must not contain "ai" or "review" (`tests/unit/ai-api.test.ts` guards that:
  hence `/link`, not `/pair`).
- **Wall rotation is decided on the hub** by the pure `rotationOrder` (`lib/wall/rotation.ts`,
  show-now, debuts, then the staff priority of `lib/wall/priority.ts`); the wall only picks the
  first usable id. Where the server keeps no exposure log (the cloud, `ordering: "newest"`) the
  wall runs the same picker itself from its own memory (`stepSchedule`); the cloud feed sends
  today's photos and a day-stable weighted sample of earlier ones (`cloudFeedPhotos`). A photo just approved and never shown is a debut (D121,
  2026-11-28, a user request: the guest sees it go up at once): taken within
  `WALL_CONFIG.debutWindowMs`, after show-now in the order, listed in the feed's `debut`, and the
  wall makes room for it (`debutYieldAfterMs`, never pushing out show-now or another debut). An
  enrolled display asks every `WALL_CONFIG.pollMs` (2 s since D123), the public audience every
  `publicPollMs` (2 s since D131, 2026-12-03: the venue LED runs as the public audience). A
  debut is only a photo that became eligible while that wall page was open (D131): what its first
  live feed held is not, so a reload cannot fill the wall with protected debuts. Tall strips (the 1:3 frames, `isStripShape`) may hang two to a slot (D124,
  2026-11-28, a user request: "세로로 길쭉한 템플릿은 맥시멈 8개까지"): the scheduler's `partner`, a
  pair that enters, swings and leaves as one about the slot's clip, drawn by `stripPairBoxes`
  inside what any single photo of that slot may cover (`slotEnvelope`, so every theme and fit
  rule holds). A pair is taken only while the wall stays within `WALL_CONFIG.maxPhotos` (8) with
  every other empty slot still getting a photo, and only in a
  place where each strip keeps 82 % of a lone strip's height (`pairPlaces`, D154, a user request); when no rested strip is free, the partner may be
  one resting at least `WALL_CONFIG.partnerRestMs` (D126), never the photo that leads the place; a
  hidden photo leaves at once and its partner stays. Never in low-spec mode (`tests/unit/wall-pairs.test.ts`). **With few photos the wall is
  composed from its middle and is never emptied for nobody** (D136, 2026-12-05, a user request:
  not clustered at the left, not always left first, stable): the next photo takes the empty
  place that keeps the wall balanced about the middle of its run of places (`balancedPlace`, a
  function of what hangs now: no photo ever moves to even the wall out); a strip doubles up only
  when the photos waiting are enough for every other empty place; and a photo whose turn is over
  leaves only when another is waiting for its place (`takeTurns`: the one up longest first; so
  `showSeconds` is the least a turn lasts; a hanging photo staff ask for with 「지금 띄우기」 still
  leaves when its turn is over and comes back as asked). With
  plenty of photos every turn ends on time exactly as before. Never bring back "first empty
  place from the left", and never take a photo down to leave its place empty. Changing rotation means keeping F1–F6
  (`docs/ARCHITECTURE.md` 1.7) green in `tests/unit/rotation.test.ts`.

- **문의 채팅 never says what the FAQ does not, and never acts on a photo** (D128, 2026-11-29, a
  user request with "사실을 지어내지 말 것" over all of it; `docs/HELP_CHAT.md`, `lib/inquiry`).
  The first screen `/help` is two ways in and nothing else (D129, a user decision, 2026-11-29):
  「자주 묻는 질문」 → `/help/faq`, where a button shows its stored answer on the page, with no
  request and no model, and 「문의하기」 → `/help/chat`, the chatbot. **The chatbot goes first and
  a person comes only when that did not solve it**: 「상담사 연결」 is not on the first screen or
  the FAQ screen; it is offered under the conversation once a question has been answered
  (`thread.canCallStaff`), and the server refuses a staff call with no conversation
  (`ask_first`). Do not put it back on every screen, and do not add a way to call staff before a
  question. The FAQ is data (seeded once from `config/inquiry-faq.ts`, then `/admin` → FAQ); an
  answer nobody can source from the code or the organiser is left EMPTY and the page says to ask
  in 문의하기: never write one from memory. A fact that changes after a database was seeded goes
  in the seed AND a data migration over unedited rows (`updated_by = 'seed'`), held together by
  `tests/unit/inquiry-faq-facts.test.ts` (2026-11-29: no cost, the booth is on B1 of 제주성안교회
  beside the dining hall, 「내 사진으로 참여하기」 was abolished: no FAQ entry names it, and the event
  runs to 12-25, not 12-21, `config/inquiry.ts` and migration `20261129120000`). A typed question goes, in this order, through
  `lib/inquiry/service.ts`: abuse/spam refused and not stored (`filter.ts`), per-conversation
  limits, the words that always call a person (photo removal, personal data, complaint, broken ·
  lost · hurt: decided on the server before any model is asked), then the model. The model's
  reply is checked in `lib/inquiry/ai/answer.ts` and shown only if it cites real FAQ entries,
  uses only their numbers, has no link or contact, and shares ≥ 70 % of its wording with them;
  otherwise the entries' own text is shown. Never loosen those checks to make a model look
  better, and never give the model a tool or another kind of output. Timeout, limit, error, no
  provider → "지금은 자동 답변이 어려워요" with 「상담사 연결」 right under it, and an incident on
  `/admin` → 문의: never silently (a chatbot that cannot answer never leaves a visitor without a
  way to a person). Nothing
  in `lib/inquiry` hides or deletes a photo: staff look at the candidates and press the ordinary
  buttons (`lib/ops/moderation.ts`). No name, phone or account is asked; a conversation is a
  random token kept after `#` and in the phone's storage, stored only as its hash, never in a
  path or a log; a pasted `/p/…` link loses its token (`redactLinks`). Staff answer by replying
  to the bot's alert in the one configured Telegram chat, or in `/admin` → 문의 (the same
  conversation); visitors read "STUDIO SHALOM 스태프", never a person's name; `/note` never
  reaches a visitor. `/api/telegram/webhook` refuses any call without Telegram's secret header.
  The bot and the chat are the review alerts' (D127): `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`
  are read in one place, `parseTelegram` in `lib/server/env.ts`, and this feature adds only
  `TELEGRAM_WEBHOOK_SECRET` (without it review alerts still work and the chat has no Telegram);
  never read those two a second way. Because the chat is shared, only a reply to a 문의 alert
  reaches a visitor: a reply to a colleague's message is ignored without a word, a reply to any
  other message of the bot's (a photo-review alert) gets a "✗ 문의 알림이 아닌 메시지". A test run
  never calls the real Telegram: both features send to `e2e/fake-telegram.mjs`
  (`TELEGRAM_API_ROOT`, ignored on a real deployment).
  A visitor's screenshot is re-encoded, kept in the private bucket and shown to staff only:
  never sent to Telegram or to a model. Chat settings (`lib/inquiry/env.ts`) are never a
  `ConfigError`: a wrong value turns that part off and says why. Records go 30 days after the
  event ends (`purgeBefore`). Every visitor string is in `lib/inquiry/copy.ts` in Korean and
  English; sizes are for elderly guests (body 18 px, buttons ≥ 56 px, one filled button: 보내기).
  Any change keeps `tests/unit/inquiry-*.test.ts` and `e2e/help.spec.ts` green, and a new store
  passes `tests/helpers/inquiry-contract.ts`.

- **Automatic 「촬영 연인원」 counts** (D150, 2026-12-20, a user decision: "서버에서 저장된 사진
  분석", `lib/people`, `config/people.ts`). The server reads a stored photo the way the AI review
  does, checks its SHA-256 (D137), cuts it into its shots with `prepareStoredPhotoShots` and counts
  faces with YuNet (`models/people`, SHA-256 checked) through onnxruntime-web, on this server only.
  A photo's number is its fullest shot. It is stored as one analytics event,
  `photo_people_counted` (`people:<photo id>`, at the photo's time; metadata people/shots/looked/
  model only), and read on /admin/analytics as 「촬영 인원(추정)」: appearances, never called
  visitors, shown with how many photos were counted. Runs only at 12:00 and 22:00 KST
  (2026-12-21, a user decision: "분석은 매일 12시랑 22시에", `PEOPLE_CONFIG.schedule`,
  `lib/people/schedule.ts`: Vercel cron `/api/cron/people-count`, which chains itself until the
  backlog is done, and the hub timer) and when staff press 「지금 분석」 on /admin/analytics
  (`/api/admin/people-count`); never on a heartbeat or a page view, never awaited by a guest's
  request, and never changes a
  photo, its consent, its review or the wall; nothing outside analytics may read the count. A
  photo that cannot be looked at is not counted, never a 0. `PEOPLE_COUNT=off` or `ANALYTICS=off`
  stops it. Logs carry the photo id and a reason code only. Keep `tests/unit/people-*.test.ts`
  and `tests/unit/analytics-people.test.ts` green; their samples are the lab's public-domain
  pictures, never a guest's photo.

- **BACKDROP LAB is a research page, not a booth feature** (2026-12-06, `docs/BACKDROP_LAB.md`,
  `lib/backdrop-lab`). `/backdrop-lab` compares two matting candidates (MODNet on the local lab
  host, MediaPipe Selfie in the page) on test pictures; both are PROVISIONAL and the Curation
  backdrops are RELEASE PENDING. Nothing of the booth, the uploads, the QR, the wall, the hub or
  the storage may import `lib/backdrop-lab` or `backdrop-lab/`, and the lab imports none of them
  (`tests/unit/backdrop-lab-gate.test.ts`). It is open in development only; anywhere else it
  needs `BACKDROP_LAB=1` and a staff session, and a build without the variable carries no lab
  bundle. A failure there ends with no output: never add a path that gives the original picture
  back instead. No weights, backdrops or test photographs in the repository. Turning a virtual
  backdrop on in the booth is a user decision this page does not take; a number measured in a
  desktop browser is never an iPad number.

- **Analytics never stands in a guest's way and never invents a number** (PROJECT INSIGHT,
  2026-12-06, `docs/ANALYTICS.md`, `lib/analytics`). Booth journey events are derived from state
  transitions outside the reducer (`lib/analytics/booth-events.ts`), queued in localStorage and
  carried by the heartbeat that is sent anyway: never a new booth request, never awaited, never
  an analytics rule in `lib/kiosk/machine.ts`. Server events are fire-and-forget. Event metadata is
  a closed list per type (`lib/analytics/taxonomy.ts`): never a token, link, name, IP, user agent,
  free text or the raw session id (stored only as `hashSession`). Missing data is null and shown as
  「계산 불가」/「계측 전」, never 0; sessions are never called visitors; consent, approval and
  confirmed display stay separate. Every metric has a dictionary entry (`lib/analytics/dictionary.ts`)
  and a line in `docs/ANALYTICS.md` (`tests/unit/analytics-dictionary.test.ts`). Pages and APIs
  are staff-only on the server. `ANALYTICS=off` stops collection; raw events go after
  `rawRetentionDays`. Insights are rule-based and labelled as such: no LLM path without a user
  decision.

## The user's words

- **밤티**: Korean slang for "tacky, unrefined, ugly, not good enough" (a meme from an old avatar-game
  screenshot; its opposite in the same slang is "장원영"). "시안이 밤티" means the design still looks
  cheap or clumsy: push the craft further, do not defend the current version.

## Layout

```
app/kiosk              booth (server gate: config + enrollment) → components/kiosk
app/kiosk/enroll       staff device enrollment
app/booth              the booth without a server (D155): page, legacy (iPadOS 15) and probe routes
components/kiosk/booth-server.ts, event-server.tsx   what KioskApp may ask a server, and the one that does
components/kiosk/save-screen.tsx, offline-ready.ts   the local booth's last screen; loading all art ahead
lib/booth              SHALOM_MODE (mode.ts), the /booth CSP (csp.ts), its props from no settings (props.ts)
config/local-booth.ts  the local booth's fixed settings
app/p/[token]          phone download page + image and video routes (server reads private bucket)
app/m/[token]          "내 사진으로 참여하기" phone page (D66): pick, turn/crop, consent, upload
app/api/mobile         booth QR session + status (kiosk cookie), phone upload (QR token only)
lib/mobile             upload QR token, server re-encoding (sharp), phone-side resize/crop
app/help               문의 for guests (D128, D129): first screen (two ways in), faq/ (FAQ buttons),
                       chat/ (chatbot first, then 상담사 연결) → components/help
app/api/help           the visitor's side: thread (state, question, staff, deletion details), attachment
app/api/telegram       webhook: staff replies from the Telegram chat (secret header)
lib/inquiry            문의 채팅 rules (service.ts), abuse + handoff words (filter.ts), staffed hours and
                       retention dates (hours.ts), model prompt / answer checks / adapters (ai/), stores
                       (memory, Supabase), settings (env.ts), copy in Korean and English
lib/telegram           Bot API client (send, webhook) and update parsing
config/inquiry.ts      문의 채팅 knobs · config/inquiry-faq.ts the FAQ a new deployment starts with
app/api/photos         upload (kiosk auth, idempotent per session), consent, session video (D72)
app/api/kiosk          enroll / signout / help (booth help mode: kiosk cookie + staff PIN, D59)
                       · app/api/operator/kiosks: list / revoke
app/api/cron/retention retention cleanup (Bearer CRON_SECRET, Vercel Cron)
app/admin              staff control panel: login, (staff)/ pages (overview, moderation,
                       sessions, photos, kiosks, settings, audit)
app/api/admin          staff APIs (staffRoute: Supabase session + allowlist + CSRF)
                       · inquiries (console, reply/note/close, candidates, Telegram set-up) · faq
app/api/kiosk/heartbeat kiosk liveness (kiosk cookie)
app/wall               media wall (server gate: config + enrolled display) → components/wall
app/api/wall           wall feed (ordered eligible ids) + exposure report + image proxy (kiosk cookie)
lib/wall               wall states, pure rotation order + scheduler, server feed (emergency switches),
                       who is asking (audience.ts, D86), themes (themes.ts, D85),
                       clothesline layout + phone-photo card, watchdog, opening hours (D62),
                       dedicated wall hostname rules (host.ts, D68)
app/api/hub            cloud side of the hub's QR copy: put / reissue / delete / video (Bearer HUB_SYNC_SECRET),
                       and the phone-upload inbox: uploads/session|status|list|image|ack (D66)
app/api/photos/qr      kiosk asks again for a "QR 준비 중" photo (hub with a cloud)
lib/cloud              hub side: CloudClient (HTTP) + CloudSync (per-photo lock, queue, worker)
                       + HubInbox (phone photos down from the cloud inbox, D66)
lib/moderation         AI review (D95): policy + prompt, the copy that may leave (image.ts), provider
                       adapters, the service (queue → verdict, fail closed), server wiring + sweeps
app/api/photos/review  the booth asks how its photo's review is going (kiosk cookie; one word)
app/api/cron/ai-review work through the AI review queue (Bearer CRON_SECRET; optional)
lib/people             「촬영 인원」 (D150): YuNet decoding + counting (decode.ts, pure), the server
                       counter (detector.ts), background service (service.ts), wiring (server.ts)
models/people          the face-count model (YuNet, MIT; NOTICE.md), server-only
lib/notify             review alerts: Telegram client (telegram.ts), who/when to announce (review-alerts.ts),
                       server wiring + sweeps (server.ts); config/notify.ts
lib/ops                moderation rules, enrollment codes, kiosk health, staff read models,
                       hub retention (D47/D58: rules in hub-retention.ts, timer in -server.ts),
                       USB backup + disk status (D60: backup.ts, backup-server.ts), event close (D64)
lib/staff-auth         staff sessions: shared password (shared.ts, D84), Supabase Auth (cloud) or
                       PIN + signed cookie (hub), setup code
proxy.ts               refreshes staff sessions for /admin pages (no authorization here)
components/admin       admin UI (cards, dialogs, emergency switches, kiosk/staff managers)
components/brand.tsx   the STUDIO SHALOM lockup and one-line wordmark as text (styles in app/globals.css)
lib/camera             CameraProvider: BrowserCamera, MockCamera, RemoteCamera (D100), shared grabFrame
lib/remote-camera      Remote Camera: protocol, shutter (host/client), chunked transfer, signaling client,
                       iPhone logic (phone.ts), pairing code + cookie, mailbox stores (memory, Supabase)
app/camera/remote      the iPhone's page · app/api/camera + app/api/kiosk/camera (signaling, status, link)
                       · app/api/admin/remote-camera (staff: pair, commands, revoke) · /admin/remote-camera
lib/compositor         FrameDefinition types, coverCrop, composeFrame
lib/retouch            skin retouch: face finder (MediaPipe, lazy), face geometry + mask, each face's
                       skin colour model, per-face plan, WebGL 1 and CPU engines, pipeline (budgets,
                       failures), stats for the tests and the lab
lib/camera-engine      camera engine (D120, off by default): sensors → up vector (orientation.ts),
                       stabilizer, virtual camera + homography (model.ts), plan (roll, pitch,
                       Portrait Guard, Smart Crop), WebGL 1 / 2D / reference warps, preview matrix,
                       engine (session lock, fallbacks), staff setting + booth status contracts
config/camera-engine.ts every camera-engine number: limits, dead zones, guard, crop, sensor filter,
                       camera profiles
camera-lab/            /camera-lab page (own Vite bundle for Safari 15) · app/camera-lab (route, gated)
lib/backdrop           「배경 설정」 on the booth: backdrop list + numbers (config.ts), person finder
                       (MediaPipe Selfie, segmenter.ts), alpha + soft edge (alpha.ts), composite
config/backdrops.json  the backdrops: original path + SHA-256 in the user's package (npm run backdrops:build)
public/backdrops       the backdrop JPEGs + chips, the person model (NOTICE.md)
lib/backdrop-lab       BACKDROP LAB (research, not the booth): gate, config, coordinates, refinement,
                       composite, mask + marker diagnostics, session controller, manifest, export
backdrop-lab/          /backdrop-lab page (own Vite bundle for Safari 15; built only where the lab is
                       on) · app/backdrop-lab (route, gated) · scripts/backdrop-lab-host.mjs (local
                       host: backdrops, pinned weights, MODNet) · tools/backdrop-lab-host (its packages)
e2e-backdrop-lab/      its Playwright checks and evidence run (playwright.backdrop-lab.config.ts)
lib/kiosk/render-cache.ts  screen pictures (frame previews, graded shots, colour chips) drawn once,
                       kept, and drawn ahead one per task; a miss is drawn on the spot as before
lib/kiosk/frame-kit.ts a frame's art + fonts, loaded once and retried (all at start, or per chosen frame)
lib/kiosk/pick-thumbs.ts  the picker's ready-made previews (public/kiosk-thumbs) and what they were built from
scripts/kiosk-lite-assets.mjs  JPEG page pictures + grain tile for the iPad mini 4 budget (npm run kiosk:lite)
lib/kiosk/perf.ts      속도 기록: the booth's own step timings (codes + ms), table for staff, heartbeat report
lib/kiosk/photo-stages.ts  the one hook between shooting and the frame (skin retouch; the colour look is composeFrame's grade)
config/retouch.ts      every skin-retouch number: levels, thresholds, budgets, the flag
retouch-lab/           /retouch-lab page (own Vite bundle for Safari 15) · app/retouch-lab (route, gated)
public/retouch         self-hosted face model + runtime (NOTICE.md), lab sample photos (sources, licences)
lib/looks              colour looks (flag, off by default): look arithmetic (engine.ts), .cube + LUT
                       sampling (cube.ts), WebGL1 shader + renderer, reference arithmetic for tests,
                       frame → look mapping + flag (config.ts), booth loader (booth.ts)
looks-sheet            /looks comparison sheet: stand-alone Safari 15 bundle (vite), served by
                       app/looks/route.ts; samples in public/looks/samples (synthetic)
lib/kiosk              pure state machine, help-mode reducer, session helpers, upload/consent client,
                       booth copy in Korean and English (copy.ts, D78),
                       session video recorder (injected MediaRecorder, D72)
lib/video              video types, magic-byte check, byte ranges (shared by booth and server)
lib/offline            IndexedDB stores + UploadQueue and ConsentQueue (retry, dedupe, reload-safe)
lib/kiosk-auth         signed kiosk session cookie, enrollment, verification
lib/server             env validation, logging, rate limits, request helpers
lib/storage            PhotoService (all rules) + backends: memory, local files, Supabase
supabase/migrations    schema, RLS, private bucket
scripts                hub-start.mjs (launcher), hub-restore.mjs, event-check.mjs (read-only deletion
                       check), staff-add.mjs (plain Node, unit tested), help-qr.mjs (the /help QR and A5 sign
                       in public/help-qr)
ops                    desktop-icon wrappers: start-hub / restore-backup / event-check (.bat/.command),
                       start-wall
config/moderation.ts   AI review knobs, category codes and their staff Korean (D95)
config/                kiosk knobs, frame definitions,
                       wall themes (wall-themes.ts, D85), looks (looks/index.ts, frame-looks.json)
design/                Figma source link, Figma -> code mapping (README), page previews
tests/unit             Vitest (jsdom/node; FakeCanvas; fake-indexeddb)
tests/integration      real Supabase (npm run test:supabase)
e2e/                   Playwright (kiosk auth on; E2E_STORE=supabase optional; SCREENSHOTS=1)
measure/               Phase 4 measurements: seeded hub load + long wall run (playwright.measure.config.ts)
```

## Working rules

- Keep kiosk rules in `lib/kiosk/machine.ts` (pure reducer) and test them there. Components only
  run effects and dispatch.
- Anything touching canvas takes a `CanvasFactory` so it is testable with `tests/helpers/fake-canvas.ts`.
- Kiosk copy: short Korean, large touch targets: `.booth-btn-primary`/`-secondary` are ≥ 80 px tall
  (64–80 px only when the booth is under 760 px tall), smaller controls ≥ 52 px (D88). Exception:
  the v2 picker and options screens follow Figma (bottom bar 76 px at 768 × 1024, option buttons
  60 px, scaled with the screen, never under 48 px; picker names never under 18 px).
- Storage rules live in `lib/storage/photo-service.ts` (+ `lib/ops`); backends stay dumb. New
  backend behaviour must pass `tests/helpers/photo-contract.ts` and `tests/helpers/ops-contract.ts`.
- Staff features run on the hub (`FTL_ROLE=hub PHOTO_STORE=local`; /admin opens with
  `KIOSK_ENROLL_SECRET`, or with a PIN at `/admin/login?staff=1`, whose setup code is
  printed in the server console) or on Supabase (`npx supabase start`, codes in Mailpit
  `http://127.0.0.1:54324`). `npm run test:e2e` runs as the hub; `E2E_STORE=supabase` runs the
  cloud admin specs (see docs/ADMIN.md).
- Any change to AI review must keep `tests/helpers/ai-contract.ts` green on every backend
  (memory, local, and the SQL functions: `FTL_TEST_PG_URL=… npx vitest run tests/integration/ai-review-sql.test.ts`).
  Never send a guest's photo to a provider in development; the evaluation set is synthetic or
  licensed pictures only (`docs/AI_MODERATION.md` 2.3).
- Before committing: `npm run check`. Before claiming a flow works: `npm run test:e2e`. Touching
  Supabase code or migrations: also `npm run test:supabase`.
- Never claim the real-phone cellular test passed unless a human did it (see DEPLOYMENT).
- Develop without a camera via `/kiosk?camera=mock` (the sample people; `&scene=chart` is the test
  chart `e2e/camera-engine.spec.ts` measures).
- Never commit `.env*.local`, `.data/`, or guest photos.
- Don't call anything "production ready" without real-device verification (see ROADMAP).
