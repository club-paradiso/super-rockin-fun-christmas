-- 문의 채팅 FAQ: what the organiser said on 2026-11-29, for a database that was seeded before it.
-- A new database gets the same text from config/inquiry-faq.ts (tests/unit/inquiry-faq-facts.test.ts
-- holds the two together). Data only: no table, column or function changes.
--
--   · 비용 없음, 위치는 제주성안교회 지하 1층 식당 옆 (both were empty: "ask staff").
--   · 「상담사 연결」 is no longer a button on every screen (D129): two answers that pointed at it
--     now point at 「문의하기」.
--   · 「내 사진으로 참여하기」 was abolished: its entry goes, edited or not.
--
-- Only rows nobody has edited (updated_by = 'seed') are rewritten: what staff wrote in /admin → FAQ
-- stays. Safe to run twice (the second run matches nothing).

update public.inquiry_faqs
   set answer_ko = '비용은 없어요. 무료예요.',
       answer_en = 'No. It is free.',
       updated_at = now(),
       updated_by = 'migration:20261129100000'
 where id = 'cost' and updated_by = 'seed';

update public.inquiry_faqs
   set answer_ko = '제주성안교회 지하 1층, 식당 옆에 있어요.',
       answer_en = 'On basement level 1 (B1) of Jeju Seongan Church, next to the dining hall.',
       updated_at = now(),
       updated_by = 'migration:20261129100000'
 where id = 'location' and updated_by = 'seed';

update public.inquiry_faqs
   set answer_ko = '안내 봉사자나 부스 직원에게 말씀하시면 내려 드려요. 이 문의 화면에서는 「문의하기」에 사진을 내려 달라고 적어 주세요. 스태프에게 바로 연결되고, 찍은 날짜와 시간대를 알려 주시면 확인한 뒤 처리해요.',
       answer_en = 'Tell a volunteer or booth staff and we will take it down. On this help page, open “Ask a question” and write that you want your photo taken down. You are connected to staff at once; tell us the day and time you took it, and a staff member checks and handles it.',
       updated_at = now(),
       updated_by = 'migration:20261129100000'
 where id = 'wall-remove' and updated_by = 'seed';

update public.inquiry_faqs
   set answer_ko = 'QR 화면은 잠시 뒤 처음 화면으로 돌아가요. QR을 못 찍으셨다면 스태프에게 말씀해 주세요. 이 문의 화면에서는 「문의하기」에 적어 주세요. 답으로 해결되지 않으면 「상담사 연결」을 누르고 찍은 날짜와 시간대를 알려 주세요.
‘사진을 찾을 수 없어요’가 보이면 보관 기간이 지났거나 주소가 잘못된 거예요.',
       answer_en = 'The QR screen goes back to the start after a short while. If you missed it, please tell a staff member. On this help page, open “Ask a question” and write it; if the answer does not solve it, tap “Talk to staff” and tell us the day and time you took the photo.
If you see “사진을 찾을 수 없어요” (photo not found), the storage period has ended or the address is wrong.',
       updated_at = now(),
       updated_by = 'migration:20261129100000'
 where id = 'qr-missed' and updated_by = 'seed';

delete from public.inquiry_faqs where id = 'phone-photo';
