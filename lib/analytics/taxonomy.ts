/**
 * PROJECT INSIGHT (docs/ANALYTICS.md): the analytics event taxonomy. ONLY events that a real
 * code path emits are listed here; the directive's wish list (virtual backgrounds, AI
 * segmentation, retakes, …) is NOT, because the booth has no such feature, and an event type
 * nobody can emit would read as "measured 0" on a page. Adding a feature means adding its event
 * here, its emitter, and a test.
 *
 * Every event's metadata is a closed list of keys, each with its own check. Anything else in a
 * payload is dropped before it is stored: never raw requests, never free text, never an id that
 * opens something (token, link, object path), never a face's position, size or look. The one
 * thing about faces kept anywhere is how many a photo shows (`photo_people_counted`, D150).
 *
 * `source` says who saw it happen:
 *   booth   observed by the booth's browser (client-observed: clock may drift, may arrive late)
 *   server  observed by the server while handling a request (server-confirmed)
 */

export type EventSource = "booth" | "server";

type Check = (value: unknown) => boolean;

const CODE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const code: Check = (v) => typeof v === "string" && CODE.test(v);
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === "string" && values.includes(v);
const int =
  (min: number, max: number): Check =>
  (v) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const bool: Check = (v) => typeof v === "boolean";

/** Booth phases, as lib/kiosk/machine.ts names them (a code, never free text). */
const PHASE = oneOf(
  "attract",
  "pick",
  "options",
  "camera",
  "camera-error",
  "countdown",
  "capturing",
  "rest",
  "select",
  "consent",
  "delivery",
  "mobile",
);

export interface EventSpec {
  source: EventSource;
  /** Korean, for staff: what happened. */
  label: string;
  /** When exactly it is emitted (docs/ANALYTICS.md copies this). */
  when: string;
  meta: Record<string, Check>;
  /** Carries a booth session (hashed on the server before it is stored). */
  session: boolean;
  /** Carries a photo id (an internal uuid, never a token). */
  photo: boolean;
}

export const EVENT_SPECS = {
  // ── Booth journey (client-observed; lib/analytics/booth-events.ts derives them) ────────────
  session_started: {
    source: "booth",
    label: "이용 시작",
    when: "화면을 눌러 시작 → 틀 고르기 화면(새 세션 id)",
    meta: { lang: oneOf("ko", "en", "zh") },
    session: true,
    photo: false,
  },
  frame_selected: {
    source: "booth",
    label: "틀 확정",
    when: "틀(과 옵션)을 고르고 카메라 단계로 넘어감. 마지막 선택만 의미 있음",
    meta: { card: code, frame: code, isDefaultCard: bool },
    session: true,
    photo: false,
  },
  capture_started: {
    source: "booth",
    label: "촬영 시작",
    when: "세션의 첫 카운트다운이 시작됨",
    meta: {},
    session: true,
    photo: false,
  },
  capture_completed: {
    source: "booth",
    label: "촬영 완료",
    when: "마지막 컷을 찍고 사진 고르기 화면이 열림",
    meta: { shots: int(0, 12) },
    session: true,
    photo: false,
  },
  camera_error: {
    source: "booth",
    label: "카메라 오류",
    when: "카메라 오류 화면이 열림",
    meta: { kind: code },
    session: true,
    photo: false,
  },
  photo_selection_completed: {
    source: "booth",
    label: "사진 확정",
    when: "사진 고르기에서 확정을 누름(업로드가 이때 시작)",
    meta: { look: code, retouch: code, consentAsked: bool },
    session: true,
    photo: false,
  },
  upload_queued: {
    source: "booth",
    label: "업로드 대기열 보관",
    when: "서버에 닿지 못해 사진을 태블릿 대기열에 보관",
    meta: { reason: oneOf("network", "auth") },
    session: true,
    photo: false,
  },
  delivery_failed: {
    source: "booth",
    label: "QR 발급 실패",
    when: "업로드/QR 단계가 실패 화면으로 끝남",
    meta: {},
    session: true,
    photo: false,
  },
  session_completed: {
    source: "booth",
    label: "QR 표시",
    when: "서버가 준 실제 토큰으로 QR이 화면에 나옴",
    meta: {},
    session: true,
    photo: false,
  },
  session_cancelled: {
    source: "booth",
    label: "중간에 처음으로",
    when: "QR 전에 손님/직원이 처음으로를 눌러 첫 화면으로 돌아감",
    meta: { phase: PHASE },
    session: true,
    photo: false,
  },
  session_abandoned: {
    source: "booth",
    label: "자리 비움(자동 초기화)",
    when: "QR 전에 아무 입력이 없어 자동으로 첫 화면으로 돌아감",
    meta: { phase: PHASE },
    session: true,
    photo: false,
  },
  mobile_started: {
    source: "booth",
    label: "휴대폰 참여 QR 열기",
    when: "첫 화면에서 「내 사진으로 참여하기」를 누름",
    meta: {},
    session: false,
    photo: false,
  },
  perf_sample: {
    source: "booth",
    label: "속도 측정값",
    when: "속도 기록(lib/kiosk/perf.ts)의 한 구간이 끝남(일부 코드만)",
    meta: { code, ms: int(0, 600_000), profile: oneOf("legacy", "modern") },
    session: false,
    photo: false,
  },

  // ── Server-confirmed ───────────────────────────────────────────────────────────────────────
  kiosk_heartbeat: {
    source: "server",
    label: "키오스크 생존 신호(분 단위)",
    when: "키오스크 heartbeat를 받음. 키오스크·분마다 1건(같은 분은 중복 제거)",
    meta: { queueDepth: int(0, 100_000), camera: oneOf("ok", "error", "unknown") },
    session: false,
    photo: false,
  },
  photo_page_opened: {
    source: "server",
    label: "QR 사진 페이지 열람",
    when: "/p/[토큰] 페이지를 유효한 토큰으로 렌더링함",
    meta: {},
    session: false,
    photo: true,
  },
  image_served: {
    source: "server",
    label: "사진 파일 응답",
    when: "/p/[토큰]/image가 저장본 바이트를 응답으로 넘김(기기 저장 여부는 알 수 없음)",
    meta: { mode: oneOf("inline", "download") },
    session: false,
    photo: true,
  },
  guest_link_unavailable: {
    source: "server",
    label: "열 수 없는 링크 접근",
    when: "형식은 맞지만 없는·만료된·삭제된 토큰으로 사진 페이지/파일 요청(어떤 경우인지 구분하지 않음)",
    meta: { route: oneOf("page", "image") },
    session: false,
    photo: false,
  },
  upload_refused: {
    source: "server",
    label: "업로드 거절·실패",
    when: "업로드 API가 무결성(409) 또는 저장 실패(502)로 거절",
    meta: { reason: oneOf("session_mismatch", "session_closed", "storage_failed") },
    session: true,
    photo: false,
  },
  integrity_error: {
    source: "server",
    label: "사진 무결성 오류",
    when: "저장소가 돌려준 바이트가 행의 SHA-256과 다름(손님에게는 404)",
    meta: { kind: oneOf("guest_image_mismatch") },
    session: false,
    photo: true,
  },
  photo_people_counted: {
    source: "server",
    label: "촬영 인원 분석",
    when: "서버가 저장된 사진을 컷별로 보고 얼굴 수를 셈(D150). 사진마다 1건, 시각은 사진의 촬영 시각",
    meta: {
      people: int(0, 99),
      shots: int(1, 12),
      looked: int(0, 12),
      model: code,
    },
    session: false,
    photo: true,
  },
  wall_display_confirmed: {
    source: "server",
    label: "미디어월 표시 보고",
    when: "등록된 미디어월 화면이 사진을 걸었다고 보고(/api/wall/shown). 공개 주소 화면은 보고하지 않음",
    meta: {},
    session: false,
    photo: true,
  },
} as const satisfies Record<string, EventSpec>;

export type EventType = keyof typeof EVENT_SPECS;
export const EVENT_TYPES = Object.keys(EVENT_SPECS) as EventType[];

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EVENT_SPECS, value);
}

/** The booth may send only its own kinds; the server's kinds come from server code only. */
export const BOOTH_EVENT_TYPES = EVENT_TYPES.filter((t) => EVENT_SPECS[t].source === "booth");

/** Speed-log codes kept as analytics samples (the rest stay in the server log only). */
export const PERF_ANALYTICS_CODES = new Set([
  "camera_start",
  "capture_total",
  "stages",
  "compose",
  "encode",
  "upload",
  "qr",
  "finish",
  "screen_pick",
  "screen_select",
  // 「배경 설정」: whether the booth could offer the backdrops, and how long it took (or why not).
  "backdrop_load",
  "backdrop_mask",
  "backdrop_fail_init",
  "backdrop_fail_timeout",
  "backdrop_fail_picture",
]);

/** The stored metadata: only the event's own keys that pass their checks. */
export function cleanMeta(
  type: EventType,
  raw: unknown,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== "object") return out;
  const spec: EventSpec = EVENT_SPECS[type];
  for (const [key, check] of Object.entries(spec.meta)) {
    const value = (raw as Record<string, unknown>)[key];
    if (value !== undefined && check(value)) out[key] = value as string | number | boolean;
  }
  return out;
}

export const SCHEMA_VERSION = 1;
