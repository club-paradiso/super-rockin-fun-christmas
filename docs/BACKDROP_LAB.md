# BACKDROP LAB (`/backdrop-lab`)

A research page that compares two matting candidates for a virtual backdrop on the same test
picture, down to the bytes of the JPEG. **It is not a booth feature.** Nothing in the booth
(capture, skin retouch, looks, frames, QR, wall, hub sync, session video) imports it or is
changed by it, and both candidates stay **PROVISIONAL**. Turning a virtual backdrop on in the
booth is a separate user decision that this work does not take.

Base of the work: `c054b207778df14d8d0b6d4bb009ef46c551123d`.

## 1. What is compared

|               | MODNet photographic                                                     | MediaPipe Selfie (landscape)                                                     |
| ------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Role          | quality baseline                                                        | light candidate                                                                  |
| Weights       | `Xenova/modnet` `onnx/model.onnx`, SHA-256 `07c308cf…584df9`            | `selfie_segmenter_landscape.tflite`, SHA-256 `490e9ea7…796b8e`                   |
| Model input   | NCHW 672 × 512, RGB in [-1, 1], plain stretch                           | 256 × 144, plain stretch (MediaPipe's own)                                       |
| Output        | one matte estimate, 672 × 512                                           | one person-confidence mask (the page shows the count it really got)              |
| Where it runs | the lab host on this machine: onnxruntime-node 1.23.2, CPU, 1–4 threads | this browser: `@mediapipe/tasks-vision` 0.10.21, WASM, CPU delegate, main thread |
| Cancel        | not interruptible: the lab waits for it                                 | not interruptible: the lab waits for it                                          |

Neither output is called a segmentation "truth". MODNet's is a matte estimate, MediaPipe's a
confidence. A binary cut at 0.5 exists only as a diagnostic view (`thresholdView`); it is never
on the path to the picture.

## 2. Where it exists (`lib/backdrop-lab/gate.ts`)

| Environment                              | `/backdrop-lab`                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| `next dev`                               | open                                                                        |
| production / Vercel preview, no variable | 404, and the build carries no lab bundle                                    |
| production with `BACKDROP_LAB=1`         | only with a staff session (`authorizeStaffRequest`); otherwise the same 404 |
| `BACKDROP_LAB=0`                         | 404 everywhere                                                              |

`scripts/backdrop-lab-build.mjs` builds `public/backdrop-lab-assets/` only where the lab is on
and deletes a stale one elsewhere. The page's Content-Security-Policy allows connections to the
lab host and to two folders of its own origin (`/retouch/mediapipe/`, `/backdrop-lab-assets/`)
and to nothing else: a request to `/api/*` from this page is refused by the browser.

## 3. Running it

```bash
# 1. Unpack the input package OUTSIDE the repository. LAB_INPUT_DIR is its root.
export LAB_INPUT_DIR=/path/to/unpacked/PROJECT_BACKDROP_LAB_INPUTS

# 2. Weights and public test photos go to $LAB_INPUT_DIR/lab-inputs/{models,fixtures}/,
#    named and hashed as benchmark/scripts/inputs.json lists them. A file whose SHA-256 is not
#    the pinned one is not served.

# 3. The lab host's own packages (onnxruntime-node; kept out of the app's dependencies).
npm --prefix tools/backdrop-lab-host ci

# 4. Host and page.
npm run backdrop-lab:host -- --origin http://127.0.0.1:3000
npm run dev                      # → http://127.0.0.1:3000/backdrop-lab

# Checks (desktop Chromium) and the evidence run (writes backdrop-lab-evidence/, not committed).
npm run test:backdrop-lab
BACKDROP_LAB_EVIDENCE=1 npm run test:backdrop-lab -- -g evidence
```

`BACKDROP_LAB_HOST` names the host for the page (default `http://127.0.0.1:8787`; only a
loopback http address or an https origin is accepted). No path is hard-coded anywhere.

### The lab host (`scripts/backdrop-lab-host.mjs`)

Loopback only. It serves the backdrops the manifest lists (each checked against the manifest's
SHA-256), the pinned weights and photos, the SIMD build of the same MediaPipe release (desktop
comparison only), and runs MODNet. It answers only the origins given with `--origin`, runs one
inference at a time, writes no picture to disk and logs nothing about one. `--bind` to another
address is accepted only with `--assets-only`, which removes the MODNet endpoint: a test
photograph crossing a LAN is not a decision this tool takes.

## 4. What is in the repository, and what is not

| Item                              | In the repository                                                         | Licence                                         | Note                                                     |
| --------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| MODNet weights (25.9 MB)          | no                                                                        | Apache-2.0, checked upstream 2026-12-06 (below) | fetched by the person, SHA pinned                        |
| Selfie landscape weights (249 KB) | no                                                                        | Apache-2.0, checked upstream 2026-12-06 (below) | same                                                     |
| MediaPipe WASM, non-SIMD          | already there: `public/retouch/mediapipe/`                                | Apache-2.0 (`public/retouch/NOTICE.md`)         | the booth's own files, reused, not copied                |
| MediaPipe WASM, SIMD              | no: read from `node_modules/@mediapipe/tasks-vision/wasm` by the lab host | Apache-2.0                                      | desktop comparison only                                  |
| onnxruntime-node 1.23.2           | no: `tools/backdrop-lab-host/` has only `package.json` + lockfile         | MIT                                             | not an app dependency                                    |
| Curation backdrops                | no                                                                        | **RELEASE PENDING**                             | served from `LAB_INPUT_DIR`; never event or booth assets |
| NASA test photographs             | no                                                                        | research use only here                          | never event or booth assets                              |

**Weights licences, read at the source on 2026-12-06** (nothing was downloaded into the repository):

- **MODNet.** The Hugging Face model card of `Xenova/modnet` says `license: apache-2.0` (commit
  `fa2fa546`), and the hash it gives for `onnx/model.onnx` is the pinned SHA-256 (25,888,640
  bytes). The original repository `ZHKKKe/MODNet` has an Apache-2.0 `LICENSE`, and its README
  says "The code, models, and demos in this repository (excluding GIF files under the folder
  `doc/gif`) are released under the Apache License 2.0". Not established: which original
  checkpoint the ONNX file was exported from (the card does not say).
- **Selfie landscape.** The file at Google's own address
  (`storage.googleapis.com/mediapipe-models/…/selfie_segmenter_landscape.tflite`) has the pinned
  SHA-256, and the model card "MediaPipe Selfie Segmentation" (2021-05-06) says "Licensed under
  Apache License, Version 2.0".

Apache-2.0 allows use at the event, commercial or not; a copy that is passed on needs the
licence text and notices with it. This is a reading of the published terms, not legal advice.

## 5. Contracts

**Coordinates** (`coords.ts`). EXIF orientation is applied once (by the browser if it does so,
else by the lab, and the capture says which), the mirror once, then cover-crop (or pad) to the
4:3 capture. The model input is a plain stretch of that capture, and the transform is carried
with every result (`ModelTransform`); the mask comes back through its inverse, centre-aligned.

**Alpha** (`composite.ts`). Straight alpha, sRGB 8-bit pictures, blended in linear light. The
alpha plane is never resampled together with colour. `premultiply`/`unpremultiply` exist for
the tests of that contract.

**Refinement** (`refine.ts`), three independent results of one inference: `raw` (bilinear to
the capture), `edge` (joint bilateral upsampling, radius 2, σs 1.2, σr 0.1), `guided` (guided
filter, luminance guide, radius 4, ε 1e-3: the research baseline).

**Loose-piece removal** (`islands.ts`), an optional step after the refinement, **off unless a
person ticks 「떨어진 조각 지우기」**. An island is alpha above 0.5, 8-connected. An island stays
when it is at least 20 % of the largest island or reaches the bottom edge of the picture; every
other island is set to 0 together with the soft rim nearest to it (`ISLANDS` in `config.ts`,
PROVISIONAL). It measures size and position only: a piece that touches a person is that
person's island and stays, and **a small person standing apart who does not reach the bottom
edge is removed like any small piece**. It never adds alpha and never changes a pixel of an
island it keeps. With and without it are two results of one inference and one refinement; the
pane and the export say how many islands were found and removed.

**Edge work from the picture's own colours** (`fringe.ts`), an optional step before the
composite, **off unless selected directly or via 「인물 합성 1장」**. The model's soft band is often
wider than the real edge, and a soft pixel was photographed as person mixed with the old wall;
composited as it is, that is a light rim round dark hair on a dark backdrop. For each soft
pixel (alpha between 0.02 and 0.98) the step takes two local mean colours, the solid person
beside it and the plain background beside it, and (1) lowers the alpha toward where the
captured colour sits between the two, only where they are far enough apart to tell, and (2)
takes the wall's share out of the colour. An alpha is only ever lowered; a solid pixel keeps
its alpha and its captured colour; the capture and the cached alpha are never written to
(`FRINGE` in `config.ts`, PROVISIONAL). Both colours are estimates from neighbours, so **a
light detail on a soft edge over a light wall (a grey hair, a thin glasses rim) looks like the
wall and is thinned**, and where person and wall have nearly the same colour nothing happens.

**Backdrop placement** (`placement.ts`). In 배경 배치, 원래 구도 is the default and bypasses
resampling. 인물에 맞춰 자동 배치 scores the final alpha at hand-marked details in Velvet,
Snow Globe, Prism and Stardust. A cropped-out sample costs as much as a fully obscured one.
A small penalty favours keeping the original over zooming (6% or 12%) or flipping (Snow Globe
and Stardust only). Milk and Ocean Room keep their native framing. Each pane may choose a
different crop because its alpha differs. Use original or the same manual settings across
panes to compare models under identical framing.

직접 조절 works on all six plates. Zoom from 100% to 120%, select the portion to keep
(left/top at 0%, right/bottom at 100% of crop travel), or mirror the background only.
The opaque plate is sampled once, preserving aspect ratio. The cached plate, person and mask
stay untouched. Marker readings use the transformed background, and slot previews use the
final JPEG. Changes affect render revision only. JSON and CSV include the placement mode,
zoom factor, normalized crop anchors and flip flag. These are research settings.

**One inference at a time** (`session.ts`). A single slot. A model that cannot be interrupted
keeps the slot until it settles, even after its job timed out; `terminate` frees an engine that
never answers. Results carry `sessionId`, `captureId`, `jobId`, `generation`, `renderRevision`;
one that arrives for an ended session or an overtaken render is recorded `stale` and applied
nowhere.

**Cache**. The matte is keyed by source hash, capture id, orientation, mirror, fit, model,
weights hash, runtime and preprocessing, and lives for the session. The render revision is the
backdrop id, its asset hash and the output settings. Another backdrop is another render and no
inference.

**Output**. Only a verified final JPEG exists as an output: frozen record, immutable
`outputId`, SHA-256 of its bytes. Every failure (init, timeout, bad mask, memory, composite,
encode, backdrop) ends with no output. **There is no path that returns the original picture
instead.** One retry per job, only for a step that can be recovered (init, composite, encode).

**Mock delivery**. A mock link is issued only for a verified output of the current session and
is bound to those bytes; reading it re-hashes them. It talks to nothing.

**Export**. JSON / CSV of environment, settings, ids, timings, error codes, mask statistics.
No picture, mask, file name or path.

### Who owns what

| Thing                               | Owner                 | Let go                                   |
| ----------------------------------- | --------------------- | ---------------------------------------- |
| captures, mattes, alphas, outputs   | `LabController`       | session reset                            |
| mock links                          | `LabController`       | expiry (10 min) or 전체 비우기           |
| decoded backdrop plates (at most 2) | `LabHost`             | session reset                            |
| pane and slot canvases              | their pane            | redraw, removal, reset (sized to 0)      |
| blob URLs (final JPEG, thumbnails)  | the page's `urls` set | replaced, reset, 전체 비우기, `pagehide` |
| MediaPipe segmenter                 | its adapter           | 전체 비우기, runtime change              |
| Workers, OffscreenCanvas            | none are created      | –                                        |

## 6. Diagnostics and their blind spots

Mask statistics (`mask.ts`) refuse only what is certainly broken: wrong shape, NaN, out of
range, empty, full. Fragments, holes, a mask touching every edge and a mostly soft mask are
flags, not failures. **A mask with normal numbers can still be a bad picture.**

Marker readings (`fixtures.ts`) compare the final JPEG with the backdrop in linear light:
a background marker that keeps more than 8 % of its contrast is "left behind"; a held prop
that lost more than 25 % is "lost"; under 6 levels of contrast the answer is "cannot tell".
Known blind spots, each seen in this work:

- **The mean hides a fragment.** STS-132, mission patch, MODNet on backdrop 01: 4.0 %, "within
  limit", while a readable piece of the patch is plainly in the picture.
- **Low contrast.** A marker close to the backdrop's colour reads "cannot tell"
  (`syn-6p-logo-wide`, `tripod-side`).
- **Places are chosen by hand** on the letterboxed plate; on a cover crop they do not apply and
  are not drawn.
- **A drawn scene is not a person.** The real models are judged on photographs only; the drawn
  scenes exist to check the diagnostics (a drawn truth passes, the same truth with 12 % left in
  the background is caught).

Quality is a person's verdict on the final JPEG and the slot crops.

## 7. Results of this run

Desktop Chromium 141 (headless, SwiftShader) on a 4-core Xeon 2.1 GHz Linux container. **None
of these is a tablet number.** Raw files: `backdrop-lab-evidence/` (not committed).

Medians of warm runs, STS-132 (six people), guided refinement, milliseconds:

| Profile              | Candidate       | Cold init | First infer | Preprocess | Infer | Readback | Refine | Composite | JPEG |  Total |
| -------------------- | --------------- | --------: | ----------: | ---------: | ----: | -------: | -----: | --------: | ---: | -----: |
| Legacy 960 × 720     | MODNet (host)   |     178.5 |       746.7 |       23.4 | 715.5 |     66.5 |  141.5 |      26.3 | 15.9 | 1088.8 |
| Legacy 960 × 720     | Selfie non-SIMD |     807.7 |       128.7 |        2.0 |  27.8 |      1.7 |  184.2 |      11.2 | 17.0 |  276.9 |
| Legacy 960 × 720     | Selfie SIMD     |     329.8 |       183.8 |        2.2 |  21.8 |      2.0 |  163.4 |      10.9 | 28.1 |  254.4 |
| Standard 1440 × 1080 | MODNet (host)   |         – |           – |       26.9 | 678.1 |    145.0 |  313.0 |      47.5 | 36.2 | 1278.7 |
| Standard 1440 × 1080 | Selfie non-SIMD |     332.5 |       205.2 |        4.1 |  44.2 |      4.0 |  333.8 |      33.2 | 42.9 |  490.4 |
| Standard 1440 × 1080 | Selfie SIMD     |     351.5 |       203.1 |        4.5 |  40.5 |      4.3 |  337.3 |      27.5 | 41.5 |  477.1 |

- MODNet's "readback" is the trip to the host and back, not a GPU readback. Its cold numbers
  are from the first inference of a fresh host process.
- n = 5 warm runs per row (6 for MODNet). Small: read these as orders of magnitude.
- The guided refinement, not the Selfie inference, is the largest cost in the browser, and it
  runs on the main thread: the longest stall seen was 198–239 ms (Legacy) and 430–530 ms
  (Standard).
- Memory: host RSS about 430 MB with MODNet loaded; page JS heap 30–147 MB as Chromium reports
  it (`performance.memory`, not available in Safari).

What the pictures show (48 of 48 renders verified: 4 photographs × 6 backdrops × 2 candidates;
the 36 from before the fourth photograph came out byte for byte the same in the second run):

- **Astronaut (1 person).** MODNet: clean. Selfie: the flag behind her stays (58–66 % of its
  contrast) on every backdrop.
- **Gemini 12 (2 people).** Both keep the spacecraft the two men stand in. Selfie adds soft
  halos around it.
- **STS-132 (6 people).** MODNet: people clean, a piece of the mission patch stays (4–14 %).
  Selfie: the patch stays (15–23 %), halos round the heads, the mask in two pieces.
- **Held props** (the same shapes drawn in a hand): kept by both (loss 4–11 %).
- **Artemis II at KSC (4 people standing, a spacecraft and scaffolding behind them), added
  2026-12-06.** MODNet: the four people clean, feet included; pieces of the capsule's top stay
  floating above their heads. Selfie: grey halos round every head, and the hardware between the
  people stays in the picture. This is not the photograph the input package pins (the Artemis II
  crew portrait on `upload.wikimedia.org`, which answered HTTP 429 in that run): it is NASA's
  `KSC-20230808-PH-KLS02_0098` (NASA/Kim Shiflett), the 1920 × 1280 file from
  `images-assets.nasa.gov`, SHA-256 `4a92bbe1…192753`, named in the local `inputs.json` only. It
  has no markers, so its rows carry no contamination readings.

**A first reading of the 48 renders (2026-12-06, by the assistant that built the lab, from the
pictures above and at 100 %; not the organiser's decision and not a measurement):**

- **Selfie landscape is not good enough for a picture people keep.** On all four photographs
  it leaves a soft halo of the old background round heads and shoulders, plain on the light
  backdrop; it keeps large background objects (the flag, the hardware, the whole patch); and it
  makes a held dark object half transparent (the astronaut's helmet turns grey).
- **MODNet is the only one of the two worth taking further.** Edges of people are clean on the
  light and the dark backdrop in all four photographs, hair included.
- **MODNet's open fault is leftover pieces of the old background** that are not attached to
  anybody (the capsule top, part of the patch), and it keeps whatever people touch or stand in
  (the Gemini spacecraft). A booth with a plain wall behind the guests would give it little to
  leave; a busy room would show. Loose-piece removal (section 5, off by default) was added for
  this the same day; what it did on these pictures is below.
- **Loose-piece removal on five pictures** (MODNet, guided, backdrop 02, desktop Chromium; the
  four photographs above and one selfie a person supplied for the test, which is not in the
  repository): the capsule top over the Artemis II crew is gone (13 of 16 islands, 1.50 % of the
  picture; all four people, four separate islands, kept whole); the star beside the STS-132
  patch is gone (5 of 6, 0.40 %) while the patch itself, which touches the crew, stays as the
  rule says it must; a chair's corner beside the selfie's shoulder is gone (13 of 14, 0.29 %);
  Gemini loses two specks (under 0.01 %) and keeps the spacecraft the crew stand in; the single
  astronaut has one island and nothing is removed. No person lost a pixel in these five. Five
  pictures do not show what happens to a child standing behind a group.
- **Edge work on four pictures** (MODNet, guided, loose pieces off the alpha first, backdrops
  04 and 15, desktop Chromium; three of the photographs and the selfie): the light rim of the
  old wall round the hair is gone on the selfie and on the single astronaut, where it was
  plainest; the two group photographs had little rim and change little. Alpha was lowered on
  1.3–2.6 % of each picture, by 0.15–0.27 on average. **What it costs, seen at 100 %:** the edge
  it leaves is harder than a photographed one; where the model's alpha is blocky (the selfie's
  hair, upper right) the blocks turn from light to dark instead of going away; a few specks of
  wrong colour remain on the astronaut's collar ring; a faint contour of the old rim can still
  be made out on the dark backdrop. It is a trade, not a clean gain, which is why it is a
  switch and off by default.
- What these pictures cannot say: booth lighting and the tablet's camera, children, hands
  raised in front of the backdrop, glasses, white clothes on the light backdrop, any speed on
  the venue's hardware.

### Placement comparison (2026-12-07 KST)

The originally pinned Artemis II portrait was available on this run and matched its SHA-256
(`dfb33e63…0b51`). This supersedes the earlier download blocker. The earlier observations on
the substitute photograph still refer only to that photograph.

Desktop Chromium 141, Legacy, guided, both cleanup options off. Four public pictures × six
plates × two candidates yielded 48 verified JPEGs in each mode. Compared by picture, model
and plate, 40 pairs were byte-identical. Seven Prism results zoomed by 12% and one Stardust
result flipped (Selfie, astronaut). Each run reused its matte on 40 of 48 renders.
On the seven zoomed pairs, median composite time was 34.6 ms versus 17.0 ms for original
on this machine. This is a composition option, with additional CPU and temporary pixel storage.

On the single astronaut, the Prism edge moved away from the collar. On the Selfie star image
the larger star moved clear of the residual flag, but the flag itself remained. A poor mask
can steer the framing, a group can hide most details, and a slot can crop them away again.
The score does not measure photographic realism. No booth pictures or tablet were tested.

To repeat, set `LAB_INPUT_DIR` and run the matrix twice in separate evidence directories:

```bash
BACKDROP_LAB_EVIDENCE=1 BACKDROP_LAB_EVIDENCE_DIR=backdrop-lab-evidence/original npm run test:backdrop-lab -- -g 'matrix: public'
BACKDROP_LAB_EVIDENCE=1 BACKDROP_LAB_AUTO=1 BACKDROP_LAB_EVIDENCE_DIR=backdrop-lab-evidence/auto npm run test:backdrop-lab -- -g 'matrix: public'
```

### Single portrait and faster refinement (2026-12-07 KST)

Choose **인물 합성 1장** after loading a test photo to select MODNet alone, guided refinement
and edge colour estimation. This changes the visible selections. Placement, island removal,
resolution and JPEG quality stay as selected. Use 실행 for comparisons. A missing local model
still produces no output. MODNet requires the loopback host.

The host uses one inference at a time with 1–4 intra-op CPU threads, leaving one logical CPU
free where possible. Set `BACKDROP_LAB_THREADS=1` on the host to reproduce the earlier
thread setting. Health and the exported backend identify the actual setting. Earlier section 7
numbers refer to the one-thread implementation.

Guided filtering skips fully certain tiles. Each active 64×64 tile uses two radii of surrounding
pixels and sliding sums, with border replication at the image edge. Edge colour now reads
rolling summed-area tables only at uncertain pixels. When captured RGB falls off the line
between local foreground and background colours, both colour and alpha correction fade
out to preserve coloured detail. Neutral hair on a similar wall can still thin. The 100%
portrait crops showed subtle differences and a residual hair outline. The coloured-stripe
unit test demonstrates preservation on a synthetic edge, not a general quality verdict.

Desktop Chromium 141, MODNet, Stardust, guided, edge colour on, original placement and
islands off. Each cell is the median of five fresh renders after one warm-up per condition.
Times are milliseconds from a loaded capture to a hashed JPEG, excluding input loading,
preview drawing and delivery. Each new run started a fresh host. No guest pictures were used.

| Profile   | Public photo | Before (1 thread) | After (4 threads) | Repeat (4 threads) |
| --------- | ------------ | ----------------: | ----------------: | -----------------: |
| 960×720   | Astronaut    |            1229.1 |             495.5 |              449.9 |
| 960×720   | Artemis II   |            1128.5 |             460.8 |              489.4 |
| 1440×1080 | Astronaut    |            1885.9 |             582.3 |              639.4 |
| 1440×1080 | Artemis II   |            1690.4 |             609.3 |              606.2 |

With edge colour off, all 48 baseline JPEG hashes matched the corresponding outputs from
`e07db49` on this machine. To measure the edge-on case with the input package set, run
`BACKDROP_LAB_EVIDENCE=1 npm run test:backdrop-lab -- -g 'repeated edge colour'`.
Compare `edge-timings.json` in separate evidence directories. The venue host and the
iPad mini 4 remain unmeasured.

## 8. Gates

| Gate                                                    | Verdict                  | Evidence                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Independence                                         | PASS                     | `tests/unit/backdrop-lab-gate.test.ts` (the lab imports nothing of the booth; nothing but its route imports the lab), `tests/unit/backdrop-lab-route.test.ts`. Real `next build` + `next start`: without the variable no bundle and 404; with `BACKDROP_LAB=1` no session 404, forged cookie 404, staff session 200 |
| B. Contracts (coordinates, alpha, cache, one inference) | PASS                     | `backdrop-lab-coords`, `-pixels`, `-session` unit tests; `lab.spec.ts` EXIF 1–8, "another backdrop…"                                                                                                                                                                                                                |
| C. Both candidates run on the same input                | PASS                     | `lab.spec.ts`, `backdrop-lab-evidence/matrix.json`: 1, 2, 4 and 6 people (section 7 covers both four-person photographs)                                                                                                                                                                                            |
| D. Failure handling, no fallback to the original        | PASS                     | `lab.spec.ts` "every failure…", "one retry…", `-session` unit tests                                                                                                                                                                                                                                                 |
| E. Privacy and session isolation                        | PASS (desktop)           | `lab.spec.ts` A/B, "ten sessions…", request allow-list, nothing stored; CSP                                                                                                                                                                                                                                         |
| F. Legacy profile                                       | PARTIAL                  | non-SIMD, single thread, no Worker, no OffscreenCanvas: runs in desktop Chromium. Real iPad mini 4: NOT TESTED                                                                                                                                                                                                      |
| G. Quality verdict                                      | NOT TESTED as a decision | the material is in `backdrop-lab-evidence/`; a first reading is in section 7 (MODNet ahead, Selfie not good enough); the decision is the organiser's                                                                                                                                                                |

## 9. iPad mini 4: NOT TESTED

Nothing here was run on the tablet. To do it:

1. A hub or laptop on the venue network with `BACKDROP_LAB=1`, built with it, served over
   https (the page hashes with Web Crypto where it can, and falls back to plain JS where not).
2. The lab host on the same machine with `--assets-only --bind <address>`, and
   `BACKDROP_LAB_HOST=https://…` in front of it. **MODNet does not run in this arrangement**
   (it takes photographs on loopback only): on the tablet the row to measure is Selfie non-SIMD.
3. Sign in at `/admin`, open `/backdrop-lab` on the tablet, write the device in 기기 메모.
4. Read 브라우저 기능 점검 first: WebAssembly SIMD should be false, and "Worker API" present
   but "used by adapters" false.
5. Legacy profile, the three photographs, guided and raw, each backdrop; six sessions in a row
   with 세션 리셋 between; then 지표 JSON.
6. Write down what the export cannot hold: whether the page reloaded by itself (memory), how
   long the screen stayed frozen, the tablet's warmth after ten runs.

Open questions for the device: does the non-SIMD WASM initialise within the 30 s limit; does
the guided refinement at 960 × 720 stall the page for more than a second; does Safari keep the
page alive through ten sessions; does the WebP of every backdrop decode.

## 10. For PROJECT FITTING

- Failure fixtures: `photo:p1_astronaut` + Selfie (flag left behind, every backdrop);
  `photo:p6_sts132` + both (mission patch); `photo:p2_gemini` + both (equipment kept as
  foreground); `scene:syn-6p-logo-wide` (`tripod-side` cannot be measured).
- Settings used: guided (r 4, ε 1e-3, keep < 0.03 and > 0.97), JPEG quality 0.92, pad fit for
  the photographs, Legacy profile unless said.
- Backdrops: the flag behind the astronaut reads 51–66 % with Selfie on every one of the six.
  Which backdrop makes a leftover most visible to a person was not judged here.
- Slots to look at first: 밈 이모지 540 × 292 (widest: the sides of the plate are all in it)
  and 폴라로이드 (square: the sides are cut, so a marker at the edge disappears from the print
  while it is still in the plate).
- Zoom samples: head outlines in STS-132 at 100 % (Selfie halo), the helmet rim of the
  astronaut, the hatch edges in Gemini 12.
- Not answered here: real booth lighting, hair against a dark
  backdrop, any tablet timing.
