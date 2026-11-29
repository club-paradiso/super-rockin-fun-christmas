import type { DeletionSlot } from "@/config/inquiry";
import type { BlockReason } from "./filter";
import type { HandoffReason, InquiryLang, SystemCode } from "./types";

/**
 * Every string a visitor reads on /help, in Korean and English (the two languages of this page;
 * the booth's own copy is lib/kiosk/copy.ts). Short sentences, 해요체, one thing per line:
 * the readers include elderly guests. Never hard-code visitor copy in a component.
 */
export interface HelpCopy {
  langName: string;
  pageTitle: string;
  heading: string;
  lead: string;
  faqTitle: string;
  faqMore: string;
  faqLess: string;
  /** Shown instead of an empty FAQ answer. */
  askStaff: string;
  related: string;
  inputLabel: string;
  inputPlaceholder: string;
  send: string;
  sending: string;
  handoff: string;
  handoffDone: string;
  offHours: string;
  privacy: string;
  you: string;
  bot: string;
  staff: string;
  status: { waiting: string; active: string; closed: string };
  number: (n: number) => string;
  system: Record<SystemCode, string>;
  blocked: Record<BlockReason, string>;
  errors: {
    rate: string;
    network: string;
    closed: string;
    busy: string;
    image: string;
    tooMany: string;
  };
  deletion: {
    title: string;
    lead: string;
    date: string;
    dateUnknown: string;
    slot: string;
    slots: Record<DeletionSlot, string>;
    note: string;
    notePlaceholder: string;
    attach: string;
    attached: string;
    submit: string;
    sent: string;
  };
  imageSent: string;
  newChat: string;
  copyLink: string;
  copied: string;
  linkHint: string;
}

export const HELP_COPY: Record<InquiryLang, HelpCopy> = {
  ko: {
    langName: "한국어",
    pageTitle: "문의",
    heading: "무엇을 도와드릴까요?",
    lead: "궁금한 것을 누르거나, 아래에 적어 주세요.",
    faqTitle: "자주 묻는 질문",
    faqMore: "자주 묻는 질문 보기",
    faqLess: "자주 묻는 질문 접기",
    askStaff: "이 내용은 스태프에게 문의해 주세요. 아래 「상담사 연결」을 누르면 돼요.",
    related: "관련 안내",
    inputLabel: "질문 적기",
    inputPlaceholder: "궁금한 점을 적어 주세요",
    send: "보내기",
    sending: "보내는 중",
    handoff: "상담사 연결",
    handoffDone: "상담사를 불렀어요",
    offHours: "지금은 운영 시간이 아니에요. 답변이 늦을 수 있어요.",
    privacy:
      "대화 내용은 상담 목적으로만 쓰고, 행사가 끝난 뒤 30일 안에 지워요. 이름·전화번호는 적지 마세요.",
    you: "나",
    bot: "자동 안내",
    staff: "STUDIO SHALOM 스태프",
    status: {
      waiting: "스태프를 부르고 있어요",
      active: "스태프와 연결됐어요",
      closed: "상담이 끝났어요",
    },
    number: (n) => `상담 번호 ${n}`,
    system: {
      handoff: "스태프를 불렀어요. 답이 오면 이 화면에 바로 보여요. 창을 닫지 말고 기다려 주세요.",
      handoff_delete:
        "요청이 접수됐어요. 스태프가 확인한 뒤 처리해요. 아래에 찍은 날짜와 시간을 알려 주세요.",
      checking: "확인 중이에요. 조금만 더 기다려 주세요.",
      closed: "상담이 끝났어요. 더 궁금한 점이 있으면 새 문의를 시작해 주세요.",
      ai_down:
        "지금은 자동 답변이 어려워요. 자주 묻는 질문을 눌러 보시거나 「상담사 연결」을 눌러 주세요.",
      out_of_scope:
        "이 질문은 자동 안내로 답하기 어려워요. 스태프에게 물어보시려면 「상담사 연결」을 눌러 주세요.",
      greeting: "안녕하세요. 궁금한 점을 적거나 자주 묻는 질문을 눌러 주세요.",
      deletion_received: "알려 주신 내용을 스태프에게 전달했어요.",
    },
    blocked: {
      empty: "내용을 적어 주세요.",
      too_long: "500자 안으로 적어 주세요.",
      abuse: "이 메시지는 보낼 수 없어요. 표현을 바꿔 다시 적어 주세요.",
      link: "링크는 보낼 수 없어요. 글로 적어 주세요.",
      spam: "같은 내용은 여러 번 보낼 수 없어요.",
    },
    errors: {
      rate: "메시지를 너무 빨리 보내고 있어요. 잠시 뒤에 다시 보내 주세요.",
      network: "보내지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.",
      closed: "끝난 상담이에요. 새 문의를 시작해 주세요.",
      busy: "지금은 문의가 많아요. 잠시 뒤에 다시 시도해 주세요.",
      image: "이 사진은 열 수 없어요. 다른 사진으로 해 주세요.",
      tooMany: "사진은 세 장까지 보낼 수 있어요.",
    },
    deletion: {
      title: "어떤 사진인지 알려 주세요",
      lead: "스태프가 사진을 찾을 수 있게 아는 만큼만 알려 주세요.",
      date: "찍은 날짜",
      dateUnknown: "날짜를 모르겠어요",
      slot: "찍은 시간",
      slots: {
        "18": "저녁 6시대",
        "19": "저녁 7시대",
        "20": "저녁 8시대",
        unknown: "잘 모르겠어요",
      },
      note: "사진 설명 (안 적어도 돼요)",
      notePlaceholder: "예: 빨간 체크 틀, 세 명이 찍었어요",
      attach: "사진 화면 캡처 첨부 (안 해도 돼요)",
      attached: "캡처를 첨부했어요",
      submit: "스태프에게 보내기",
      sent: "보냈어요. 스태프가 확인한 뒤 처리해요.",
    },
    imageSent: "캡처 사진을 보냈어요",
    newChat: "새 문의 시작",
    copyLink: "이 상담 링크 복사",
    copied: "복사했어요",
    linkHint: "같은 휴대폰으로 다시 열면 이 대화가 이어져요.",
  },
  en: {
    langName: "English",
    pageTitle: "Help",
    heading: "How can we help?",
    lead: "Tap a question, or type yours below.",
    faqTitle: "Common questions",
    faqMore: "Show common questions",
    faqLess: "Hide common questions",
    askStaff: "Please ask our staff about this. Tap “Talk to staff” below.",
    related: "Related",
    inputLabel: "Type your question",
    inputPlaceholder: "Type your question",
    send: "Send",
    sending: "Sending",
    handoff: "Talk to staff",
    handoffDone: "Staff have been called",
    offHours: "We are closed right now. Answers may be slow.",
    privacy:
      "This chat is used only to help you and is deleted within 30 days after the event ends. Please do not write your name or phone number.",
    you: "You",
    bot: "Auto reply",
    staff: "STUDIO SHALOM staff",
    status: {
      waiting: "Calling a staff member",
      active: "Connected to staff",
      closed: "This chat has ended",
    },
    number: (n) => `Chat no. ${n}`,
    system: {
      handoff:
        "We have called a staff member. The answer will appear here. Please keep this page open.",
      handoff_delete:
        "Your request has been received. A staff member will check and handle it. Please tell us the day and time below.",
      checking: "We are checking. Please wait a little longer.",
      closed: "This chat has ended. If you have another question, please start a new one.",
      ai_down:
        "Automatic answers are not available right now. Tap a common question, or tap “Talk to staff”.",
      out_of_scope:
        "The automatic helper cannot answer this. To ask our staff, tap “Talk to staff”.",
      greeting: "Hello. Type your question or tap a common question.",
      deletion_received: "We passed your details to our staff.",
    },
    blocked: {
      empty: "Please type a message.",
      too_long: "Please keep it under 500 characters.",
      abuse: "This message cannot be sent. Please rephrase it.",
      link: "Links cannot be sent. Please describe it in words.",
      spam: "The same message cannot be sent again and again.",
    },
    errors: {
      rate: "You are sending messages too quickly. Please try again in a moment.",
      network: "Could not send. Check your connection and tap again.",
      closed: "This chat has ended. Please start a new one.",
      busy: "We are busy right now. Please try again in a moment.",
      image: "This picture cannot be opened. Please try another one.",
      tooMany: "You can send up to three pictures.",
    },
    deletion: {
      title: "Tell us which photo",
      lead: "Tell us what you know so our staff can find it.",
      date: "Day it was taken",
      dateUnknown: "I don't know the day",
      slot: "Time it was taken",
      slots: { "18": "6 pm – 7 pm", "19": "7 pm – 8 pm", "20": "8 pm – 9 pm", unknown: "Not sure" },
      note: "Describe the photo (optional)",
      notePlaceholder: "e.g. red plaid frame, three people",
      attach: "Attach a screenshot of the photo (optional)",
      attached: "Screenshot attached",
      submit: "Send to staff",
      sent: "Sent. A staff member will check and handle it.",
    },
    imageSent: "Screenshot sent",
    newChat: "Start a new chat",
    copyLink: "Copy this chat link",
    copied: "Copied",
    linkHint: "Open this page again on the same phone and the chat continues.",
  },
};

/** Staff read Korean: Telegram alerts and the console. */
export const REASON_KO: Record<HandoffReason, string> = {
  button: "상담사 연결 버튼",
  out_of_scope: "FAQ에 없는 질문 2회",
  photo_delete: "사진 삭제 요청",
  privacy: "개인정보 문의",
  complaint: "불만",
  incident: "고장·분실·부상",
};

export const SLOT_KO: Record<DeletionSlot, string> = {
  "18": "18시대",
  "19": "19시대",
  "20": "20시대",
  unknown: "시간 모름",
};
