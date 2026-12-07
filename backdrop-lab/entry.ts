import "./lab.css";
import { checkerboard, compositeOver, planeToRgba } from "@/lib/backdrop-lab/composite";
import {
  LAB_BACKDROP_IDS,
  LAB_SLOTS,
  MODELS,
  PROFILES,
  PLACEMENT,
  REFINE_MODES,
  type BackdropFormat,
  type CleanupMode,
  type FringeMode,
  type ProfileId,
  type RefineMode,
} from "@/lib/backdrop-lab/config";
import { slotRect, toCapture, upsamplePlane } from "@/lib/backdrop-lab/coords";
import { buildExport, runsCsv, type MarkerRow } from "@/lib/backdrop-lab/export";
import { FAULTS, isFault, withFault, type Fault } from "@/lib/backdrop-lab/faults";
import {
  PHOTO_MARKERS,
  SCENES,
  buildScene,
  drawMarker,
  markerShareInRect,
  placeMarkers,
  readMarker,
  type Marker,
  type MarkerReading,
} from "@/lib/backdrop-lab/fixtures";
import type { Placement } from "@/lib/backdrop-lab/placement";
import { thresholdView } from "@/lib/backdrop-lab/refine";
import {
  DeliveryError,
  LabController,
  type AdapterId,
  type RenderResult,
} from "@/lib/backdrop-lab/session";
import { randomId, sha256Hex } from "@/lib/backdrop-lab/sha";
import { syntheticAdapter, type KnownTruth } from "@/lib/backdrop-lab/synthetic";
import {
  LabError,
  asLabError,
  type CaptureFrame,
  type FitMode,
  type MatteAdapter,
  type Rgba,
} from "@/lib/backdrop-lab/types";
import { mediaPipeAdapter, modnetHostAdapter, type MediaPipeRuntime } from "./adapters";
import {
  decodeBytes,
  encodeJpeg,
  jsHeapUsed,
  probeCapabilities,
  watchResponsiveness,
} from "./browser";
import { LabHost } from "./host";

/**
 * /backdrop-lab: two matting candidates on the same test picture, side by side, down to the
 * bytes of the JPEG. Plain DOM, compiled for Safari 15. A research tool: nothing here is the
 * booth, and nothing here reaches the booth's uploads, QR, wall or hub. Pictures live in this
 * page's memory and go nowhere except, for MODNet, to the lab host on this machine.
 *
 * Who owns what, and when it is let go:
 *   captures, mattes, alphas, outputs  the LabController; on session reset
 *   decoded backdrop plates (≤ 2)      LabHost; on session reset
 *   pane canvases and slot canvases    their pane; when the pane is redrawn, removed or reset
 *   blob URLs (final JPEG, thumbnails) `urls`; revoked when replaced and on reset / purge
 *   MediaPipe segmenter + its canvas   the adapter; on "전체 비우기" and when the runtime changes
 *   Workers                            none are created
 */

const root = document.getElementById("backdrop-lab")!;
const hostBase =
  document.querySelector<HTMLMetaElement>('meta[name="backdrop-lab-host"]')?.content || null;
const params = new URLSearchParams(window.location.search);

const ADAPTERS: { id: AdapterId; label: string; note: string }[] = [
  {
    id: "modnet",
    label: "MODNet",
    note: "품질 기준선 · matte estimate · 672×512 · Lab 호스트 CPU",
  },
  {
    id: "selfie",
    label: "MediaPipe Selfie",
    note: "경량 후보 · person confidence · 256×144 · 이 브라우저",
  },
  { id: "synthetic", label: "그린 정답(GT)", note: "합성 장면 전용 · 모델 아님" },
  { id: "synthetic-residual", label: "GT + 잔상 0.12", note: "합성 장면 전용 · 진단 검증용 오답" },
];
const VIEWS = [
  ["source", "원본"],
  ["raw", "원시 모델 출력"],
  ["binary", "이진 보기(진단)"],
  ["alpha", "보정 alpha"],
  ["cutout", "투명 전경"],
  ["final", "최종 JPEG"],
  ["all", "여섯 단계 한 장"],
] as const;
type ViewId = (typeof VIEWS)[number][0];

const labHost = new LabHost(hostBase);
const responsiveness = watchResponsiveness();
const urls = new Set<string>();
const track = (url: string) => (urls.add(url), url);
const drop = (url: string | null | undefined) => {
  if (!url) return;
  URL.revokeObjectURL(url);
  urls.delete(url);
};

let fault: Fault = isFault(params.get("fault")) ? (params.get("fault") as Fault) : "none";
let mpRuntime: MediaPipeRuntime = "nosimd";
const truths = new Map<string, KnownTruth>();
/** Lets a test hold the drawn-truth adapter's answer back, to play "the late result". */
let held: { wait: Promise<void>; release(): void } | null = null;

const mediaPipe = mediaPipeAdapter(
  () => labHost.base,
  () => mpRuntime,
);
const modnet = modnetHostAdapter(() => labHost.base);
const holdable = (inner: MatteAdapter): MatteAdapter => ({
  modelId: inner.modelId,
  cancel: inner.cancel,
  init: (signal) => inner.init(signal),
  async segment(frame, signal) {
    const gate = held;
    const envelope = await inner.segment(frame, signal);
    if (gate) await gate.wait;
    return envelope;
  },
  dispose: () => inner.dispose(),
});
const faulty = (adapter: MatteAdapter) => withFault(adapter, () => fault);

const controller = new LabController({
  adapters: {
    modnet: faulty(modnet),
    selfie: faulty(mediaPipe),
    synthetic: faulty(holdable(syntheticAdapter((id) => truths.get(id)))),
    "synthetic-residual": faulty(syntheticAdapter((id) => truths.get(id), 0.12)),
  },
  loadBackdrop: (id, profile, format) => labHost.plate(id, profile, format),
  encodeJpeg,
  sha256: (bytes) => sha256Hex(bytes),
  now: () => performance.now(),
  wallClock: () => Date.now(),
  newId: randomId,
  pause: () => new Promise((resolve) => window.setTimeout(resolve, 0)),
});

interface Current {
  frame: CaptureFrame;
  label: string;
  /** True for the lab's own fixtures; false for a file somebody chose. */
  fixture: boolean;
  markers: Marker[];
}
interface Pane {
  key: string;
  adapterId: AdapterId;
  refine: RefineMode;
  el: HTMLElement;
  result: RenderResult | null;
  final: Rgba | null;
  finalUrl: string | null;
  readings: MarkerReading[];
  mockId: string | null;
  failedJobId: string | null;
  jobId: string | null;
}

let current: Current | null = null;
let panes: Pane[] = [];
let view: ViewId = "final";
let zoom: "fit" | "full" = "fit";
let backdropId: string = LAB_BACKDROP_IDS[0];
let capabilities: Record<string, string | number | boolean | null> = {};
const markerRows: MarkerRow[] = [];
/** Bumped by every reset: work that began before it must not touch the page after it. */
let epoch = 0;

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string,
) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};
const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
const short = (id: string) => id.replace(/^([a-z]+)_([0-9a-f]{8}).*$/, "$1_$2");
const ms = (v: number | undefined) =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)} ms` : "–";

root.innerHTML = `
<header class="bl-head">
  <h1>BACKDROP LAB <span class="bl-tag">PROVISIONAL</span></h1>
  <p>가상 배경 후보 두 모델을 같은 테스트 이미지로 비교하는 연구 도구예요. 운영 키오스크와 연결되어 있지 않고, 사진은 이 화면의 메모리에만 있어요 (MODNet은 이 컴퓨터의 Lab 호스트로만 보냅니다).</p>
  <div class="bl-row">
    <span data-testid="bl-session" id="bl-session"></span>
    <button type="button" id="bl-reset" data-testid="bl-reset">세션 리셋</button>
    <button type="button" id="bl-purge" data-testid="bl-purge">전체 비우기(엔진 포함)</button>
  </div>
</header>

<section class="bl-panel" aria-label="환경">
  <h2>환경 · 엔진</h2>
  <label class="bl-field">기기 메모(내보내기에 들어감) <input id="bl-device" data-testid="bl-device" type="text" maxlength="80" placeholder="예: iPad mini 4 · iPadOS 15.8.3 · Safari"></label>
  <div id="bl-host" data-testid="bl-host" class="bl-note"></div>
  <table class="bl-table" id="bl-engines" data-testid="bl-engines"></table>
  <div class="bl-row">
    <label>MediaPipe 런타임
      <select id="bl-runtime" data-testid="bl-runtime">
        <option value="nosimd">비-SIMD (부스와 같은 파일 · Safari 15 기본)</option>
        <option value="simd">SIMD (데스크톱 비교용 · Lab 호스트 제공)</option>
      </select></label>
    <label>실패 모의
      <select id="bl-fault" data-testid="bl-fault">${FAULTS.map((f) => `<option value="${f}">${f}</option>`).join("")}</select></label>
    <label><input type="checkbox" id="bl-nowebp" data-testid="bl-nowebp"> WebP 디코드 실패 모의(JPEG 폴백)</label>
  </div>
  <details><summary>브라우저 기능 점검</summary><table class="bl-table" id="bl-caps" data-testid="bl-caps"></table></details>
</section>

<section class="bl-panel" aria-label="입력">
  <h2>입력</h2>
  <div class="bl-row">
    <label>테스트 픽스처 <select id="bl-fixture" data-testid="bl-fixture"></select></label>
    <label>프로파일
      <select id="bl-profile" data-testid="bl-profile">
        <option value="legacy">${PROFILES.legacy.label}</option>
        <option value="standard">${PROFILES.standard.label}</option>
      </select></label>
    <label>맞춤
      <select id="bl-fit" data-testid="bl-fit">
        <option value="auto">자동(합성=cover, 공개 사진=pad)</option>
        <option value="cover">cover (부스 카메라와 같음)</option>
        <option value="pad">pad (연구 실험과 같음)</option>
      </select></label>
    <label><input type="checkbox" id="bl-mirror" data-testid="bl-mirror"> 좌우 반전(부스 촬영과 같게)</label>
    <button type="button" id="bl-load" data-testid="bl-load" class="bl-primary">불러오기</button>
  </div>
  <div class="bl-row">
    <label>허용된 테스트 파일 가져오기(JPEG · PNG · WebP) <input type="file" id="bl-file" data-testid="bl-file" accept="image/jpeg,image/png,image/webp"></label>
  </div>
  <div id="bl-capture" data-testid="bl-capture" class="bl-note">아직 입력이 없어요.</div>
</section>

<section class="bl-panel" aria-label="실행">
  <h2>실행</h2>
  <div class="bl-row" id="bl-models"></div>
  <div class="bl-row">
    <label>경계 보정
      <select id="bl-refine" data-testid="bl-refine">
        <option value="guided">guided (연구 기준선)</option>
        <option value="raw">raw (모델 출력 그대로)</option>
        <option value="edge">edge (경계 인식 업샘플)</option>
        <option value="all">세 가지 모두 나란히</option>
      </select></label>
    <label>배경 형식
      <select id="bl-format" data-testid="bl-format">
        <option value="webp">WebP</option>
        <option value="jpeg">JPEG 폴백</option>
      </select></label>
    <label><input type="checkbox" id="bl-islands" data-testid="bl-islands">
      떨어진 조각 지우기 (크기·위치만 봄 · 멀리 떨어진 작은 사람도 지워질 수 있음)</label>
    <label><input type="checkbox" id="bl-fringe" data-testid="bl-fringe">
      경계 번짐 줄이기 (옛 배경이 비친 경계를 사진 색으로 다시 계산 · 추정값임)</label>
    <button type="button" id="bl-run" data-testid="bl-run" class="bl-primary">실행</button>
    <button type="button" id="bl-portrait" data-testid="bl-portrait" aria-describedby="bl-portrait-description">인물 합성 1장</button>
    <button type="button" id="bl-cancel" data-testid="bl-cancel">취소</button>
    <span id="bl-progress" data-testid="bl-progress" role="status"></span>
  </div>
  <p class="bl-note" id="bl-portrait-description">‘인물 합성 1장’은 로컬 호스트의 MODNet만 선택하고 guided와 경계 번짐 줄이기를 켭니다. 배경 배치와 조각 지우기는 선택한 대로 유지해요.</p>
  <fieldset id="bl-composition">
    <legend>배경 배치</legend>
    <div class="bl-row">
      <select id="bl-placement" aria-label="배경 배치" data-testid="bl-placement">
        <option value="original">원래 구도</option>
        <option value="auto">인물에 맞춰 자동 배치</option>
        <option value="manual">직접 조절</option>
      </select>
      <span class="bl-note" id="bl-placement-note">인물과 배경을 원래 위치에 둡니다.</span>
    </div>
    <div id="bl-manual" hidden>
      <div class="bl-row">
        <label>확대 <input type="range" id="bl-scale" min="100" max="${PLACEMENT.manualMax}" value="110"><output for="bl-scale">110%</output></label>
        <label>좌우 구도 <input type="range" id="bl-x" min="0" max="100" value="50"><output for="bl-x">50%</output></label>
        <label>상하 구도 <input type="range" id="bl-y" min="0" max="100" value="50"><output for="bl-y">50%</output></label>
        <label><input type="checkbox" id="bl-flip"> 배경만 좌우 반전</label>
      </div>
    </div>
  </fieldset>
  <div id="bl-backdrops" data-testid="bl-backdrops" class="bl-backdrops"></div>
</section>

<section class="bl-panel" aria-label="결과">
  <h2>결과</h2>
  <div class="bl-row" id="bl-views" role="tablist"></div>
  <div class="bl-row">
    <label><input type="radio" name="bl-zoom" value="fit" checked> 화면에 맞춤</label>
    <label><input type="radio" name="bl-zoom" value="full" data-testid="bl-zoom-full"> 100% (이미지 1픽셀 = 화면 1픽셀)</label>
    <label><input type="checkbox" id="bl-slots" data-testid="bl-slots" checked> 실제 슬롯 크롭</label>
  </div>
  <div id="bl-panes" data-testid="bl-panes" class="bl-panes"></div>
</section>

<section class="bl-panel" aria-label="내보내기">
  <h2>내보내기 · 모의 전달</h2>
  <div class="bl-row">
    <button type="button" id="bl-json" data-testid="bl-json">지표 JSON</button>
    <button type="button" id="bl-csv" data-testid="bl-csv">지표 CSV</button>
    <span class="bl-note">환경 · 시간 · 오류 · 설정만 들어가요. 사진과 마스크는 들어가지 않아요.</span>
  </div>
  <div id="bl-memory" data-testid="bl-memory" class="bl-note"></div>
  <div id="bl-delivery" data-testid="bl-delivery" class="bl-note"></div>
</section>`;

// ── small renderers ──────────────────────────────────────────────────────────────────────────

function paintSession() {
  $("#bl-session").textContent =
    `세션 ${short(controller.sessionId)} · generation ${controller.generation}`;
}

function paintMemory() {
  const held = controller.heldBytes();
  const mb = (v: number) => `${(v / 1048576).toFixed(1)} MB`;
  const heap = jsHeapUsed();
  const r = responsiveness.read();
  $("#bl-memory").textContent =
    `이 세션이 쥔 버퍼: 캡처 ${mb(held.captures ?? 0)} · 매트 ${mb(held.mattes ?? 0)} · alpha ${mb(held.alphas ?? 0)} · 출력 ${mb(held.outputs ?? 0)} · 모의 링크 ${mb(held.mockLinks ?? 0)} · blob URL ${urls.size}개` +
    ` · 페이지 JS 힙 ${heap === null ? "측정 불가(이 브라우저)" : mb(heap)} · 가장 길게 멈춘 시간 ${r.longestBlockMs} ms`;
}

function paintHost() {
  const el = $("#bl-host");
  const health = labHost.health;
  if (!labHost.base)
    el.textContent =
      "Lab 호스트 주소가 설정되지 않았어요. 배경 · 공개 사진 · 두 모델 모두 쓸 수 없고, 합성 장면과 그린 정답만 됩니다.";
  else if (!health)
    el.textContent = `Lab 호스트(${labHost.base})에 닿지 않아요. scripts/backdrop-lab-host.mjs 를 켜 주세요. 합성 장면과 그린 정답은 배경 없이는 실행되지 않습니다.`;
  else {
    el.textContent =
      `Lab 호스트 ${labHost.base} · 배경 매니페스트 ${health.manifest ? "있음" : "없음"} · 공개 사진 ${health.fixtures.length}장 · ` +
      `MODNet ${health.modnet.state}${health.modnet.reason ? `(${health.modnet.reason})` : ""}` +
      (health.problems.length ? ` · 알림: ${health.problems.join(" / ")}` : "");
  }
  const table = $<HTMLTableElement>("#bl-engines");
  table.innerHTML =
    "<tr><th>후보</th><th>상태</th><th>런타임 · 백엔드</th><th>가중치 SHA-256</th><th>출력</th></tr>";
  const row = (name: string, state: string, backend: string, shaText: string, kind: string) => {
    const tr = h("tr");
    for (const text of [name, state, backend, shaText, kind]) tr.append(h("td", {}, text));
    table.append(tr);
  };
  row(
    MODELS.modnet.label,
    !health
      ? "사용 불가(호스트 없음)"
      : health.modnet.state === "unavailable"
        ? `사용 불가(${health.modnet.reason})`
        : health.modnet.state === "ready"
          ? "준비됨"
          : "첫 실행 때 초기화",
    modnet.describe(),
    MODELS.modnet.weightsSha256,
    "matte estimate · 672×512 NCHW · RGB [-1,1]",
  );
  row(
    MODELS.selfie.label,
    !health
      ? "사용 불가(호스트 없음)"
      : !health.selfieWeights
        ? "사용 불가(가중치 없음)"
        : mpRuntime === "simd" && !health.simdRuntime
          ? "사용 불가(SIMD 런타임 없음)"
          : "첫 실행 때 초기화",
    mediaPipe.describe(),
    MODELS.selfie.weightsSha256,
    "person confidence · 256×144 · 마스크 1개(연구 확인) → 실제 개수는 실행 결과에 표시",
  );
}

function paintCaps() {
  const table = $<HTMLTableElement>("#bl-caps");
  table.innerHTML = "";
  for (const [k, v] of Object.entries(capabilities)) {
    const tr = h("tr");
    tr.append(h("th", {}, k), h("td", {}, String(v)));
    table.append(tr);
  }
}

function paintFixtures() {
  const select = $<HTMLSelectElement>("#bl-fixture");
  select.innerHTML = "";
  const group = (label: string) => {
    const g = h("optgroup", { label });
    select.append(g);
    return g;
  };
  const drawn = group("합성 장면(정답 alpha 있음)");
  for (const scene of SCENES)
    drawn.append(h("option", { value: `scene:${scene.id}` }, scene.label));
  const photos = group("공개 테스트 사진(NASA · 정답 없음)");
  for (const f of labHost.health?.fixtures ?? []) {
    photos.append(h("option", { value: `photo:${f.id}:native` }, `${f.id} · 원본 그대로`));
    if (PHOTO_MARKERS[f.id]) {
      photos.append(h("option", { value: `photo:${f.id}:background` }, `${f.id} · 배경 마커 추가`));
      photos.append(
        h(
          "option",
          { value: `photo:${f.id}:prop` },
          `${f.id} · 같은 마커를 사람이 든 소품으로(대조군)`,
        ),
      );
    }
  }
  if (!photos.children.length)
    photos.append(h("option", { disabled: "" }, "Lab 호스트에 공개 사진이 없어요"));
}

function paintCapture() {
  const el = $("#bl-capture");
  if (!current) {
    el.textContent = "아직 입력이 없어요.";
    return;
  }
  const f = current.frame;
  el.textContent =
    `${current.label} · capture ${short(f.captureId)} · ${f.width}×${f.height} (${f.profile}) · 맞춤 ${f.fit} · 반전 ${f.mirrored ? "예" : "아니요"} · ` +
    `EXIF 방향 ${f.orientation}${f.orientation === 1 ? "" : ` (세운 쪽: ${f.orientedBy === "browser" ? "브라우저" : "Lab"} · 한 번만)`} · ` +
    `원본 SHA ${f.sourceSha256.slice(0, 12)}… · 마커 ${current.markers.length}개`;
  el.dataset.captureId = f.captureId;
  el.dataset.orientedBy = f.orientedBy;
}

async function paintBackdrops() {
  const box = $("#bl-backdrops");
  for (const img of box.querySelectorAll("img")) drop(img.src);
  box.innerHTML = "";
  const mine = epoch;
  for (const entry of labHost.entries.filter((e) =>
    (LAB_BACKDROP_IDS as readonly string[]).includes(e.id),
  )) {
    const button = h("button", {
      type: "button",
      "data-backdrop": entry.id,
      "data-testid": `bl-backdrop-${entry.id}`,
      "aria-pressed": String(entry.id === backdropId),
    });
    button.append(
      h("span", {}, `${entry.id} ${entry.displayName}`),
      h("small", {}, entry.releaseStatus),
    );
    box.append(button);
    // Thumbnails first; the full plate is decoded only for the backdrop an experiment uses.
    void labHost.thumbnail(entry).then(
      ({ url, fallback }) => {
        if (mine !== epoch || !button.isConnected) return URL.revokeObjectURL(url);
        const img = h("img", { alt: "", width: "100", height: "75" });
        img.src = track(url);
        button.prepend(img);
        if (fallback) button.append(h("small", {}, "JPEG 폴백 썸네일"));
      },
      () => button.append(h("small", {}, "썸네일 실패")),
    );
    button.addEventListener("click", () => {
      backdropId = entry.id;
      for (const b of box.querySelectorAll("button"))
        b.setAttribute("aria-pressed", String(b === button));
      void rerenderAll();
    });
  }
}

// ── input ────────────────────────────────────────────────────────────────────────────────────

const profileNow = () => $<HTMLSelectElement>("#bl-profile").value as ProfileId;
const formatNow = () => $<HTMLSelectElement>("#bl-format").value as BackdropFormat;
const placementNow = (): Placement => {
  const mode = $<HTMLSelectElement>("#bl-placement").value;
  if (mode !== "manual") return { mode: mode === "auto" ? "auto" : "original" };
  const fraction = (id: string) => $<HTMLInputElement>(id).valueAsNumber / 100;
  return {
    mode,
    zoom: fraction("#bl-scale"),
    x: fraction("#bl-x"),
    y: fraction("#bl-y"),
    flip: $<HTMLInputElement>("#bl-flip").checked,
  };
};
const fringeNow = (): FringeMode =>
  $<HTMLInputElement>("#bl-fringe").checked ? "estimate" : "off";
const cleanupNow = (): CleanupMode =>
  $<HTMLInputElement>("#bl-islands").checked ? "islands" : "off";

function setCapture(
  image: Rgba,
  meta: Omit<CaptureFrame, keyof Rgba | "captureId" | "profile">,
  label: string,
  fixture: boolean,
  markers: Marker[],
  truth?: KnownTruth,
) {
  clearPanes();
  const frame: CaptureFrame = {
    ...image,
    ...meta,
    captureId: randomId("capture"),
    profile: profileNow(),
  };
  controller.addCapture(frame);
  if (truth) truths.set(frame.captureId, truth);
  current = { frame, label, fixture, markers };
  paintCapture();
  paintMemory();
}

async function loadFixture(): Promise<void> {
  const value = $<HTMLSelectElement>("#bl-fixture").value;
  const profile = PROFILES[profileNow()];
  const mirror = $<HTMLInputElement>("#bl-mirror").checked;
  const fitChoice = $<HTMLSelectElement>("#bl-fit").value;
  if (value.startsWith("scene:")) {
    const spec = SCENES.find((s) => `scene:${s.id}` === value)!;
    const scene = buildScene(spec, profile.width, profile.height);
    // A drawn scene is already a capture; only the mirror applies, to picture, truth and places alike.
    const source = mirror
      ? toCapture(scene.source, profile.width, profile.height, "cover", true)
      : scene.source;
    const alpha = mirror
      ? mirrorPlane(scene.alpha.data, profile.width, profile.height)
      : scene.alpha.data;
    const markers = scene.markers.map((m) =>
      mirror ? { ...m, x: profile.width - m.x - m.width } : m,
    );
    const sha = await sha256Hex(new Uint8Array(source.data.buffer));
    setCapture(
      source,
      {
        sourceId: spec.id,
        sourceSha256: sha,
        orientation: 1,
        orientedBy: "none",
        mirrored: mirror,
        fit: "cover",
      },
      `합성 장면 ${spec.id}`,
      true,
      markers,
      { alpha: { width: profile.width, height: profile.height, data: alpha }, markers },
    );
    return;
  }
  const [, id, set] = value.split(":") as [string, string, "native" | "background" | "prop"];
  const info = labHost.health?.fixtures.find((f) => f.id === id);
  if (!info) throw new LabError("asset", "fixture");
  const bytes = await labHost.fixture(info.file, info.sha256);
  const decoded = await decodeBytes(bytes);
  const fit: FitMode = fitChoice === "cover" ? "cover" : "pad";
  const image = toCapture(decoded.image, profile.width, profile.height, fit, mirror);
  const sets = PHOTO_MARKERS[id];
  // The places were chosen on the letterboxed plate; on a cover crop they would be elsewhere.
  const placed =
    sets && fit === "pad"
      ? placeMarkers(
          [...sets.native, ...(set === "native" ? [] : sets[set])],
          profile.width,
          profile.height,
          mirror,
        )
      : [];
  for (const m of placed) if (m.draw) drawMarker(image, m);
  setCapture(
    image,
    {
      sourceId: `photo:${id}:${fit}:${set}`,
      sourceSha256: info.sha256,
      orientation: decoded.header.orientation,
      orientedBy: decoded.orientedBy,
      mirrored: mirror,
      fit,
    },
    `공개 사진 ${id} (${info.credit}) · ${set}`,
    true,
    placed,
  );
}

function mirrorPlane(data: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) out[y * width + x] = data[y * width + width - 1 - x]!;
  return out;
}

async function importFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoded = await decodeBytes(bytes);
  const profile = PROFILES[profileNow()];
  const fitChoice = $<HTMLSelectElement>("#bl-fit").value;
  const fit: FitMode = fitChoice === "pad" ? "pad" : "cover";
  const mirror = $<HTMLInputElement>("#bl-mirror").checked;
  const image = toCapture(decoded.image, profile.width, profile.height, fit, mirror);
  // The file's name is not kept anywhere: it may be a person's name.
  setCapture(
    image,
    {
      sourceId: "import",
      sourceSha256: await sha256Hex(bytes),
      orientation: decoded.header.orientation,
      orientedBy: decoded.orientedBy,
      mirrored: mirror,
      fit,
    },
    `가져온 파일(${decoded.header.kind.toUpperCase()} ${decoded.header.width}×${decoded.header.height})`,
    false,
    [],
  );
}

// ── panes ────────────────────────────────────────────────────────────────────────────────────

function freeCanvases(el: Element) {
  for (const canvas of el.querySelectorAll("canvas")) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function clearPanes() {
  for (const pane of panes) {
    drop(pane.finalUrl);
    freeCanvases(pane.el);
    pane.el.remove();
  }
  panes = [];
}

function selectedAdapters(): AdapterId[] {
  return ADAPTERS.filter((a) => $<HTMLInputElement>(`#bl-model-${a.id}`).checked).map((a) => a.id);
}

function ensurePanes(): Pane[] {
  const refineChoice = $<HTMLSelectElement>("#bl-refine").value;
  const refines: RefineMode[] =
    refineChoice === "all" ? [...REFINE_MODES] : [refineChoice as RefineMode];
  const wanted = selectedAdapters().flatMap((adapterId) =>
    refines.map((refine) => ({ adapterId, refine, key: `${adapterId}|${refine}` })),
  );
  for (const pane of [...panes]) {
    if (wanted.some((w) => w.key === pane.key)) continue;
    drop(pane.finalUrl);
    freeCanvases(pane.el);
    pane.el.remove();
    panes = panes.filter((p) => p !== pane);
  }
  for (const w of wanted) {
    if (panes.some((p) => p.key === w.key)) continue;
    const el = h("article", {
      class: "bl-pane",
      "data-testid": `bl-pane-${w.adapterId}-${w.refine}`,
      "data-state": "idle",
    });
    $("#bl-panes").append(el);
    panes.push({
      ...w,
      el,
      result: null,
      final: null,
      finalUrl: null,
      readings: [],
      mockId: null,
      failedJobId: null,
      jobId: null,
    });
  }
  return wanted.map((w) => panes.find((p) => p.key === w.key)!);
}

function show(canvas: HTMLCanvasElement, image: Rgba) {
  canvas.width = image.width;
  canvas.height = image.height;
  canvas
    .getContext("2d")!
    .putImageData(
      new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
      0,
      0,
    );
}

function stageImage(pane: Pane, stage: Exclude<ViewId, "all">): Rgba | null {
  const result = pane.result;
  const frame = current?.frame;
  if (!result || !frame) return null;
  if (stage === "source") return frame;
  if (stage === "raw")
    return planeToRgba(upsamplePlane(result.envelope.mask, frame.width, frame.height));
  if (stage === "binary") return planeToRgba(thresholdView(result.alpha));
  if (stage === "alpha") return planeToRgba(result.alpha);
  if (stage === "cutout")
    return compositeOver(frame, checkerboard(frame.width, frame.height), result.alpha);
  return pane.final;
}

function drawSlots(pane: Pane, box: HTMLElement) {
  freeCanvases(box);
  box.innerHTML = "";
  if (!pane.final || !$<HTMLInputElement>("#bl-slots").checked) return;
  const source = document.createElement("canvas");
  show(source, pane.final);
  for (const slot of LAB_SLOTS) {
    if (slot.key === "native") continue;
    // The slot at the size it has in its frame (필름 흑백/세피아 is listed at 3×).
    const scale = slot.key === "film3-logo" ? 1 / 3 : 1;
    const width = Math.round(slot.width * scale);
    const height = Math.round(slot.height * scale);
    const rect = slotRect(pane.final.width, pane.final.height, slot.width, slot.height);
    const canvas = h("canvas", { "data-slot": slot.key, title: slot.label });
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height);
    const seen = (current?.markers ?? [])
      .filter((m) => m.role === "background" && markerShareInRect(m, rect) > 0.25)
      .map((m) => m.id);
    const figure = h("figure");
    figure.append(
      canvas,
      h(
        "figcaption",
        {},
        `${slot.label}${seen.length ? ` · 배경 마커 자리 보임: ${seen.join(", ")}` : ""}`,
      ),
    );
    box.append(figure);
  }
  source.width = 0;
  source.height = 0;
}

function paintPane(pane: Pane) {
  const { el } = pane;
  const label = ADAPTERS.find((a) => a.id === pane.adapterId)!;
  freeCanvases(el);
  el.innerHTML = "";
  el.append(
    h("h3", {}, `${label.label} · ${pane.refine}`),
    h("p", { class: "bl-note" }, label.note),
  );
  const status = h("p", { class: "bl-status", "data-testid": "bl-pane-status" });
  el.append(status);
  const state = el.dataset.state ?? "idle";
  if (state === "running") status.textContent = "작업 중…";
  else if (state === "failed") {
    status.textContent = `실패: ${el.dataset.error ?? ""} · 출력 없음(원본으로 되돌리지 않아요)`;
    if (pane.failedJobId) {
      const retry = h("button", { type: "button", "data-testid": "bl-retry" }, "재시도(한 번만)");
      retry.addEventListener("click", () => void runPane(pane, pane.failedJobId!));
      el.append(retry);
    }
    // An engine that never answered still holds the one inference slot: nothing else runs
    // until it is shut down. That is on purpose (two models are never run at once).
    if (el.dataset.code === "timeout")
      el.append(
        h(
          "p",
          { class: "bl-note" },
          "엔진이 응답하지 않아요. 아래 버튼으로 종료해야 다음 실행이 시작돼요.",
        ),
      );
    if (
      el.dataset.code === "timeout" ||
      pane.adapterId === "modnet" ||
      pane.adapterId === "selfie"
    ) {
      const stop = h(
        "button",
        { type: "button", "data-testid": "bl-terminate" },
        "엔진 종료 후 슬롯 비우기",
      );
      stop.addEventListener("click", () => {
        controller.terminate(pane.adapterId);
        paintHost();
      });
      el.append(stop);
    }
  } else if (state === "idle") status.textContent = "아직 실행하지 않았어요.";
  const result = pane.result;
  if (!result || state !== "verified") return;

  const t = result.timings;
  const e = result.envelope;
  const m = result.maskReport;
  status.textContent =
    `검증됨 · output ${short(result.output.outputId)} · JPEG ${result.output.bytes.byteLength.toLocaleString()} B · SHA ${result.output.sha256.slice(0, 16)}… · ` +
    `배경 ${result.backdrop.backdropId} ${result.backdrop.format.toUpperCase()} ${result.backdrop.fallback ? "(폴백)" : ""} ${result.backdrop.releaseStatus}`;
  el.dataset.outputSha = result.output.sha256;
  el.dataset.outputId = result.output.outputId;
  el.dataset.fallback = String(result.backdrop.fallback);
  el.dataset.edgeColour = result.edgeColour ? "estimate" : "off";
  el.dataset.islandsRemoved = result.islands ? String(result.islands.removed) : "";
  const facts = h("table", { class: "bl-table" });
  const fact = (k: string, v: string) => {
    const tr = h("tr");
    tr.append(h("th", {}, k), h("td", {}, v));
    facts.append(tr);
  };
  fact(
    "모델 출력",
    `${e.outputKind} · 모델 입력 ${e.modelWidth}×${e.modelHeight} · 받은 마스크 ${e.mask.width}×${e.mask.height} · 마스크 ${e.maskCount}개 중 [${e.maskIndex}]`,
  );
  fact("런타임", `${e.runtime} · ${e.backend}`);
  fact(
    "좌표",
    `stretch · scale ${e.transform.scaleX.toFixed(4)}×${e.transform.scaleY.toFixed(4)} · 패딩 없음 · 반전 없음`,
  );
  fact(
    "시간",
    t.matteFromCache
      ? `매트 재사용(추론 없음) · 보정 ${ms(t.refineMs)} · 합성 ${ms(t.compositeMs)} · JPEG ${ms(t.encodeMs)} · 전체 ${ms(t.totalMs)}`
      : `초기화 ${ms(t.initMs)}${t.firstInference ? " (첫 추론)" : ""} · 전처리 ${ms(t.preprocessMs)} · 추론 ${ms(t.inferMs)} · readback ${ms(t.readbackMs)} · 보정 ${ms(t.refineMs)} · 합성 ${ms(t.compositeMs)} · JPEG ${ms(t.encodeMs)} · 전체 ${ms(t.totalMs)}`,
  );
  fact(
    "마스크 수치",
    `범위 ${m.min.toFixed(3)}–${m.max.toFixed(3)} · 0.5 초과 ${(m.coverage * 100).toFixed(1)}% · 중간값 ${(m.softShare * 100).toFixed(1)}% · 조각 ${m.pieces} · 구멍 ${m.holes}${m.flags.length ? ` · 표시: ${m.flags.join(", ")}` : ""} (수치가 정상이어도 품질은 눈으로 판정)`,
  );
  const f = result.framing;
  const mode = result.job.request.placement?.mode ?? "original";
  el.dataset.placement = mode;
  const pct = (value: number) => Math.round(value * 100) + "%";
  fact(
    "배경 배치",
    [
      mode === "auto" ? "자동" : mode === "manual" ? "직접 조절" : "원래 구도",
      f.zoom === 1 ? "확대 없음" : `확대 ${pct(f.zoom)} · 좌우 ${pct(f.x)} · 상하 ${pct(f.y)}`,
      f.flip ? "배경 좌우 반전" : "반전 없음",
    ].join(" · "),
  );
  const isl = result.islands;
  fact(
    "떨어진 조각",
    isl
      ? `켜짐 · 덩어리 ${isl.found}개 중 ${isl.removed}개 지움 · 지운 면적 ${(isl.removedShare * 100).toFixed(2)}%${isl.removed ? ` · 가장 큰 것이 최대 덩어리의 ${(isl.largestRemovedRatio * 100).toFixed(1)}%` : ""} (지운 것이 사람이 아닌지 눈으로 확인)`
      : "꺼짐 (모델과 경계 보정이 준 그대로)",
  );
  const ec = result.edgeColour;
  fact(
    "경계 색",
    ec
      ? `켜짐 · 경계 픽셀 ${(ec.softShare * 100).toFixed(2)}% · alpha 낮춤 ${(ec.loweredShare * 100).toFixed(2)}% (평균 −${ec.meanDrop.toFixed(2)}) · 색 바꿈 ${(ec.changedShare * 100).toFixed(2)}% · 그대로 둠 ${(ec.leftShare * 100).toFixed(2)}% (추정값임: 머리카락·안경테를 100%로 확인)`
      : "꺼짐 (찍힌 색 그대로)",
  );
  for (const r of pane.readings) {
    fact(
      `마커 ${r.id}`,
      r.verdict === "cannot_tell"
        ? "판정 불가(배경과 색 차이가 부족)"
        : r.role === "background"
          ? `배경 잔류 ${(r.value * 100).toFixed(1)}% → ${r.verdict === "left_behind" ? "남음" : "기준 이내"}`
          : `소품 손실 ${(r.value * 100).toFixed(1)}% → ${r.verdict === "lost" ? "손실" : "보존"}`,
    );
  }
  el.append(facts);

  const stage = h("div", { class: `bl-stage bl-zoom-${zoom}`, "data-testid": "bl-stage" });
  const frame = current!.frame;
  if (view === "final" && pane.finalUrl) {
    // The final view is the encoded file itself, decoded by the browser: what would be delivered.
    const img = h("img", { alt: "최종 JPEG", "data-testid": "bl-final" });
    img.src = pane.finalUrl;
    if (zoom === "full") img.style.width = `${frame.width / window.devicePixelRatio}px`;
    stage.append(img);
  } else {
    const canvas = h("canvas", { "data-testid": "bl-view" });
    if (view === "all") {
      const cols = 3;
      const tw = Math.round(frame.width / 3);
      const th = Math.round(frame.height / 3);
      canvas.width = tw * cols;
      canvas.height = th * 2;
      const ctx = canvas.getContext("2d")!;
      const tile = document.createElement("canvas");
      (["source", "raw", "binary", "alpha", "cutout", "final"] as const).forEach((id, i) => {
        const image = stageImage(pane, id);
        if (!image) return;
        show(tile, image);
        const x = (i % cols) * tw;
        const y = Math.floor(i / cols) * th;
        ctx.drawImage(tile, x, y, tw, th);
        ctx.fillStyle = "rgba(0,0,0,.6)";
        ctx.fillRect(x, y, 150, 20);
        ctx.fillStyle = "#fff";
        ctx.font = "13px sans-serif";
        ctx.fillText(VIEWS.find((v) => v[0] === id)![1], x + 6, y + 14);
      });
      tile.width = 0;
      tile.height = 0;
    } else {
      const image = stageImage(pane, view);
      if (image) show(canvas, image);
    }
    if (zoom === "full") canvas.style.width = `${canvas.width / window.devicePixelRatio}px`;
    stage.append(canvas);
  }
  stage.addEventListener("scroll", () => {
    // The same place in every pane: a hair edge is compared at the same pixels.
    for (const other of root.querySelectorAll<HTMLElement>(".bl-stage")) {
      if (other !== stage) {
        other.scrollLeft = stage.scrollLeft;
        other.scrollTop = stage.scrollTop;
      }
    }
  });
  el.append(stage);

  const slots = h("div", { class: "bl-slotrow", "data-testid": "bl-slotrow" });
  el.append(slots);
  drawSlots(pane, slots);

  const row = h("div", { class: "bl-row" });
  const qr = h("button", { type: "button", "data-testid": "bl-mockqr" }, "모의 QR 발급");
  const out = h(
    "span",
    { class: "bl-note", "data-testid": "bl-mockqr-out" },
    pane.mockId ? `발급됨 ${short(pane.mockId)}` : "",
  );
  qr.addEventListener("click", () => void issueAndRead(pane, out));
  row.append(qr, out);
  if (current!.fixture) {
    const save = h(
      "button",
      { type: "button", "data-testid": "bl-save" },
      "이 최종 JPEG 저장(공개 픽스처만)",
    );
    save.addEventListener("click", () => {
      if (
        !window.confirm("공개 테스트 픽스처의 결과를 이 컴퓨터에 파일로 저장할까요? (연구 비교용)")
      )
        return;
      download(
        new Blob([result.output.bytes.slice().buffer], { type: "image/jpeg" }),
        `backdrop-lab-${frame.sourceId.replace(/[^a-z0-9_-]+/gi, "_")}-${pane.adapterId}-${pane.refine}-${result.backdrop.backdropId}.jpg`,
      );
    });
    row.append(save);
  }
  el.append(row);
}

async function issueAndRead(pane: Pane, out: HTMLElement) {
  const outputId = pane.result?.output.outputId;
  try {
    const mockId = controller.issueMockLink(outputId ?? "");
    pane.mockId = mockId;
    const got = await controller.readMockLink(mockId);
    const same = got.sha256 === pane.result!.output.sha256;
    out.textContent = `모의 QR ${short(mockId)} → ${got.bytes.byteLength.toLocaleString()} B · SHA ${got.sha256.slice(0, 16)}… · ${same ? "이 출력의 바이트와 같음" : "불일치!"}`;
    out.dataset.mockId = mockId;
    out.dataset.sha = got.sha256;
    $("#bl-delivery").textContent =
      `마지막 모의 전달: 세션 ${short(got.sessionId)} · output ${short(got.outputId)} · SHA ${got.sha256}`;
  } catch (error) {
    out.textContent = `발급 거부: ${error instanceof DeliveryError ? error.reason : "error"}`;
    out.dataset.refused = error instanceof DeliveryError ? error.reason : "error";
  }
  paintMemory();
}

let rendering = 0;
async function runPane(pane: Pane, retryOf?: string): Promise<void> {
  const controls = $<HTMLFieldSetElement>("#bl-composition");
  rendering++;
  controls.disabled = true;
  $<HTMLButtonElement>("#bl-portrait").disabled = true;
  try {
    await renderPane(pane, retryOf);
  } finally {
    controls.disabled = --rendering > 0;
    $<HTMLButtonElement>("#bl-portrait").disabled = controls.disabled;
  }
}

async function renderPane(pane: Pane, retryOf?: string): Promise<void> {
  const mine = epoch;
  if (!current) return;
  const captureId = current.frame.captureId;
  pane.el.dataset.state = "running";
  pane.failedJobId = null;
  paintPane(pane);
  $("#bl-progress").textContent = `${pane.adapterId} · ${pane.refine} 실행 중…`;
  try {
    const promise = controller.render(
      {
        captureId,
        adapterId: pane.adapterId,
        refine: pane.refine,
        cleanup: cleanupNow(),
        fringe: fringeNow(),
        placement: placementNow(),
        backdropId,
        format: formatNow(),
      },
      retryOf ? { retryOf } : {},
    );
    pane.jobId = controller.runs.at(-1)?.jobId ?? null;
    const result = await promise;
    // The file as it would be delivered, decoded again: everything shown and measured from
    // here on is the JPEG, not the picture that went into the encoder.
    const final = (await decodeBytes(result.output.bytes)).image;
    if (mine !== epoch || !pane.el.isConnected || current?.frame.captureId !== captureId) return;
    drop(pane.finalUrl);
    pane.result = result;
    pane.final = final;
    pane.finalUrl = track(
      URL.createObjectURL(new Blob([result.output.bytes.slice().buffer], { type: "image/jpeg" })),
    );
    pane.mockId = null;
    const truth = truths.get(captureId);
    pane.readings = current.markers.map((m) =>
      readMarker(m, final, current!.frame, result.backdrop, truth?.alpha),
    );
    for (const r of pane.readings)
      markerRows.push({ ...r, jobId: result.job.jobId, view: "plate" });
    pane.el.dataset.state = "verified";
    delete pane.el.dataset.error;
    delete pane.el.dataset.code;
  } catch (error) {
    if (mine !== epoch || !pane.el.isConnected) return;
    const lab = asLabError(error, "infer");
    // A result that was overtaken (another backdrop was chosen) is not a failure of this pane.
    if (lab.code === "stale" && lab.detail === "revision") return;
    pane.result = null;
    pane.final = null;
    drop(pane.finalUrl);
    pane.finalUrl = null;
    pane.readings = [];
    pane.el.dataset.state = "failed";
    pane.el.dataset.error = lab.message;
    pane.el.dataset.code = lab.code;
    pane.failedJobId =
      controller.runs
        .filter((r) => r.captureId === captureId && r.adapterId === pane.adapterId)
        .at(-1)?.jobId ?? null;
  }
  paintPane(pane);
  paintMemory();
  paintHost();
}

async function runAll(): Promise<void> {
  if (!current) {
    $("#bl-progress").textContent = "먼저 입력을 불러와 주세요.";
    return;
  }
  responsiveness.restart();
  const list = ensurePanes();
  // One after another: two models are never asked at once.
  for (const pane of list) await runPane(pane);
  $("#bl-progress").textContent =
    `끝 · ${list.length}개 · 추론 호출 ${[...controller.inferenceCalls.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "0"}`;
}

async function rerenderAll(): Promise<void> {
  if (!current) return;
  // A new backdrop for what is already there: the matte is reused, nothing is inferred again.
  for (const pane of panes.filter((p) => p.result || p.el.dataset.state === "failed"))
    await runPane(pane);
  $("#bl-progress").textContent =
    `배경 ${backdropId} · 추론 호출 ${[...controller.inferenceCalls.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "0"}`;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportData() {
  return buildExport({
    environment: {
      userAgent: navigator.userAgent,
      deviceLabel: $<HTMLInputElement>("#bl-device").value.trim(),
      capabilities,
    },
    runs: controller.runs,
    markers: markerRows,
    heldBytes: controller.heldBytes(),
    responsiveness: responsiveness.read(),
    exportedAt: new Date().toISOString(),
  });
}

function resetSession(purge: boolean) {
  epoch += 1;
  clearPanes();
  truths.clear();
  current = null;
  if (purge) controller.purge();
  else controller.reset();
  labHost.forget();
  held?.release();
  held = null;
  if (purge) {
    for (const url of [...urls]) drop(url);
    void paintBackdrops();
  }
  $("#bl-progress").textContent = "";
  $("#bl-delivery").textContent = "";
  paintSession();
  paintCapture();
  paintMemory();
  paintHost();
}

// ── wiring ───────────────────────────────────────────────────────────────────────────────────

const models = $("#bl-models");
for (const a of ADAPTERS) {
  const label = h("label", { title: a.note });
  const box = h("input", {
    type: "checkbox",
    id: `bl-model-${a.id}`,
    "data-testid": `bl-model-${a.id}`,
  });
  if (a.id === "modnet" || a.id === "selfie") box.checked = true;
  label.append(box, ` ${a.label}`);
  models.append(label);
}
const views = $("#bl-views");
for (const [id, label] of VIEWS) {
  const b = h(
    "button",
    {
      type: "button",
      role: "tab",
      "data-view": id,
      "data-testid": `bl-view-${id}`,
      "aria-selected": String(id === view),
    },
    label,
  );
  b.addEventListener("click", () => {
    view = id;
    for (const other of views.querySelectorAll("button"))
      other.setAttribute("aria-selected", String(other === b));
    panes.forEach(paintPane);
  });
  views.append(b);
}
for (const radio of root.querySelectorAll<HTMLInputElement>('input[name="bl-zoom"]')) {
  radio.addEventListener("change", () => {
    if (!radio.checked) return;
    zoom = radio.value as typeof zoom;
    panes.forEach(paintPane);
  });
}
const report = (work: Promise<void>) =>
  work.catch((error: unknown) => {
    $("#bl-progress").textContent = `실패: ${asLabError(error, "decode").message}`;
    $("#bl-progress").dataset.error = asLabError(error, "decode").message;
  });
$("#bl-slots").addEventListener("change", () => panes.forEach(paintPane));
$("#bl-load").addEventListener("click", () => void report(loadFixture()));
$<HTMLInputElement>("#bl-file").addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) void report(importFile(file).then(() => void (input.value = "")));
});
$("#bl-run").addEventListener("click", () => void report(runAll()));
$("#bl-portrait").addEventListener("click", () => {
  if (current) {
    for (const { id } of ADAPTERS) $<HTMLInputElement>(`#bl-model-${id}`).checked = id === "modnet";
    $<HTMLSelectElement>("#bl-refine").value = "guided";
    $<HTMLInputElement>("#bl-fringe").checked = true;
  }
  void report(runAll());
});
// The same matte and the same refinement, with or without the step: nothing is inferred again.
$("#bl-composition").addEventListener("change", () => {
  const { mode } = placementNow();
  $("#bl-manual").hidden = mode !== "manual";
  $("#bl-placement-note").textContent =
    mode === "auto"
      ? "각 모델의 마스크에 따라 배경만 최대 12% 확대하거나 눈 마을·별 배경을 반전해요. 밀크와 오션 룸은 유지해요."
      : mode === "manual"
        ? "확대한 뒤 남길 영역을 고르세요. 0%는 왼쪽·위, 100%는 오른쪽·아래예요."
        : "인물과 배경을 원래 위치에 둡니다.";
  void report(rerenderAll());
});
for (const slider of root.querySelectorAll<HTMLInputElement>('#bl-manual input[type="range"]')) {
  slider.addEventListener("input", () => {
    $(`output[for="${slider.id}"]`).textContent = slider.value + "%";
    const fixed = $<HTMLInputElement>("#bl-scale").valueAsNumber === 100;
    for (const id of ["#bl-x", "#bl-y"]) $<HTMLInputElement>(id).disabled = fixed;
  });
}
$("#bl-islands").addEventListener("change", () => void report(rerenderAll()));
$("#bl-fringe").addEventListener("change", () => void report(rerenderAll()));
$("#bl-cancel").addEventListener("click", () => {
  for (const pane of panes)
    if (pane.el.dataset.state === "running" && pane.jobId) controller.cancel(pane.jobId);
});
$("#bl-reset").addEventListener("click", () => resetSession(false));
$("#bl-purge").addEventListener("click", () => resetSession(true));
$<HTMLSelectElement>("#bl-fault").value = fault;
$("#bl-fault").addEventListener("change", (e) => {
  const value = (e.target as HTMLSelectElement).value;
  fault = isFault(value) ? value : "none";
  controller.faults.composite =
    fault === "composite_fail" ? 99 : fault === "composite_fail_once" ? 1 : 0;
  controller.faults.encode = fault === "encode_fail" ? 99 : fault === "encode_fail_once" ? 1 : 0;
});
$("#bl-runtime").addEventListener("change", (e) => {
  mpRuntime = (e.target as HTMLSelectElement).value as MediaPipeRuntime;
  // Another runtime is another engine: the one that is up is shut down first.
  controller.terminate("selfie");
  paintHost();
});
$("#bl-nowebp").addEventListener("change", (e) => {
  labHost.failWebp = (e.target as HTMLInputElement).checked;
  labHost.forget();
  void paintBackdrops();
});
$("#bl-json").addEventListener("click", () =>
  download(
    new Blob([JSON.stringify(exportData(), null, 2)], { type: "application/json" }),
    "backdrop-lab-metrics.json",
  ),
);
$("#bl-csv").addEventListener("click", () =>
  download(new Blob([runsCsv(controller.runs)], { type: "text/csv" }), "backdrop-lab-metrics.csv"),
);
window.addEventListener("pagehide", () => {
  responsiveness.stop();
  controller.purge();
  for (const url of [...urls]) drop(url);
});

/**
 * For the automated checks: ids, hashes, counts and switches. No picture can be read through
 * it; `corners` gives four pixels' colours of the capture, which is how a test tells that a
 * picture is upright and not mirrored.
 */
const hook = {
  ready: false,
  state: () => ({
    sessionId: controller.sessionId,
    generation: controller.generation,
    captureId: current?.frame.captureId ?? null,
    orientedBy: current?.frame.orientedBy ?? null,
    runs: controller.runs.map((r) => ({
      jobId: r.jobId,
      sessionId: r.sessionId,
      captureId: r.captureId,
      adapterId: r.adapterId,
      state: r.state,
      errorCode: r.errorCode,
      errorDetail: r.errorDetail,
      outputId: r.outputId,
      outputSha256: r.outputSha256,
      retriesUsed: r.retriesUsed,
      backdropId: r.backdropId,
      matteFromCache: r.timings.matteFromCache ?? null,
    })),
    inferenceCalls: Object.fromEntries(controller.inferenceCalls),
    inferenceBusy: controller.inferenceBusy,
    heldBytes: controller.heldBytes(),
    blobUrls: urls.size,
    liveCanvases: [...document.querySelectorAll("canvas")].filter((c) => c.width > 0).length,
    panes: panes.map((p) => ({
      key: p.key,
      state: p.el.dataset.state ?? "idle",
      error: p.el.dataset.error ?? "",
      outputId: p.result?.output.outputId ?? null,
      sha256: p.result?.output.sha256 ?? null,
      readings: p.readings.map((r) => ({
        id: r.id,
        role: r.role,
        verdict: r.verdict,
        value: Number.isFinite(r.value) ? Math.round(r.value * 1000) / 1000 : null,
      })),
    })),
  }),
  corners() {
    const f = current?.frame;
    if (!f) return null;
    const at = (x: number, y: number) =>
      Array.from(f.data.subarray((y * f.width + x) * 4, (y * f.width + x) * 4 + 3)).join(",");
    const dx = Math.round(f.width * 0.06);
    const dy = Math.round(f.height * 0.06);
    return [
      at(dx, dy),
      at(f.width - dx, dy),
      at(dx, f.height - dy),
      at(f.width - dx, f.height - dy),
    ];
  },
  hold() {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    held = { wait, release };
  },
  release() {
    held?.release();
    held = null;
  },
  issue: (outputId: string) => {
    try {
      return { mockId: controller.issueMockLink(outputId) };
    } catch (error) {
      return { refused: error instanceof DeliveryError ? error.reason : "error" };
    }
  },
  read: async (mockId: string) => {
    try {
      const got = await controller.readMockLink(mockId);
      return {
        sha256: got.sha256,
        bytesSha256: await sha256Hex(got.bytes),
        sessionId: got.sessionId,
        outputId: got.outputId,
        length: got.bytes.byteLength,
      };
    } catch (error) {
      return { refused: error instanceof DeliveryError ? error.reason : "error" };
    }
  },
  exportJson: () => exportData(),
  exportCsv: () => runsCsv(controller.runs),
};
(window as unknown as { __backdropLab: typeof hook }).__backdropLab = hook;

void (async () => {
  paintSession();
  capabilities = await probeCapabilities();
  paintCaps();
  await labHost.connect().catch(() => undefined);
  paintHost();
  paintFixtures();
  await paintBackdrops();
  paintMemory();
  hook.ready = true;
  root.dataset.ready = "1";
})();
