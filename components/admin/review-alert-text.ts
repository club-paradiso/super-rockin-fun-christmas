/** Why alerts are off or failing, in words staff can act on. Codes only come from the server. */
export const ALERT_PROBLEM_KO: Record<string, string> = {
  not_configured:
    "텔레그램 알림이 설정되지 않았어요. 기술 담당이 TELEGRAM_BOT_TOKEN과 TELEGRAM_CHAT_ID를 넣어야 해요.",
  missing_token: "TELEGRAM_BOT_TOKEN이 비어 있어요.",
  missing_chat_id: "TELEGRAM_CHAT_ID가 비어 있어요.",
  bad_token: "TELEGRAM_BOT_TOKEN 모양이 맞지 않아요 (숫자:문자 형태여야 해요).",
  bad_chat_id: "TELEGRAM_CHAT_ID 모양이 맞지 않아요 (그룹은 -로 시작하는 숫자).",
  http_401: "봇 토큰이 틀렸거나 폐기됐어요. @BotFather에서 토큰을 확인해 주세요.",
  http_400: "채팅방을 찾지 못했어요. 채팅 ID와, 봇이 그 방에 들어가 있는지 확인해 주세요.",
  http_403: "봇이 그 방에서 내보내졌거나 차단됐어요. 봇을 다시 초대해 주세요.",
  http_429: "텔레그램이 잠시 전송을 막았어요 (너무 많이 보냄). 1분 뒤 다시 보내요.",
  timeout: "텔레그램 응답이 너무 늦었어요. 잠시 뒤 다시 보내요.",
  network: "인터넷 연결 문제로 텔레그램에 닿지 못했어요. 잠시 뒤 다시 보내요.",
  bad_response: "텔레그램 응답을 읽지 못했어요.",
  send_threw: "보내는 중에 오류가 났어요.",
  photo_list_failed: "검수 대기 사진 목록을 읽지 못했어요 (저장소 오류).",
  alert_read_failed: "알림 기록을 읽지 못했어요 (저장소 오류: 마이그레이션 확인).",
  alert_claim_failed: "알림 기록을 쓰지 못해 보내지 않았어요 (저장소 오류: 마이그레이션 확인).",
  alert_record_failed: "보냈지만 기록을 남기지 못했어요 (저장소 오류).",
  alert_status_failed: "알림 기록을 읽지 못했어요 (저장소 오류: 마이그레이션 확인).",
};

export const alertProblemText = (code: string) =>
  ALERT_PROBLEM_KO[code] ?? (code.startsWith("http_") ? `텔레그램이 거절했어요 (${code}).` : code);
