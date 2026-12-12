import { DEFAULT_PRIORITY } from "@/lib/wall/priority";
import { MAX_AGE_DAYS } from "@/lib/wall/max-age";
import { defaultEntrance } from "@/lib/wall/entrance";
import {
  ROTATE_MINUTES,
  SHOW_SECONDS,
  recutTheme,
  type Recut,
  type WallClip,
  type WallLook,
  type WallTheme,
} from "@/lib/wall/themes";

/**
 * The media-wall themes (D85). Every `current` theme is a background from Figma
 * `SS 03 · 미디어월 시안 — The Wall of Peace` (file ZbeBrS0o5012SNFrGZNyIU), cut to the wall
 * canvas by scripts/wall-backgrounds.mjs. All numbers are measured in that 3840 × 1080 picture:
 *
 * - `line`: the curve photos hang from, y = y0 − curve · (x − midX)² (lowest in the middle). For
 *   a rope that is in the picture it follows the rope; for pegs in the picture it follows the
 *   point just under each peg; where the picture has no line, the app draws one (`rope`).
 * - `slots`: where photos hang. They keep clear of what the picture is about (the chapel, the
 *   manger, the setting sun, the cross) and of the lantern and candles at the sides.
 * - `strip`: the box of a 1:3 four-cut. Its bottom stays above the ledge / window sill.
 *
 * tests/unit/wall-themes.test.ts checks every theme: photos inside the picture, neighbours never
 * touching (strips, 2×2 and phone cards), the wordmark clear of every photo.
 *
 * The originals are about 2048 px wide (enlarged 1.9× here). A sharper original from the designer
 * replaces the file without touching these numbers, as long as the composition is the same.
 */
const CANVAS = { width: 3840, height: 1080 } as const;
/**
 * A strip of masking tape folded over the line and pressed onto the photo's top (user's choice,
 * 2026-11-24, replacing the wooden clothespin; same idea as the booth's journal tape, D104). The
 * pictures are the user's own generated paper tapes (Figma SS 03E `Wall/Tape · 마스킹테이프 6종`),
 * stood upright, trimmed and set in one 44 × 96 box (PNG at 3×, transparent, a faint shadow to
 * +x +y and the fold where it wraps the line baked in). The line crosses every one 34 px below its
 * top, and it reaches 62 px under the line, over the strip's top edge (strips hang `drop` 12–20 px
 * below the line). Each slot gets the next colour and a small turn, so the tapes do not look
 * stamped.
 */
const TAPE: WallClip = {
  kind: "clip",
  image: "/wall/tapes/tape-cream.png",
  images: [
    "/wall/tapes/tape-cream.png",
    "/wall/tapes/tape-berry.png",
    "/wall/tapes/tape-kraft.png",
    "/wall/tapes/tape-cream-2.png",
    "/wall/tapes/tape-pine.png",
    "/wall/tapes/tape-kraft-2.png",
  ],
  width: 44,
  height: 96,
  centerX: 22,
  lineY: 34,
  tilts: [-4, 3, -2, 5, -3],
};
const FIGMA = "Figma SS 03";

const BASE_THEMES: readonly WallTheme[] = [
  {
    id: "peace-wall",
    name: "평화의 벽 · 십자가 · 겨울 햇살",
    note: "햇살 드는 회벽에 빨랫줄 하나. 사진이 가장 또렷하게 보이는 장면",
    source: `${FIGMA} · S03 (354:28)`,
    status: "current",
    background: "/wall/themes/peace-wall.jpg",
    background2x: "/wall/themes/peace-wall@2x.jpg",
    preview: "/wall/themes/peace-wall.preview.jpg",
    fallbackColor: "#E9C79B",
    tone: "light",
    protectedScenery: [{ x: 3300, y: 0, width: 540, height: CANVAS.height }],
    scene: {
      ...CANVAS,
      line: { midX: 1840, y0: 302, curve: 4.32e-5 },
      strip: { width: 200, height: 600, drop: 20 },
      slots: [
        { x: 760, tilt: -0.9 },
        { x: 1320, tilt: 0.6 },
        { x: 1880, tilt: -0.4 },
        { x: 2440, tilt: 0.8 },
        { x: 2925, tilt: -0.7 },
      ],
    },
    liteSlots: [0, 1, 3, 4],
    hang: TAPE,
    rope: null,
    wideMax: 440,
    // The logo (basic form, D117) is painted on the plaster above the rope, in the sunlight through
    // the leaves.
    wordmark: { x: 1920, y: 24, size: 166, tone: "ink", form: "stack" },
    emptyTextY: 620,
    motion: "none",
  },
  {
    id: "snowy-chapel",
    name: "눈 덮인 예배당 · 기억의 빨랫줄",
    note: "눈 내린 숲과 작은 예배당. LED 보드에서는 사진이 가운데에 걸려 예배당 앞을 지나가요",
    source: `${FIGMA} · S01 (354:20)`,
    status: "current",
    background: "/wall/themes/snowy-chapel.jpg",
    background2x: "/wall/themes/snowy-chapel@2x.jpg",
    preview: "/wall/themes/snowy-chapel.preview.jpg",
    fallbackColor: "#E2B79C",
    tone: "light",
    protectedScenery: [
      { x: 3360, y: 0, width: 480, height: CANVAS.height },
      { x: 2950, y: 170, width: 140, height: 120 },
    ],
    scene: {
      ...CANVAS,
      line: { midX: 1910, y0: 262, curve: 3.4e-5 },
      strip: { width: 200, height: 600, drop: 20 },
      slots: [
        { x: 690, tilt: -0.8 },
        { x: 1160, tilt: 0.7 },
        { x: 1630, tilt: -0.5 },
        { x: 2100, tilt: 0.6 },
        { x: 2570, tilt: -0.6 },
      ],
    },
    liteSlots: [0, 1, 3, 4],
    hang: TAPE,
    rope: null,
    wideMax: 380,
    // The logo (basic form) is in the sky above the chapel, under the rope, clear of the chapel's
    // cross and the wooden cross.
    wordmark: { x: 3120, y: 20, size: 136, tone: "ink", form: "stack" },
    emptyTextY: 600,
    motion: "none",
  },
  {
    id: "star-of-peace",
    name: "성탄의 별 · 설경 · 기억의 빨랫줄",
    note: "설산 위 성탄의 별. 사진은 빨랫줄에 테이프로 붙어요",
    source: `${FIGMA} · S02 (354:24)`,
    status: "current",
    background: "/wall/themes/star-of-peace.jpg",
    background2x: "/wall/themes/star-of-peace@2x.jpg",
    preview: "/wall/themes/star-of-peace.preview.jpg",
    fallbackColor: "#CDB3B4",
    tone: "light",
    protectedScenery: [{ x: 3290, y: 0, width: 550, height: CANVAS.height }],
    scene: {
      ...CANVAS,
      line: { midX: 1864, y0: 330.3, curve: 3.5e-5 },
      // Two strips sharing a place hang a fifth of a strip apart here (D141): the places are far
      // apart in this picture, and 17 px made a pair look like one photo.
      strip: { width: 170, height: 510, drop: 16, pairGap: 36 },
      slots: [
        { x: 706, tilt: -0.5 },
        { x: 1402, tilt: 0.4 },
        { x: 2100, tilt: -0.3 },
        { x: 2790, tilt: 0.5 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    // The picture's eight painted pegs were painted out (2026-11-24, D115); the line follows the
    // rope itself (fitted to the rope's centre, 272 of 300 columns, s.d. 1.7 px).
    hang: TAPE,
    rope: null,
    wideMax: 440,
    // The logo (basic form) is in the clear sky just right of the star, left of the garland. Right
    // under the star there is no room for it above the photos on the 2.4:1 board cut.
    wordmark: { x: 2340, y: 80, size: 166, tone: "ink", form: "stack" },
    emptyTextY: 700,
    motion: "none",
  },
  {
    id: "bethlehem",
    name: "베들레헴 · 성탄의 별 · 구유",
    note: "별이 뜬 베들레헴 언덕과 구유. 마을과 구유는 사진에 가리지 않아요",
    source: `${FIGMA} · S04 (354:32)`,
    status: "current",
    background: "/wall/themes/bethlehem.jpg",
    background2x: "/wall/themes/bethlehem@2x.jpg",
    preview: "/wall/themes/bethlehem.preview.jpg",
    fallbackColor: "#6B5A7E",
    tone: "dark",
    protectedScenery: [{ x: 3320, y: 0, width: 520, height: CANVAS.height }],
    scene: {
      ...CANVAS,
      line: { midX: 1904, y0: 295.7, curve: 2.91e-5 },
      strip: { width: 150, height: 450, drop: 16 },
      slots: [
        { x: 758, tilt: -0.5 },
        { x: 1418, tilt: 0.4 },
        { x: 2090, tilt: -0.3 },
        { x: 2764, tilt: 0.5 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    // The picture's eight painted pegs were painted out (2026-11-24, D115); the line follows the
    // rope itself (fitted to the rope's centre, 272 of 300 columns, s.d. 1.4 px).
    hang: TAPE,
    rope: null,
    wideMax: 400,
    // The logo (one-line form) is under the star of Bethlehem (measured at x 2575, y 50), like
    // starlight: the basic form is too tall for the sky between the star and the photos.
    wordmark: { x: 2575, y: 160, size: 42, tone: "cream", form: "line", color: "#f6dac1" },
    emptyTextY: 640,
    motion: "none",
  },
  {
    id: "sunset-window",
    name: "붉은 노을 · 크리스마스 해안창",
    note: "붉은 노을이 지는 바다 창가. 해는 사진 사이로 보여요",
    source: `${FIGMA} · C01 (354:3)`,
    status: "current",
    background: "/wall/themes/sunset-window.jpg",
    background2x: "/wall/themes/sunset-window@2x.jpg",
    preview: "/wall/themes/sunset-window.preview.jpg",
    fallbackColor: "#A8543A",
    tone: "dark",
    scene: {
      ...CANVAS,
      line: { midX: 2070, y0: 290, curve: 1.58e-5 },
      strip: { width: 180, height: 540, drop: 20 },
      slots: [
        { x: 1140, tilt: -0.7 },
        { x: 1760, tilt: 0.5 },
        { x: 2420, tilt: -0.4 },
        { x: 3020, tilt: 0.7 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    hang: TAPE,
    rope: { x1: 722, x2: 3426, width: 11 },
    wideMax: 400,
    // The logo (one-line form) is burned into the front of the wooden window sill, under the photos.
    wordmark: { x: 1920, y: 914, size: 44, tone: "carved", form: "line", color: "#3a1e0e" },
    emptyTextY: 620,
    motion: "none",
    // The sea moves (D149): its own pixels, displaced in a 6 s loop by scripts/wall-loops.mjs
    // (no video model, nothing invented). From just under the horizon to the stones, between the
    // candles and the lanterns; the flowers at both ends stay still (holes in the mask).
    loop: {
      sources: [
        { src: "/wall/themes/sunset-window.loop.mp4", type: "video/mp4" },
        { src: "/wall/themes/sunset-window.loop.webm", type: "video/webm" },
      ],
      mask: "/wall/themes/sunset-window.loop-mask.png",
      x: 880,
      y: 636,
      width: 2280,
      height: 186,
    },
  },
  {
    id: "pastel-coast",
    name: "파스텔 일몰 · 해안 창가",
    note: "연한 분홍빛 일몰의 바다 창가",
    source: `${FIGMA} · C02 (354:7)`,
    status: "current",
    background: "/wall/themes/pastel-coast.jpg",
    background2x: "/wall/themes/pastel-coast@2x.jpg",
    preview: "/wall/themes/pastel-coast.preview.jpg",
    fallbackColor: "#D9A98F",
    tone: "light",
    scene: {
      ...CANVAS,
      line: { midX: 2015, y0: 258, curve: 1.4e-5 },
      strip: { width: 180, height: 540, drop: 20 },
      slots: [
        { x: 1040, tilt: -0.7 },
        { x: 1660, tilt: 0.5 },
        { x: 2280, tilt: -0.4 },
        { x: 2920, tilt: 0.7 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    hang: TAPE,
    rope: { x1: 582, x2: 3430, width: 11 },
    wideMax: 400,
    // The logo (one-line form) is painted on the plaster under the window.
    wordmark: { x: 1920, y: 910, size: 44, tone: "ink", form: "line", color: "#4b2f1b" },
    emptyTextY: 600,
    motion: "none",
  },
  {
    id: "festive-lights",
    name: "전구·포인세티아 · 성탄 바다",
    note: "전구 줄과 포인세티아. 사진은 그림 속 전구 줄에 걸려요",
    source: `${FIGMA} · C03 (354:11)`,
    status: "current",
    background: "/wall/themes/festive-lights.jpg",
    background2x: "/wall/themes/festive-lights@2x.jpg",
    preview: "/wall/themes/festive-lights.preview.jpg",
    fallbackColor: "#C99A78",
    tone: "light",
    scene: {
      ...CANVAS,
      line: { midX: 1820, y0: 309, curve: 2.46e-5 },
      strip: { width: 160, height: 480, drop: 12 },
      slots: [
        { x: 980, tilt: -0.7 },
        { x: 1540, tilt: 0.5 },
        { x: 2100, tilt: -0.4 },
        { x: 2660, tilt: 0.7 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    hang: TAPE,
    rope: null,
    wideMax: 400,
    // The logo (one-line form) is a long paper tag hung from the garland under its right-hand
    // poinsettia.
    wordmark: { x: 2940, y: 128, size: 40, tone: "label", form: "line" },
    emptyTextY: 640,
    motion: "none",
  },
  {
    id: "winter-sea",
    name: "차분한 겨울 해안 · 미니멀",
    note: "장식을 덜어 낸 겨울 바다 창가",
    source: `${FIGMA} · C04 (354:15)`,
    status: "current",
    background: "/wall/themes/winter-sea.jpg",
    background2x: "/wall/themes/winter-sea@2x.jpg",
    preview: "/wall/themes/winter-sea.preview.jpg",
    fallbackColor: "#C9B3B5",
    tone: "light",
    scene: {
      ...CANVAS,
      line: { midX: 1850, y0: 250, curve: 1.7e-5 },
      strip: { width: 185, height: 554, drop: 20 },
      slots: [
        { x: 950, tilt: -0.7 },
        { x: 1550, tilt: 0.5 },
        { x: 2150, tilt: -0.4 },
        { x: 2750, tilt: 0.7 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    hang: TAPE,
    rope: { x1: 518, x2: 3190, width: 11 },
    wideMax: 400,
    // The logo (one-line form) is a long paper tag hung from the garland near the left end of the
    // window.
    wordmark: { x: 1000, y: 92, size: 40, tone: "label", form: "line" },
    emptyTextY: 600,
    motion: "none",
  },
  {
    // 2026-12-12, a user request: the user's photograph of a sanctuary (a stone-wall waterfall
    // behind three tall windows, a white cross in the middle one), 1672 × 941. A 16:9 photograph,
    // not a Figma painting: the 32:9 picture is its middle band (rows 180–650 of the photograph),
    // the board picture nearly all of it (rows 40–737). Figma SS 03 · NEW · 폭포 창 예배당.
    id: "waterfall-sanctuary",
    name: "폭포 창 예배당 · 십자가",
    note: "돌담 폭포가 보이는 큰 창과 흰 십자가. 십자가는 사진에 가리지 않아요",
    source: `${FIGMA} · S05 폭포 창 예배당 (사용자 사진)`,
    status: "current",
    background: "/wall/themes/waterfall-sanctuary.jpg",
    background2x: "/wall/themes/waterfall-sanctuary@2x.jpg",
    preview: "/wall/themes/waterfall-sanctuary.preview.jpg",
    fallbackColor: "#8F918A",
    tone: "dark",
    // The cross (arms 1672–2156, 184–994, measured in the picture) with a little air round it.
    // It stands in the middle, so the photos hang two on each side of it.
    protectedScenery: [{ x: 1660, y: 170, width: 510, height: 840 }],
    scene: {
      ...CANVAS,
      // The app's rope, nailed to the outer frames of the two side windows, runs above the cross
      // (its top at 184; the rope's lowest point 34 px above it).
      line: { midX: 1920, y0: 150, curve: 1.5e-5 },
      strip: { width: 200, height: 600, drop: 20 },
      slots: [
        { x: 700, tilt: -0.7 },
        { x: 1320, tilt: 0.5 },
        { x: 2500, tilt: -0.4 },
        { x: 3140, tilt: 0.6 },
      ],
    },
    liteSlots: [0, 1, 2, 3],
    hang: TAPE,
    rope: { x1: 418, x2: 3422, width: 11 },
    wideMax: 400,
    // The logo (one-line form) on the glass above the rope, over the pale trees in the top panes,
    // like lettering on a sanctuary window; ink taken from the dark stone of the waterfall wall.
    wordmark: { x: 1920, y: 26, size: 40, tone: "label", form: "line" },
    // The waterfall flows (D148): the middle window of a Gemini Omni Flash loop made from the same
    // photograph (scripts/wall-loops.mjs: crop 394, 156, 490 × 334 of 1280 × 720, i.e. the
    // photograph's x 514.7, y 203.8, 640 × 436.5, scaled by 3840 / 1672 and cut 413 from the top).
    loop: {
      sources: [
        { src: "/wall/themes/waterfall-sanctuary.loop.mp4", type: "video/mp4" },
        { src: "/wall/themes/waterfall-sanctuary.loop.webm", type: "video/webm" },
      ],
      mask: "/wall/themes/waterfall-sanctuary.loop-mask.png",
      x: 1182,
      y: 55,
      width: 1470,
      height: 1002,
    },
    // Under the photos and the cross arms, over the dark garden at the foot of the windows.
    emptyTextY: 1030,
    motion: "none",
  },
];

/**
 * 2.4:1 boards (D91), e.g. the 3096 × 1290 LED at 성안교회. Every theme fills such a board with
 * its own picture and no band (2026-12-05, a user request: one continuous space, not a picture
 * laid over a blurred copy of itself), each in the way its picture allows:
 *
 * - The four 3:1 originals (S01–S04, 2048 × 682) are cut again at their full height, so only the
 *   left side is lost. Pictures made by scripts/wall-backgrounds.mjs (`board`; keep the numbers
 *   equal). `top`: rows of the scaled original above the theme's own picture (the script's `top`).
 *   `left`: board pixels cut from the left; 778 = the right edge of the original, which keeps the
 *   cross (and the chapel) whole. Star of peace is cut there too since 2026-12-05: its first board
 *   cut (left 200) kept the lantern and lost the cross, which is not acceptable (#143).
 * - `slots` (in the theme's own picture): the board cut's own places along the rope, between the
 *   left edge and the cross: four on every board (D146, 2026-12-12: 평화의 벽 and 눈 덮인 예배당
 *   hang one place fewer than their picture's five, so their strips can grow; a pair of strips in
 *   each place keeps the wall's eight), and none of them, at full swing, reaches the cross.
 * - `crossSpan` (board px): the cross from the top of its post to its foot. The cross column is
 *   kept whole on every screen, but only that span of it, so a window a little wider than the
 *   board (browser bars, a taskbar) loses sky or floor instead of getting bands. Where they
 *   hang closer together than in the 32:9 picture, `wideMax` is smaller so neighbours keep apart.
 * - `strip` (board px, D138): a photo sized for the 1080-line canvas hangs small on the 1290-line
 *   board, which has more sky under the rope. Where the theme's strip is the small one (성탄의 별,
 *   베들레헴) the board cut has its own, as large as what is under the rope allows: `keepClear`
 *   (board px) is what no photo may cover there (Bethlehem's village and manger, the setting sun).
 * - The four 32:9 originals (C01–C04) have no more height: a board shows the middle 2592 px of
 *   them, enlarged 1.19×, which is the window itself (`LED_LOOKS`). Two of them carry their paper
 *   tag far to one side; there the board look hangs the same tag nearer the photos, so that the
 *   photos and the tag fit the part of the picture a board shows.
 */
const BOARD = { width: 3096, height: 1290 } as const;
const ORIGINAL_3x1 = { width: 2048, height: 682 } as const;
const BOARD_SCALE = BOARD.height / ORIGINAL_3x1.height / (CANVAS.width / ORIGINAL_3x1.width); // ≈ 1.0088
const BOARD_CUTS: Record<
  string,
  {
    top: number;
    left: number;
    slots?: readonly { x: number; tilt: number }[];
    wideMax?: number;
    /** The logo's place in the board picture, where the theme's own point is not clear there. */
    wordmarkX?: number;
    wordmarkY?: number;
    /** The board's own strip box and what no photo may cover there, in board px (D138). */
    strip?: WallTheme["scene"]["strip"];
    keepClear?: WallTheme["keepClear"];
    /** Protected regions of the theme that photos may cover on the board (D143). */
    uncover?: readonly number[];
    /** The cross from its top to its foot on the board, in board px (see `Recut.crossSpan`). */
    crossSpan?: { y: number; height: number };
  }
> = {
  "peace-wall": {
    top: 150,
    left: 778,
    // The cross from its top to its foot, 30 px to spare either way (measured in the board picture,
    // 2026-12-12): what is above and below it may leave a screen a little wider than the board.
    crossSpan: { y: 150, height: 920 },
    // Four places and larger photos (D146, 2026-12-12, D145 again on top of `crossSpan`): a strip
    // of 225 × 675 (190 × 570 with five places) and a polaroid up to 472 wide. The places run from
    // 482 to 2163 board px, 560 apart; the last one's full swing stays 5 px short of the cross.
    wideMax: 472,
    strip: { width: 225, height: 675, drop: 20 },
    // The middle of the board (2026-12-05, a user request: the logo in the middle where it sits
    // well, confirmed 2026-12-12 over D142's place above the photos): the same sunlit plaster
    // above the rope.
    wordmarkX: 1548,
    slots: [
      { x: 1249, tilt: -0.9 },
      { x: 1804, tilt: 0.6 },
      { x: 2360, tilt: -0.4 },
      { x: 2915, tilt: 0.8 },
    ],
  },
  "snowy-chapel": {
    top: 100,
    left: 778,
    // The cross from its top to its foot, 30 px to spare either way (measured in the board picture,
    // 2026-12-12): what is above and below it may leave a screen a little wider than the board.
    crossSpan: { y: 160, height: 970 },
    // Four places and larger photos (D146): a strip of 212 × 636 (160 × 480 with five places) and a
    // polaroid up to 445 wide, down to just above the lanterns.
    wideMax: 445,
    strip: { width: 212, height: 636, drop: 20 },
    // The board shows 100 px more of the garland above: the theme's own point (the sky over the
    // chapel) is behind its branches there. The clear sky between the two garlands instead, in the
    // middle of the board (2026-12-12, a user decision over D142).
    wordmarkX: 1548,
    wordmarkY: 160,
    // The photos hang in the middle of the board (D143, 2026-12-12, a user decision: "예배당을
    // 가려도 되니까"): the four places (806 to 2246 board px, 480 apart, D146) have their middle 22 px
    // left of the board's, which keeps the last one's full swing 5 px short of the cross, so the
    // chapel and its small cross may be behind the photos (`uncover`: the theme's second protected
    // region). The wooden cross (the first) stays clear at full swing.
    uncover: [1],
    slots: [
      { x: 1570, tilt: -0.8 },
      { x: 2046, tilt: 0.7 },
      { x: 2522, tilt: -0.5 },
      { x: 2998, tilt: 0.6 },
    ],
  },
  "star-of-peace": {
    top: 60,
    left: 778,
    // The cross from its top to its foot, 30 px to spare either way (measured in the board picture,
    // 2026-12-12): what is above and below it may leave a screen a little wider than the board.
    crossSpan: { y: 300, height: 830 },
    // Larger on the board (D138): 190 × 570 is 44 % of its height (170 × 510 was 40 %).
    // More room between the photos (D140, a user request). The four places already ran from the
    // board's left edge to the cross, so the room comes from the widest photo: 420 (440 before,
    // still wider than the theme's own 419), and the 20 px that frees at each end go to the
    // places. 208 px between two wide photos (180 before), 229 between two pairs of strips (221).
    // The strip keeps its size: a narrower one would give D138 back.
    // Two strips sharing a place are 40 px apart (D141; 19 before): a pair is then exactly as wide
    // as the widest photo (190 + 40 + 190 = 420), so it reaches no further than before and pairs
    // and wide photos keep the same 208 px between places.
    strip: { width: 190, height: 570, drop: 16, pairGap: 40 },
    wideMax: 420,
    // The setting sun (centre 1899, 922), seen between the third and the fourth place.
    keepClear: [{ x: 1840, y: 880, width: 115, height: 90 }],
    slots: [
      { x: 1083, tilt: -0.5 },
      { x: 1706, tilt: 0.4 },
      { x: 2329, tilt: -0.3 },
      { x: 2952, tilt: 0.5 },
    ],
  },
  bethlehem: {
    top: 100,
    left: 778,
    // The cross from its top to its foot, 30 px to spare either way (measured in the board picture,
    // 2026-12-12): what is above and below it may leave a screen a little wider than the board.
    crossSpan: { y: 210, height: 930 },
    // Larger on the board (D138): 174 × 522 is 40 % of its height (150 × 450 was 35 %). The four
    // places moved right, off the high end of the village (first place 324 → 790 board px), so the
    // photos sit in the middle of the board between village and cross.
    // Spread as far as those two allow (D139, a user request: more room between the photos): the
    // widest photo of the first place ends at the village's high end (board x 588), the fourth
    // place's swing ends 5 px short of the cross. A strip 6 px shorter and a widest photo of 400
    // (410 before) pay for it: 86 px between two wide photos (45 before).
    strip: { width: 174, height: 522, drop: 16 },
    wideMax: 400,
    // The village's skyline in steps (its highest point under each run of columns, cypress tops
    // included) and the manger's roof, read off the board picture column by column.
    keepClear: [
      { x: 0, y: 865, width: 580, height: 315 },
      { x: 580, y: 945, width: 80, height: 235 },
      { x: 660, y: 971, width: 200, height: 209 },
      { x: 860, y: 997, width: 560, height: 183 },
      { x: 2020, y: 943, width: 300, height: 110 },
    ],
    slots: [
      { x: 1554, tilt: -0.5 },
      { x: 2036, tilt: 0.4 },
      { x: 2518, tilt: -0.3 },
      { x: 3000, tilt: 0.5 },
    ],
  },
};

/**
 * The 32:9 pictures as a 2.4:1 board shows them: the same picture, with the logo at `wordmarkX`
 * (the picture's own px), which is the middle of the part a board shows (2026-12-05, a user
 * request: the logo in the middle where it sits well). The planner takes this look only where it
 * fits better; a 32:9 screen keeps the theme's own place.
 */
const LED_LOOKS: Record<
  string,
  { wordmarkX: number; strip?: WallTheme["scene"]["strip"]; wideMax?: number }
> = {
  // Four-cut strips larger on the board (D144, 2026-12-12, a user request: "네컷사진들이 너무
  // 작게"): each strip runs down to the top edge of the sill (or, on winter sea, the stones), not
  // to the rocks, and `wideMax` is a pair's width, so two strips sharing a place grow with them
  // (and the widest photo with them). The places are 560 to 660 px apart, so neighbours keep at
  // least 140 px.
  // Carved in the sill under the middle of the photos.
  "sunset-window": {
    wordmarkX: 2096,
    // Only to 564 here: the logo is carved in the sill right under the two middle photos.
    strip: { width: 188, height: 564, drop: 20 },
  },
  // Painted on the plaster under the middle of the photos.
  "pastel-coast": {
    wordmarkX: 1996,
    strip: { width: 196, height: 588, drop: 20 },
    wideMax: 412,
  },
  // The paper tag, from under the right-hand poinsettia to under the middle one.
  "festive-lights": {
    wordmarkX: 1836,
    strip: { width: 172, height: 516, drop: 12 },
  },
  // Along the same garland, from its left end to its middle.
  "winter-sea": {
    wordmarkX: 1866,
    strip: { width: 218, height: 654, drop: 20 },
    wideMax: 458,
  },
};

/**
 * The 16:9 photograph (waterfall-sanctuary) on a 2.4:1 board: the photograph at the board's width
 * (3096 / 1672) is 1742 lines tall, so a board shows 1290 of them, from line `boardTop` (74), where
 * the 32:9 picture (3840 / 1672) starts at line `top` (413). Nothing is lost at the sides; the
 * board shows the whole height of the windows and the stage. Keep both equal to the script's.
 */
const PHOTO_BOARD_CUTS: Record<
  string,
  Pick<Recut, "slots" | "wideMax" | "strip" | "wordmarkX" | "wordmarkY"> & {
    top: number;
    boardTop: number;
  }
> = {
  "waterfall-sanctuary": {
    top: 413,
    boardTop: 74,
    // Larger on the board, as on the other board cuts (D138): 180 × 540 is 42 % of its height.
    strip: { width: 180, height: 540, drop: 16 },
    wideMax: 360,
    // Two on each side of the cross, the outer ones in the middle of the side windows (board px
    // 560, 1030, 2066, 2536).
    slots: [
      { x: 695, tilt: -0.7 },
      { x: 1278, tilt: 0.5 },
      { x: 2563, tilt: -0.4 },
      { x: 3146, tilt: 0.6 },
    ],
    // The middle of the board, on the glass over the trees above the stone wall.
    wordmarkX: 1548,
    wordmarkY: 214,
  },
};

export const WALL_THEMES: readonly WallTheme[] = BASE_THEMES.map((theme) => {
  const photo = PHOTO_BOARD_CUTS[theme.id];
  if (photo) {
    const { top, boardTop, ...rest } = photo;
    const scale = BOARD.width / CANVAS.width;
    const board = recutTheme(theme, {
      ...BOARD,
      ...rest,
      scale,
      left: 0,
      top: top - boardTop / scale,
      background: `/wall/themes/${theme.id}.board.jpg`,
      background2x: `/wall/themes/${theme.id}.board@2x.jpg`,
    });
    return { ...theme, variants: [board] };
  }
  const cut = BOARD_CUTS[theme.id];
  if (cut) {
    const board = recutTheme(theme, {
      ...BOARD,
      ...cut,
      scale: BOARD_SCALE,
      background: `/wall/themes/${theme.id}.board.jpg`,
      background2x: `/wall/themes/${theme.id}.board@2x.jpg`,
    });
    return { ...theme, variants: [board] };
  }
  const led = LED_LOOKS[theme.id];
  if (!led) return theme;
  const look = recutTheme(theme, {
    ...CANVAS,
    scale: 1,
    left: 0,
    top: 0,
    background: theme.background,
    background2x: theme.background2x,
    wordmarkX: led.wordmarkX,
    ...(led.strip ? { strip: led.strip } : {}),
    ...(led.wideMax ? { wideMax: led.wideMax } : {}),
  });
  return { ...theme, variants: [{ ...look, liteSlots: theme.liteSlots }] };
});

/**
 * The theme a wall shows before staff choose one. Picked by Claude on 2026-11-13 from the eight
 * Figma candidates (the Figma "최종 확인용 캔버스" is still empty): the plain plaster wall is
 * named after the brand line 평화의 벽 and is the calmest backdrop for photos. The user confirms
 * or changes it in /admin → 설정 → 미디어월 배경.
 */
export const DEFAULT_WALL_THEME = "peace-wall";

export function getWallTheme(id: string | null | undefined): WallTheme {
  return (
    WALL_THEMES.find((t) => t.id === id) ?? WALL_THEMES.find((t) => t.id === DEFAULT_WALL_THEME)!
  );
}

/** The look of a wall nobody has configured: the default theme, no rotation. */
export function defaultWallLook(): WallLook {
  return {
    theme: DEFAULT_WALL_THEME,
    rotate: false,
    rotateMinutes: ROTATE_MINUTES.default,
    rotation: [],
    showSeconds: SHOW_SECONDS.default,
    priority: { ...DEFAULT_PRIORITY },
    maxAgeDays: MAX_AGE_DAYS.default,
    entrance: defaultEntrance(),
  };
}
