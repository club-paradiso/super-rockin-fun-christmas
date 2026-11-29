import type { InquiryLang } from "@/lib/inquiry/types";

/**
 * The FAQ a new deployment starts with. This is seed data, not the FAQ itself: it is copied into
 * the store once (lib/inquiry/service.ts `faqs`), and from then on staff edit it in /admin → FAQ.
 * Changing this file does not change a deployment that already has its FAQ.
 *
 * Every answer states only what the code, a config file or the organiser's brief says. The
 * source is written beside each entry. Where nothing says it (cost, where the booth stands) the
 * answer is EMPTY: the page then tells the visitor to ask staff, and staff can fill it in.
 * Never write an answer here from memory or from what "is usually the case".
 */
export interface SeedFaq {
  id: string;
  question: Record<InquiryLang, string>;
  answer: Record<InquiryLang, string>;
  /** Where the answer comes from. Not shown to anyone; kept for the next person who edits it. */
  source: string;
}

export const SEED_FAQS: readonly SeedFaq[] = [
  {
    id: "hours",
    source: "Organiser's brief, 2026-11-29. Not in code: the wall's hours are a staff setting.",
    question: { ko: "운영 시간이 언제예요?", en: "What are the opening hours?" },
    answer: {
      ko: "사진 촬영과 미디어월은 매일 저녁 6시부터 9시까지 해요. 주일(일요일)은 쉬어요. 낮에는 안내만 해요.",
      en: "The photo booth and the media wall are open every evening from 6 pm to 9 pm. They are closed on Sundays. During the day there is information only.",
    },
  },
  {
    id: "period",
    source: "Organiser's brief, 2026-11-29 (docs/ARCHITECTURE.md:26 has an older proposal).",
    question: { ko: "행사는 언제까지 해요?", en: "How long does the event run?" },
    answer: {
      ko: "CHRISTMAS VILLAGE 2026은 2026년 11월 28일부터 12월 21일까지예요.",
      en: "CHRISTMAS VILLAGE 2026 runs from November 28 to December 21, 2026.",
    },
  },
  {
    id: "shoot",
    source:
      "lib/kiosk/machine.ts phases; config/kiosk.ts (4 shots, 5 s); lib/kiosk/copy.ts (button names).",
    question: { ko: "사진은 어떻게 찍어요?", en: "How do I take a photo?" },
    answer: {
      ko: "1. 부스 화면을 눌러 시작해요.\n2. 마음에 드는 틀을 한 번 눌러요.\n3. 색이나 문구를 고르고 「이대로 찍기」를 눌러요.\n4. 5초씩 세고 네 번 찍어요.\n5. 틀에 넣을 사진을 고르고 「이 사진으로 완성하기」를 눌러요.\n6. 미디어월에 띄울지 답하면 QR이 나와요.",
      en: "1. Tap the booth screen to start.\n2. Tap the frame you like.\n3. Choose a colour or caption and tap “Start shooting”.\n4. It counts 5 seconds and takes four photos.\n5. Choose the photos for the frame and tap “Finish with these”.\n6. Answer the media wall question and the QR code appears.",
    },
  },
  {
    id: "retake",
    source: "config/kiosk.ts:15-19 (no retake); lib/kiosk/copy.ts select + home confirm text.",
    question: { ko: "다시 찍을 수 있어요?", en: "Can I retake a photo?" },
    answer: {
      ko: "다시 찍기는 없어요. 네 번 찍은 뒤에 틀에 넣을 사진과 순서를 고를 수 있어요. 「처음으로」를 누르면 그때까지 찍은 사진은 지워지고 저장되지 않아요.",
      en: "There is no retake. After the four shots you choose which photos go in the frame and in what order. If you tap “Start over”, the photos taken so far are deleted and not saved.",
    },
  },
  {
    id: "frames",
    source: "config/frames/v2.ts OFFERED_CARDS (five cards) and their options; copy.ts labels.",
    question: { ko: "틀은 어떤 게 있어요?", en: "Which frames are there?" },
    answer: {
      ko: "다섯 가지예요: 필름, 폴라로이드 1컷, 체크 2컷, 35mm 필름 4컷, 밈 4컷. 틀을 누른 다음 색·문구·밈을 고를 수 있어요. 찍은 뒤에는 틀을 바꿀 수 없어요.",
      en: "There are five: Film, Polaroid (1 shot), Plaid (2 shots), 35mm film (4 shots) and Meme (4 shots). After tapping a frame you choose its colour, caption or meme. The frame cannot be changed after shooting.",
    },
  },
  {
    id: "get-photo",
    source:
      "app/p/[token]/page.tsx, save-photo.tsx, open-in-browser.tsx, lib/guest/save-env.ts. The page itself shows the last day the link opens.",
    question: { ko: "찍은 사진은 어떻게 받아요?", en: "How do I get my photo?" },
    answer: {
      ko: "촬영이 끝나면 부스 화면에 QR이 나와요. 휴대폰 카메라로 QR을 비추면 사진 화면이 열리고, 「사진 저장하기」를 누르면 돼요.\n아이폰은 공유 메뉴에서 ‘이미지 저장’을 눌러요. 갤럭시는 갤러리의 ‘다운로드’ 앨범에 저장돼요.\n카카오톡 같은 앱 안에서 열면 저장이 잘 안 될 수 있어요. Safari나 인터넷 앱으로 열어 주세요.\n언제까지 열 수 있는지 그 화면에 날짜가 적혀 있어요. 받은 날 바로 저장해 주세요.",
      en: "When you finish, a QR code appears on the booth screen. Point your phone camera at it, the photo page opens, and you tap “사진 저장하기” (Save photo).\nOn iPhone choose “Save Image” in the share menu. On Android it is saved in the gallery's Download album.\nInside an app such as KakaoTalk saving may not work: open the page in Safari or your browser app.\nThe page shows the last day the link works. Please save your photo the same day.",
    },
  },
  {
    id: "qr-missed",
    source:
      "config/kiosk.ts (QR screen resets by itself); app/p/[token]/not-found.tsx; components/admin/qr-recovery.tsx (staff can find a session).",
    question: {
      ko: "QR을 못 찍었어요 / 링크가 안 열려요",
      en: "I missed the QR code / my link does not open",
    },
    answer: {
      ko: "QR 화면은 잠시 뒤 처음 화면으로 돌아가요. QR을 못 찍으셨다면 스태프에게 말씀해 주세요. 이 화면에서는 「상담사 연결」을 누르고 찍은 날짜와 시간대를 알려 주세요.\n‘사진을 찾을 수 없어요’가 보이면 보관 기간이 지났거나 주소가 잘못된 거예요.",
      en: "The QR screen goes back to the start after a short while. If you missed it, please tell a staff member, or tap “Talk to staff” here and tell us the day and time you took the photo.\nIf you see “사진을 찾을 수 없어요” (photo not found), the storage period has ended or the address is wrong.",
    },
  },
  {
    id: "print",
    source: "CLAUDE.md non-negotiable: no printing; delivery is QR to the guest's phone.",
    question: { ko: "사진을 인쇄해 주나요?", en: "Do you print the photos?" },
    answer: {
      ko: "인쇄는 하지 않아요. 사진은 QR로 휴대폰에 받아요.",
      en: "No, there is no printing. You get your photo on your phone with the QR code.",
    },
  },
  {
    id: "wall",
    source:
      "lib/kiosk/copy.ts consent + delivery.review* lines; lib/ops/moderation.ts (PENDING then approval).",
    question: {
      ko: "미디어월에는 어떻게 올라가요?",
      en: "How does a photo get on the media wall?",
    },
    answer: {
      ko: "촬영 마지막에 “이 사진을 미디어월에 띄워도 될까요?”라고 물어요.\n「네, 띄워주세요」를 누르면 확인을 거쳐 화면에 걸려요. 확인이 조금 늦어질 수도 있어요.\n「아니요, 저만 볼게요」를 눌러도 사진은 똑같이 받을 수 있고, 미디어월에는 나오지 않아요.",
      en: "At the end the booth asks “Can we show this photo on the media wall?”\nIf you tap “Yes, show it”, the photo is checked and then shown. The check can take a little while.\nIf you tap “No, just for me”, you still get your photo and it is not shown on the wall.",
    },
  },
  {
    id: "wall-remove",
    source:
      "lib/kiosk/copy.ts consent note (a volunteer takes it down); app/p/[token]/page.tsx; staff hide/delete in /admin/photos.",
    question: {
      ko: "미디어월에서 제 사진을 내리고 싶어요",
      en: "I want my photo taken off the media wall",
    },
    answer: {
      ko: "안내 봉사자나 부스 직원에게 말씀하시면 내려 드려요. 이 화면에서는 「상담사 연결」을 누르고 찍은 날짜와 시간대를 알려 주세요. 스태프가 확인한 뒤 처리해요.",
      en: "Tell a volunteer or booth staff and we will take it down. Here, tap “Talk to staff” and tell us the day and time you took the photo. A staff member checks and handles it.",
    },
  },
  {
    id: "phone-photo",
    source:
      "lib/kiosk/copy.ts mobile steps; config/mobile.ts (15 min, one picture per QR); settings.mobileUpload is off by default.",
    question: {
      ko: "휴대폰에 있는 사진으로 참여할 수 있어요?",
      en: "Can I join with a photo from my phone?",
    },
    answer: {
      ko: "부스 첫 화면에 「내 사진으로 참여하기」 버튼이 보일 때만 할 수 있어요. 버튼이 없으면 지금은 받지 않는 거예요.\n1. 버튼을 누르면 나오는 QR을 휴대폰으로 찍고 틀을 골라요.\n2. 사진을 틀의 칸 수만큼, 들어갈 순서대로 골라요.\n3. 미디어월 공개 여부를 고르고 완성 사진을 저장해요.\nQR 하나로 사진 한 장, 15분 안에 써야 해요.",
      en: "Only when the booth's first screen shows the “Share a photo from your phone” button. If the button is not there, it is not open right now.\n1. Tap it, scan the QR code with your phone and choose a frame.\n2. Choose as many photos as the frame holds, in order.\n3. Choose whether to show it on the media wall and save the finished picture.\nOne QR code makes one picture and must be used within 15 minutes.",
    },
  },
  {
    id: "video",
    source: "lib/kiosk/copy.ts video note; app/p/[token]/page.tsx 촬영 영상 (best effort, D72).",
    question: { ko: "촬영 영상도 받을 수 있어요?", en: "Can I get the video too?" },
    answer: {
      ko: "촬영 과정이 소리 없는 짧은 영상으로도 저장돼요. QR로 연 사진 화면에 ‘촬영 영상’이 보이면 「영상 저장」으로 받을 수 있어요. 영상이 없는 경우도 있어요.",
      en: "A short silent clip of the session is saved too. If the photo page shows “촬영 영상” (session video), you can save it with “영상 저장”. Sometimes there is no video.",
    },
  },
  {
    id: "language",
    source: "lib/kiosk/copy.ts langs (ko, en, zh-Hans); the selector is on the booth cover.",
    question: { ko: "언어를 바꿀 수 있어요?", en: "Can I change the language?" },
    answer: {
      ko: "부스 첫 화면에서 한국어, English, 中文 중에 고를 수 있어요. 이 문의 화면은 위쪽 버튼으로 한국어와 English를 바꿔요.",
      en: "On the booth's first screen you can choose 한국어, English or 中文. On this help page, use the button at the top for Korean or English.",
    },
  },
  {
    id: "cost",
    source: "NOT IN CODE. Left empty on purpose: staff fill it in /admin → FAQ.",
    question: { ko: "비용이 있어요?", en: "Does it cost anything?" },
    answer: { ko: "", en: "" },
  },
  {
    id: "location",
    source: "NOT IN CODE. Left empty on purpose: staff fill it in /admin → FAQ.",
    question: { ko: "부스는 어디에 있어요?", en: "Where is the booth?" },
    answer: { ko: "", en: "" },
  },
  {
    id: "chat-privacy",
    source: "This feature: config/inquiry.ts retentionDaysAfterEvent; no contact details asked.",
    question: { ko: "이 대화는 어떻게 보관돼요?", en: "How is this chat stored?" },
    answer: {
      ko: "대화 내용은 상담 목적으로만 쓰고, 행사가 끝난 뒤 30일 안에 지워요. 이름이나 전화번호는 받지 않으니 적지 않으셔도 돼요.",
      en: "The chat is used only to help you and is deleted within 30 days after the event ends. We do not ask for your name or phone number, so please do not write them.",
    },
  },
];
