/**
 * PROJECT INSIGHT Metric Dictionary, version below. Pages, the API, exports and the report read
 * definitions from here and numbers from lib/analytics/metrics.ts, so a figure means the same
 * thing everywhere. docs/ANALYTICS.md 「지표 사전」 is made from this list
 * (tests/unit/analytics-dictionary.test.ts keeps them in step).
 */

export const DICTIONARY_VERSION = "2026-12-06.1";

export type MetricSource = "photos" | "audit" | "events" | "threads" | "kiosks";

export interface MetricDef {
  id: string;
  name: string;
  description: string;
  sources: MetricSource[];
  calculation: string;
  numerator?: string;
  denominator?: string;
  unit: "count" | "rate" | "ms" | "minutes";
  grain: string;
  population: string;
  exclusions: string;
  missing: string;
  limitations: string;
  /** The unit test that pins the arithmetic. */
  test: string;
}

const M = (d: MetricDef) => d;
const EVENT_ERA =
  "부스 이벤트 계측(PROJECT INSIGHT) 배포 이후에만 존재. 그 전 기간은 「계측 전」으로 표시, 0이 아님.";

export const METRICS: readonly MetricDef[] = [
  M({
    id: "sessions_started",
    name: "시작 세션",
    description:
      "첫 화면을 눌러 틀 고르기로 들어간 부스 세션 수. 한 세션에 여러 명이 찍을 수 있어 방문객 수가 아니다.",
    sources: ["events"],
    calculation: "기간 안에 session_started가 발생한 고유 세션 수",
    unit: "count",
    grain: "세션",
    population: "부스(키오스크) 세션. 휴대폰 업로드 제외",
    exclusions: "없음",
    missing: EVENT_ERA,
    limitations:
      "태블릿이 이벤트를 보내기 전에 초기화되면(저장소 삭제) 빠질 수 있음. 방문객 수 아님.",
    test: "analytics-metrics: overview",
  }),
  M({
    id: "sessions_completed",
    name: "완료 세션(QR 표시)",
    description: "서버가 준 실제 토큰으로 QR이 화면에 나온 세션 수.",
    sources: ["events"],
    calculation: "기간 안에 시작한 세션 중 session_completed가 있는 고유 세션 수",
    unit: "count",
    grain: "세션",
    population: "시작 세션",
    exclusions: "없음",
    missing: EVENT_ERA,
    limitations:
      "QR이 표시된 사실만 안다. 손님이 QR을 찍었는지는 「사진 페이지 열람」으로 따로 본다.",
    test: "analytics-metrics: funnel",
  }),
  M({
    id: "capture_completion_rate",
    name: "촬영 완료율",
    description: "촬영을 시작한 세션 중 마지막 컷까지 찍은 비율.",
    sources: ["events"],
    calculation:
      "촬영 완료 세션 ÷ 촬영 시작 세션 (뒤 단계에 도달한 세션은 앞 단계도 거친 것으로 셈)",
    numerator: "capture_completed 이상에 도달한 세션",
    denominator: "capture_started 이상에 도달한 세션",
    unit: "rate",
    grain: "세션",
    population: "시작 세션",
    exclusions: "아직 진행 중인 세션(마지막 신호 15분 이내, 종료 이벤트 없음)",
    missing: `분모 0이면 「계산 불가」. ${EVENT_ERA}`,
    limitations: "Wilson 95% 구간을 함께 표시.",
    test: "analytics-metrics: funnel monotone",
  }),
  M({
    id: "photos_stored",
    name: "완성 사진 수",
    description:
      "서버에 저장된 사진 행 수(부스 + 휴대폰). 나중에 삭제된 사진도 일어난 일이므로 포함.",
    sources: ["photos"],
    calculation: "created_at이 기간 안인 photos 행 수",
    unit: "count",
    grain: "사진",
    population: "전체 사진 행",
    exclusions: "없음",
    missing: "기존 데이터로 행사 첫날부터 계산 가능",
    limitations: "사진 행은 보존 기간 뒤에도 남는다(이미지만 삭제).",
    test: "analytics-metrics: overview",
  }),
  M({
    id: "qr_success_rate",
    name: "QR 발급 성공률",
    description: "사진을 확정한 세션 중 QR이 화면에 나온 비율.",
    sources: ["events"],
    calculation: "session_completed 세션 ÷ photo_selection_completed 이상 세션",
    numerator: "QR 표시 세션",
    denominator: "사진 확정 세션",
    unit: "rate",
    grain: "세션",
    population: "사진 확정 세션",
    exclusions: "진행 중 세션",
    missing: `분모 0이면 「계산 불가」. ${EVENT_ERA}`,
    limitations: "대기열로 넘어가 손님이 떠난 뒤 늦게 발급된 QR도 성공으로 셈(화면에 표시됐다면).",
    test: "analytics-metrics: funnel",
  }),
  M({
    id: "page_open_rate",
    name: "QR 사진 페이지 열람률",
    description: "부스 사진 중 손님 페이지(/p/토큰)가 한 번 이상 열린 사진 비율.",
    sources: ["photos", "events"],
    calculation: "photo_page_opened가 있는 고유 사진 ÷ 계측 시작 이후 저장된 부스 사진",
    numerator: "열람된 고유 사진",
    denominator: "서버 이벤트 계측 시작 이후 저장된 부스 사진",
    unit: "rate",
    grain: "사진",
    population: "부스 사진",
    exclusions: "계측 시작 전 사진",
    missing: "분모 0이면 「계산 불가」",
    limitations: "열람 ≠ 저장. 링크를 받은 사람이 손님 본인인지는 알 수 없다.",
    test: "analytics-metrics: delivery",
  }),
  M({
    id: "image_served_photos",
    name: "사진 파일 응답 완료 사진",
    description: "사진 파일(/p/토큰/image)을 서버가 응답으로 넘긴 고유 사진 수.",
    sources: ["events"],
    calculation: "image_served가 있는 고유 사진 수(inline/download 모두)",
    unit: "count",
    grain: "사진",
    population: "부스·휴대폰 사진",
    exclusions: "없음",
    missing: EVENT_ERA,
    limitations:
      "응답을 넘긴 사실만 안다. 기기에 실제로 저장됐는지는 알 수 없다(아이폰은 공유 시트로 저장).",
    test: "analytics-metrics: delivery",
  }),
  M({
    id: "wall_consent_rate",
    name: "미디어월 게시 동의율",
    description: "부스 사진 중 손님이 「네」라고 답한 비율.",
    sources: ["photos", "audit"],
    calculation:
      "wall_consent가 참인 부스 사진 ÷ 질문에 답한 부스 사진(감사 기록 guest_consent_yes/no/direct)",
    numerator: "동의한 부스 사진",
    denominator: "동의/거절 감사 기록이 있는 부스 사진",
    unit: "rate",
    grain: "사진",
    population: "부스 사진",
    exclusions: "질문을 받지 않은 사진(게시 신청 중지 중, 답 전에 떠남)",
    missing: "분모 0이면 「계산 불가」",
    limitations: "이후 동의 철회가 있으면 현재 상태 기준.",
    test: "analytics-metrics: wall",
  }),
  M({
    id: "wall_approved",
    name: "미디어월 승인 사진",
    description: "한 번이라도 미디어월 게시가 승인된 사진 수(사람 승인 + AI 승인 + 즉시 게시).",
    sources: ["audit", "photos"],
    calculation:
      "approve / ai_approve / guest_consent_direct 감사 기록이 있는 고유 사진(감사 기록이 없으면 현재 상태 APPROVED·HIDDEN)",
    unit: "count",
    grain: "사진",
    population: "기간 안에 찍힌 사진",
    exclusions: "없음",
    missing: "감사 기록 조회 실패 시 현재 상태로 대체하고 표시",
    limitations: "승인 ≠ 송출. 송출은 「표시 보고」로 따로 센다.",
    test: "analytics-metrics: wall",
  }),
  M({
    id: "wall_confirmed",
    name: "송출 확인 사진",
    description: "등록된 미디어월 화면이 걸었다고 보고한 고유 사진 수.",
    sources: ["events"],
    calculation: "wall_display_confirmed(또는 허브의 노출 기록)이 있는 고유 사진",
    unit: "count",
    grain: "사진",
    population: "승인 사진",
    exclusions: "공개 주소 화면(현장 LED 포함)은 아무것도 보고하지 않으므로 포함되지 않음(D86)",
    missing: "보고한 화면이 없으면 「측정 불가」",
    limitations: "브라우저가 그렸다고 보고한 것. 사람이 실제로 봤는지는 알 수 없다.",
    test: "analytics-metrics: wall",
  }),
  M({
    id: "session_error_rate",
    name: "세션 오류율",
    description: "시작 세션 중 카메라 오류, QR 실패, 업로드 거절 중 하나라도 겪은 세션 비율.",
    sources: ["events"],
    calculation: "camera_error/delivery_failed/upload_refused가 있는 세션 ÷ 시작 세션",
    numerator: "오류 세션",
    denominator: "시작 세션",
    unit: "rate",
    grain: "세션",
    population: "시작 세션",
    exclusions: "없음",
    missing: `분모 0이면 「계산 불가」. ${EVENT_ERA}`,
    limitations: "업로드 대기열 보관(upload_queued)은 오류가 아니라 정상 우회로 봄.",
    test: "analytics-metrics: overview",
  }),
  M({
    id: "session_duration",
    name: "이용 시간",
    description: "이용 시작부터 QR 표시까지 걸린 시간(평균·중앙값·P95).",
    sources: ["events"],
    calculation: "완료 세션의 session_completed − session_started (같은 태블릿 시계)",
    unit: "ms",
    grain: "세션",
    population: "완료 세션",
    exclusions: "음수이거나 2시간을 넘는 값(시계 이상)",
    missing: EVENT_ERA,
    limitations: "P95는 기간 전체 원값으로 계산(일별 P95 평균 아님). 대기 시간이 아니다.",
    test: "analytics-stats: percentile",
  }),
  M({
    id: "kiosks_active",
    name: "운영 중 키오스크",
    description: "최근 2분 안에 생존 신호를 보낸 등록 키오스크 수(지금 기준).",
    sources: ["kiosks"],
    calculation: "revoked가 아니고 heartbeat_at이 2분 이내인 키오스크 수",
    unit: "count",
    grain: "키오스크",
    population: "등록 키오스크(미디어월 화면 포함)",
    exclusions: "해지된 키오스크",
    missing: "기간과 무관한 현재 값",
    limitations: "부스와 미디어월 화면을 구분하지 않음(같은 등록 체계).",
    test: "analytics-metrics: overview",
  }),
  M({
    id: "kiosk_uptime",
    name: "키오스크 가동률",
    description: "운영 시간(18:00–21:00, 일요일 제외) 중 생존 신호가 있었던 분의 비율.",
    sources: ["events"],
    calculation:
      "운영 시간 안에서 kiosk_heartbeat(분 단위)가 있는 분 ÷ 그 키오스크의 기간 내 운영 시간 분(이미 지난 분만)",
    numerator: "신호가 있는 운영 분",
    denominator: "지난 운영 분",
    unit: "rate",
    grain: "분",
    population: "기간 안에 신호를 한 번이라도 보낸 키오스크",
    exclusions: "운영 시간 밖",
    missing: EVENT_ERA,
    limitations:
      "heartbeat 간격이 45초라 한 분이 빌 수 있음(실제 장애가 아니어도 약 0~25% 낮게 나올 수 있음).",
    test: "analytics-metrics: uptime",
  }),
  M({
    id: "review_wait",
    name: "검수 대기 시간",
    description: "게시 동의부터 첫 결정(승인·거절·AI 승인)까지 걸린 시간.",
    sources: ["audit"],
    calculation: "첫 결정 감사 시각 − 동의 감사 시각",
    unit: "ms",
    grain: "사진",
    population: "동의 후 결정이 난 사진",
    exclusions: "아직 결정 안 난 사진(대기 중으로 따로 셈)",
    missing: "감사 기록 조회 실패 시 「측정 불가」",
    limitations: "즉시 게시(direct)는 0초에 가깝다.",
    test: "analytics-metrics: wall",
  }),
  M({
    id: "first_response",
    name: "문의 최초 응답 시간",
    description: "상담사 연결 요청부터 첫 스태프 답변까지.",
    sources: ["threads"],
    calculation: "first_staff_at − handoff_at",
    unit: "ms",
    grain: "대화",
    population: "상담사 연결된 대화",
    exclusions: "연결 안 된 대화(챗봇에서 끝남)",
    missing: "대화 조회 실패 시 「측정 불가」",
    limitations: "대화 내용은 읽지 않는다. 시각과 상태만.",
    test: "analytics-metrics: support",
  }),
];

export const METRIC_BY_ID = new Map(METRICS.map((m) => [m.id, m]));
