/**
 * PROJECT INSIGHT Metric Dictionary, version below. Pages, the API, exports and the report read
 * definitions from here and numbers from lib/analytics/metrics.ts, so a figure means the same
 * thing everywhere. docs/ANALYTICS.md 「지표 사전」 is made from this list
 * (tests/unit/analytics-dictionary.test.ts keeps them in step).
 */

export const DICTIONARY_VERSION = "2026-12-20.2";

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
  M({
    id: "photos_per_hour",
    name: "운영 1시간당 사진",
    description:
      "부스가 실제로 쓰인 날의 운영 시간 1시간에 평균 몇 장이 나왔는지. 바쁜 정도를 날짜 수와 상관없이 비교하는 값.",
    sources: ["photos"],
    calculation:
      "운영 시간 안에 찍힌 부스 사진 ÷ (사진이 1장 이상 있던 운영일의 지난 운영 분 ÷ 60)",
    numerator: "운영 시간(주최측 시간표) 안의 부스 사진",
    denominator: "사진이 있던 운영일의 지난 운영 시간",
    unit: "count",
    grain: "운영 시간",
    population: "부스 사진(휴대폰 업로드 제외)",
    exclusions: "운영 시간 밖에 찍힌 사진(따로 셈), 사진이 하나도 없던 날(문을 안 연 날로 봄)",
    missing: "운영 시간이 지나지 않았거나 사진이 없으면 「계산 불가」",
    limitations:
      "운영 시간은 주최측이 알려 준 시간표(18:00–21:00, 일요일 제외)라 실제로 문을 연 시간과 다를 수 있음. 이전 기간 비교는 포아송 비율 검정(로그 비율, 양쪽 30장 이상).",
    test: "analytics-advanced: throughput",
  }),
  M({
    id: "cycle_time",
    name: "한 번 이용 시간(중앙값)",
    description:
      "한 세션이 시작해서 QR이 나올 때까지 걸린 시간의 중앙값. 부스 1대가 한 시간에 몇 팀을 받을 수 있는지 추정하는 바탕.",
    sources: ["events"],
    calculation:
      "완료 세션의 (session_completed − session_started) 중앙값. 완료 세션 10개 이상일 때만",
    unit: "ms",
    grain: "세션",
    population: "QR까지 간 부스 세션",
    exclusions: "2시간 넘는 값(태블릿이 켜진 채 방치된 것)",
    missing: EVENT_ERA,
    limitations: "대기 줄은 재지 않으므로 손님이 기다린 시간은 포함되지 않음.",
    test: "analytics-advanced: throughput",
  }),
  M({
    id: "peak_load",
    name: "가장 바빴던 1시간의 부스 사용률(추정)",
    description:
      "가장 바빴던 한 시간에 부스가 쉬지 않고 받을 수 있는 최대 팀 수 대비 실제로 찍은 사진 수. 100%에 가까우면 그 시간엔 부스가 거의 꽉 찼다는 뜻.",
    sources: ["photos", "events"],
    calculation:
      "피크 시간 부스 사진 ÷ (60분 ÷ 이용 시간 중앙값 × 그 시간에 사진을 낸 키오스크 수)",
    unit: "rate",
    grain: "시간(KST 정시 단위)",
    population: "부스 사진",
    exclusions: "휴대폰 업로드",
    missing: "이용 시간 중앙값이 없으면(완료 세션 10개 미만) 「계산 불가」",
    limitations:
      "추정치. 손님 사이 빈 시간, 대기 줄, 한 세션의 인원은 반영하지 못함. 장비를 늘릴지 판단하는 참고값이지 측정값이 아님.",
    test: "analytics-advanced: throughput",
  }),
  M({
    id: "step_time",
    name: "단계별 소요 시간",
    description:
      "틀 고르기 · 카메라 준비 · 촬영 · 사진 고르기 · 미디어월 질문과 QR 각각에 걸린 시간. 어디서 시간이 가장 많이 가는지 본다.",
    sources: ["events"],
    calculation: "각 단계 시작 이벤트와 끝 이벤트의 시각 차이(세션별), 분포는 기간 전체 원값",
    unit: "ms",
    grain: "세션 × 단계",
    population: "두 이벤트가 모두 도착한 부스 세션",
    exclusions: "30분 넘는 값, 음수(시계 문제)",
    missing: EVENT_ERA,
    limitations:
      "촬영 단계에는 고정된 카운트다운(5초 × 4컷)과 쉬는 시간이 들어 있어 줄일 수 있는 시간이 아님. 비중은 중앙값끼리의 비율.",
    test: "analytics-advanced: stepTimes",
  }),
  M({
    id: "photo_opened_rate",
    name: "손님이 연 사진 비율",
    description:
      "서버 계측 이후 저장된 부스 사진 가운데 손님이 QR로 사진 페이지를 한 번이라도 연 비율.",
    sources: ["photos", "events"],
    calculation: "photo_page_opened가 1건 이상인 부스 사진 ÷ 서버 계측 시작 이후 부스 사진",
    numerator: "페이지가 열린 부스 사진(고유)",
    denominator: "서버 계측 시작 이후 저장된 부스 사진",
    unit: "rate",
    grain: "사진",
    population: "부스 사진(휴대폰 업로드는 손님 링크가 없음)",
    exclusions: "서버 계측 전 사진",
    missing: "서버 계측 기록이 없으면 「계산 불가」",
    limitations: "열었다고 저장했다는 뜻은 아님. 같은 사진을 여러 명이 열 수 있음(사람 수 아님).",
    test: "analytics-advanced: engagement",
  }),
  M({
    id: "onsite_open_rate",
    name: "현장에서 바로 연 비율",
    description:
      "사진이 찍힌 뒤 10분 안에 사진 페이지가 처음 열린 비율. 부스 앞에서 QR을 바로 찍었는지 보는 값.",
    sources: ["photos", "events"],
    calculation: "첫 열람이 사진 생성 후 10분 이내인 부스 사진 ÷ 서버 계측 이후 부스 사진",
    unit: "rate",
    grain: "사진",
    population: "서버 계측 이후 부스 사진",
    exclusions: "서버 계측 전 사진",
    missing: "서버 계측 기록이 없으면 「계산 불가」",
    limitations: "10분은 임의로 정한 경계.",
    test: "analytics-advanced: engagement",
  }),
  M({
    id: "revisit_rate",
    name: "나중에 다시 연 비율",
    description:
      "열린 사진 가운데, 찍은 지 1시간 이상 지나서도 다시 열린 비율. 집에 가서 다시 봤는지에 대한 신호.",
    sources: ["photos", "events"],
    calculation: "생성 1시간 이후 열람이 있는 사진 ÷ 한 번이라도 열린 사진",
    unit: "rate",
    grain: "사진",
    population: "한 번이라도 열린 부스 사진",
    exclusions: "없음",
    missing: "열린 사진이 없으면 「계산 불가」",
    limitations: "같은 사람인지 알 수 없음(링크를 공유받은 사람일 수도). 사람을 추적하지 않음.",
    test: "analytics-advanced: engagement",
  }),
  M({
    id: "time_to_first_open",
    name: "사진 → 첫 열람 시간",
    description: "사진이 저장되고 손님이 페이지를 처음 열기까지 걸린 시간.",
    sources: ["photos", "events"],
    calculation: "첫 photo_page_opened 시각 − 사진 생성 시각",
    unit: "ms",
    grain: "사진",
    population: "열린 부스 사진",
    exclusions: "음수(시계 문제)",
    missing: "열린 사진이 없으면 「계산 불가」",
    limitations: "기간 밖에서 열린 것은 보이지 않음.",
    test: "analytics-advanced: engagement",
  }),
  M({
    id: "download_rate",
    name: "다운로드 버튼으로 받은 비율",
    description: "열린 사진 가운데 다운로드 링크로 파일이 나간 비율.",
    sources: ["events"],
    calculation: "image_served(mode=download)가 있는 사진 ÷ 열린 사진",
    unit: "rate",
    grain: "사진",
    population: "열린 부스 사진",
    exclusions: "없음",
    missing: "열린 사진이 없으면 「계산 불가」",
    limitations:
      "아이폰은 공유 시트로 저장해서 서버에 다운로드로 보이지 않음: 실제 저장률보다 낮게 나옴.",
    test: "analytics-advanced: engagement",
  }),
  M({
    id: "wall_approval_rate",
    name: "동의한 사진의 승인 비율",
    description: "미디어월 게시에 동의한 사진 가운데 한 번이라도 승인된 비율.",
    sources: ["photos", "audit"],
    calculation: "승인된 사진 ÷ 게시 동의 사진(기간 안에 찍힌 사진)",
    unit: "rate",
    grain: "사진",
    population: "게시 동의 사진",
    exclusions: "없음",
    missing: "동의 사진이 없으면 「계산 불가」",
    limitations: "아직 검수 대기 중인 사진이 있으면 낮게 나옴.",
    test: "analytics-advanced: wallConversion",
  }),
  M({
    id: "wall_display_rate",
    name: "승인된 사진의 송출 확인 비율",
    description: "승인된 사진 가운데 등록된 미디어월 화면이 띄웠다고 보고한 비율.",
    sources: ["events"],
    calculation: "송출 확인 사진 ÷ 승인 사진",
    unit: "rate",
    grain: "사진",
    population: "승인 사진",
    exclusions: "없음",
    missing: "보고하는 화면이 없으면 「측정 불가」",
    limitations: "공개 주소 화면(현장 LED)은 보고하지 않아 실제보다 낮게 나옴.",
    test: "analytics-advanced: wallConversion",
  }),
  M({
    id: "daily_variation",
    name: "날마다 들쭉날쭉한 정도",
    description:
      "사진이 있던 날들의 하루 사진 수가 얼마나 고르지 않은지(변동계수). 0.3 이하면 대체로 고르고, 1에 가까우면 날마다 크게 다름.",
    sources: ["photos"],
    calculation: "하루 사진 수의 표준편차 ÷ 평균(사진이 있던 날 3일 이상)",
    unit: "count",
    grain: "일",
    population: "사진이 1장 이상 있던 날",
    exclusions: "사진이 없던 날",
    missing: "사진이 있던 날이 3일 미만이면 「계산 불가」",
    limitations: "요일·날씨·행사 일정의 영향을 구분하지 않음.",
    test: "analytics-advanced: dayProfile",
  }),
  M({
    id: "people_total",
    name: "촬영 인원(추정)",
    description:
      "서버가 저장된 사진을 컷마다 보고 센 얼굴 수의 합(D150). 사진 한 장의 인원은 가장 많이 나온 컷의 얼굴 수. 같은 사람이 두 번 찍으면 두 번 세므로 방문객 수가 아니라 연인원이다.",
    sources: ["events", "photos"],
    calculation:
      "기간 안에 찍힌 사진의 photo_people_counted.people 합(사진마다 1건, 컷별 얼굴 수의 최댓값)",
    unit: "count",
    grain: "사진",
    population: "분석이 끝난 사진(부스 + 휴대폰)",
    exclusions: "아직 분석하지 않은 사진, 이미지가 지워졌거나 틀을 알 수 없어 분석하지 못한 사진",
    missing:
      "분석한 사진이 없으면 「계산 불가」. 분석 비율(people_coverage)을 함께 봐야 한다. 0명 사진도 그대로 0으로 더한다.",
    limitations:
      "얼굴 검출기(YuNet)의 추정이다. 뒤돈 사람·가린 얼굴·아주 작은 얼굴은 빠지고, 얼굴 그림이 사람으로 셀 수 있다. 사람을 구별하지 않으므로 고유 방문객 수는 알 수 없다.",
    test: "analytics-people: people",
  }),
  M({
    id: "people_per_photo",
    name: "사진당 인원",
    description: "분석한 사진 한 장에 평균 몇 명이 찍혔나.",
    sources: ["events"],
    calculation: "촬영 인원 합 ÷ 분석한 사진 수",
    numerator: "촬영 인원 합",
    denominator: "분석한 사진 수",
    unit: "count",
    grain: "사진",
    population: "분석이 끝난 사진",
    exclusions: "분석하지 못한 사진",
    missing: "분석한 사진이 없으면 「계산 불가」",
    limitations: "촬영 인원(추정)과 같은 검출 한계.",
    test: "analytics-people: people",
  }),
  M({
    id: "people_coverage",
    name: "인원 분석 비율",
    description:
      "기간 안에 찍힌 사진 가운데 서버가 인원을 센 비율. 100%가 아니면 촬영 인원은 그만큼 적게 나온다.",
    sources: ["events", "photos"],
    calculation:
      "photo_people_counted가 있는 사진 ÷ 기간 안의 사진 행(분석 전에 삭제된 사진은 셀 수 없어 빼고 따로 표시)",
    numerator: "분석한 사진",
    denominator: "기간 안의 사진 행",
    unit: "rate",
    grain: "사진",
    population: "전체 사진 행",
    exclusions: "없음",
    missing: "사진이 없으면 「계산 불가」",
    limitations:
      "분석은 배경에서 몇 장씩 차례로 한다(부스 heartbeat, 이 화면, 허브 타이머). 막 찍은 사진은 잠시 분석 전으로 남는다. 이미지가 이미 지워진 사진은 분석할 수 없다.",
    test: "analytics-people: people",
  }),
];

/**
 * How to read an overview number in one line, and which way is better. `better` is null where
 * a number is neither good nor bad by itself (a count of photos is not a target).
 */
export const READING: Record<string, { plain: string; better: "up" | "down" | null }> = {
  sessions_started: {
    plain: "부스 첫 화면을 눌러 시작한 횟수(사람 수가 아니라 이용 횟수).",
    better: null,
  },
  sessions_completed: { plain: "그중 QR 화면까지 간 횟수.", better: null },
  capture_completion_rate: { plain: "촬영을 시작한 뒤 4컷을 끝까지 찍은 비율.", better: "up" },
  photos_stored: { plain: "서버에 실제로 저장된 완성 사진 수.", better: null },
  people_total: {
    plain: "저장된 사진에서 서버가 센 사람 수의 합(같은 사람이 두 번 찍으면 2명).",
    better: null,
  },
  qr_success_rate: { plain: "사진을 고른 뒤 QR이 정상으로 나온 비율.", better: "up" },
  page_open_rate: { plain: "QR을 받은 사진을 손님이 휴대폰으로 열어 본 비율.", better: "up" },
  image_served_photos: {
    plain: "사진 파일이 손님 휴대폰으로 나간 사진 수(저장 여부는 모름).",
    better: null,
  },
  wall_consent_rate: { plain: "미디어월 질문에 「네」라고 답한 비율.", better: null },
  wall_approved: { plain: "미디어월에 올라가도 된다고 승인된 사진 수.", better: null },
  wall_confirmed: { plain: "등록된 미디어월 화면이 실제로 띄웠다고 보고한 사진 수.", better: null },
  session_error_rate: {
    plain: "카메라·업로드·QR 오류가 한 번이라도 난 세션 비율.",
    better: "down",
  },
  session_duration: { plain: "시작부터 QR까지 보통 걸리는 시간(중앙값).", better: null },
  kiosks_active: { plain: "지금 2분 안에 신호가 온 키오스크 수.", better: null },
};

export const METRIC_BY_ID = new Map(METRICS.map((m) => [m.id, m]));
