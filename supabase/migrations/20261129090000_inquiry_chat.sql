-- STUDIO SHALOM — 문의 채팅 (/help, docs/HELP_CHAT.md). Re-runnable, like every migration.
--
-- FAQ entries, visitor conversations and their messages, which Telegram message belongs to which
-- conversation, a short list of failures for staff, and a per-day count of model calls.
-- Nothing here names a visitor: no name, phone, e-mail or account. A conversation is reached by
-- a link token of which only the SHA-256 is stored. Screenshots a visitor attaches live in the
-- private photo bucket under inquiry/<conversation>/…; this schema holds their paths only.
--
-- Every table is RLS-locked and revoked from anon/authenticated: only the Next.js server (service
-- role) touches them. Existing tables and functions are not changed.

create table if not exists public.inquiry_faqs (
  id          text primary key check (id ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  sort        integer not null default 0,
  hidden      boolean not null default false,
  question_ko text not null check (char_length(question_ko) between 1 and 200),
  question_en text not null default '' check (char_length(question_en) <= 300),
  -- Empty = not known yet: the page tells the visitor to ask staff.
  answer_ko   text not null default '' check (char_length(answer_ko) <= 3000),
  answer_en   text not null default '' check (char_length(answer_en) <= 4000),
  updated_at  timestamptz not null default now(),
  updated_by  text not null default 'seed'
);

create table if not exists public.inquiry_threads (
  id              uuid primary key,
  number          bigint generated always as identity unique,
  token_hash      text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  lang            text not null check (lang in ('ko', 'en')),
  status          text not null default 'open'
                  check (status in ('open', 'waiting', 'active', 'closed')),
  reason          text check (reason in
                  ('button', 'out_of_scope', 'photo_delete', 'privacy', 'complaint', 'incident')),
  misses          integer not null default 0,
  deletion        jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  last_visitor_at timestamptz,
  handoff_at      timestamptz,
  first_staff_at  timestamptz,
  reminded_at     timestamptz,
  closed_at       timestamptz
);

create index if not exists inquiry_threads_recent on public.inquiry_threads (updated_at desc);
create index if not exists inquiry_threads_waiting
  on public.inquiry_threads (handoff_at) where status = 'waiting' and reminded_at is null;

create table if not exists public.inquiry_messages (
  id              bigint generated always as identity primary key,
  thread_id       uuid not null references public.inquiry_threads(id) on delete cascade,
  role            text not null check (role in ('visitor', 'bot', 'staff', 'system', 'note')),
  kind            text not null default 'text' check (kind in ('text', 'image')),
  body            text not null default '' check (char_length(body) <= 4000),
  faq_ids         text[] not null default '{}',
  code            text,
  attachment_path text,
  source          text not null check (source in ('web', 'faq', 'ai', 'telegram', 'admin', 'system')),
  staff_label     text,
  -- A delivery that may repeat (a Telegram update) is stored once.
  external_id     text unique,
  created_at      timestamptz not null default now()
);

create index if not exists inquiry_messages_thread on public.inquiry_messages (thread_id, id);

create table if not exists public.inquiry_alerts (
  chat_id    text not null,
  message_id bigint not null,
  thread_id  uuid not null references public.inquiry_threads(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (chat_id, message_id)
);

create table if not exists public.inquiry_incidents (
  id        bigint generated always as identity primary key,
  kind      text not null check (kind in ('ai_error', 'telegram_error')),
  code      text not null check (char_length(code) <= 80),
  thread_id uuid,
  at        timestamptz not null default now()
);

create index if not exists inquiry_incidents_at on public.inquiry_incidents (at desc);

create table if not exists public.inquiry_usage (
  day      date primary key,
  ai_calls integer not null default 0
);

alter table public.inquiry_faqs enable row level security;
alter table public.inquiry_threads enable row level security;
alter table public.inquiry_messages enable row level security;
alter table public.inquiry_alerts enable row level security;
alter table public.inquiry_incidents enable row level security;
alter table public.inquiry_usage enable row level security;
revoke all on table public.inquiry_faqs, public.inquiry_threads, public.inquiry_messages,
  public.inquiry_alerts, public.inquiry_incidents, public.inquiry_usage
  from public, anon, authenticated;
grant select, insert, update, delete on table public.inquiry_faqs, public.inquiry_threads,
  public.inquiry_messages, public.inquiry_alerts, public.inquiry_incidents, public.inquiry_usage
  to service_role;

-- One message and the conversation's "last touched" time together. Nothing comes back when the
-- external id was already stored (the same Telegram update delivered twice).
create or replace function public.ftl_inquiry_add_message(
  p_thread_id uuid,
  p_role text,
  p_kind text,
  p_body text,
  p_faq_ids text[],
  p_code text,
  p_attachment_path text,
  p_source text,
  p_staff_label text,
  p_external_id text,
  p_now timestamptz
) returns setof public.inquiry_messages
language plpgsql
as $$
declare
  v_row public.inquiry_messages;
begin
  insert into public.inquiry_messages
    (thread_id, role, kind, body, faq_ids, code, attachment_path, source, staff_label, external_id, created_at)
  values
    (p_thread_id, p_role, p_kind, p_body, coalesce(p_faq_ids, '{}'), p_code, p_attachment_path,
     p_source, p_staff_label, p_external_id, p_now)
  on conflict (external_id) do nothing
  returning * into v_row;
  if v_row.id is null then
    return;
  end if;
  update public.inquiry_threads set updated_at = p_now where id = p_thread_id;
  return next v_row;
end $$;

-- A reminder is claimed once: whoever asks first gets the conversation, nobody else does.
create or replace function public.ftl_inquiry_claim_reminders(
  p_before timestamptz,
  p_now timestamptz
) returns setof public.inquiry_threads
language sql
as $$
  update public.inquiry_threads
     set reminded_at = p_now
   where status = 'waiting' and reminded_at is null and handoff_at < p_before
  returning *;
$$;

create or replace function public.ftl_inquiry_bump_usage(p_day date) returns integer
language sql
as $$
  insert into public.inquiry_usage (day, ai_calls) values (p_day, 1)
  on conflict (day) do update set ai_calls = public.inquiry_usage.ai_calls + 1
  returning ai_calls;
$$;

-- Retention: conversations last touched before p_before go, with their messages and alert links
-- (cascade). The screenshot paths come back so the server can remove the objects.
create or replace function public.ftl_inquiry_purge(p_before timestamptz)
returns table (threads integer, attachments text[])
language plpgsql
as $$
declare
  v_paths text[];
  v_count integer;
begin
  select coalesce(array_agg(m.attachment_path), '{}') into v_paths
    from public.inquiry_messages m
    join public.inquiry_threads t on t.id = m.thread_id
   where t.updated_at < p_before and m.attachment_path is not null;
  delete from public.inquiry_threads where updated_at < p_before;
  get diagnostics v_count = row_count;
  delete from public.inquiry_incidents where at < p_before;
  delete from public.inquiry_usage where day < (p_before at time zone 'Asia/Seoul')::date;
  return query select v_count, v_paths;
end $$;

revoke all on function public.ftl_inquiry_add_message(uuid, text, text, text, text[], text, text, text, text, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.ftl_inquiry_claim_reminders(timestamptz, timestamptz)
  from public, anon, authenticated;
revoke all on function public.ftl_inquiry_bump_usage(date) from public, anon, authenticated;
revoke all on function public.ftl_inquiry_purge(timestamptz) from public, anon, authenticated;
grant execute on function public.ftl_inquiry_add_message(uuid, text, text, text, text[], text, text, text, text, text, timestamptz)
  to service_role;
grant execute on function public.ftl_inquiry_claim_reminders(timestamptz, timestamptz) to service_role;
grant execute on function public.ftl_inquiry_bump_usage(date) to service_role;
grant execute on function public.ftl_inquiry_purge(timestamptz) to service_role;
