-- 문의 채팅 FAQ: the organiser moved the last day of CHRISTMAS VILLAGE 2026 from 12-21 to 12-25
-- (2026-11-29). A new database gets the same text from config/inquiry-faq.ts
-- (tests/unit/inquiry-faq-facts.test.ts holds the two together). Data only: no table, column or
-- function changes. Only a row nobody has edited (updated_by = 'seed') is rewritten: what staff
-- wrote in /admin → FAQ stays. Safe to run twice (the second run matches nothing).

update public.inquiry_faqs
   set answer_ko = 'CHRISTMAS VILLAGE 2026은 2026년 11월 28일부터 12월 25일까지예요.',
       answer_en = 'CHRISTMAS VILLAGE 2026 runs from November 28 to December 25, 2026.',
       updated_at = now(),
       updated_by = 'migration:20261129120000'
 where id = 'period' and updated_by = 'seed';
