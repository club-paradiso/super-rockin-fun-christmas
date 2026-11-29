-- Review alerts to Telegram (lib/notify, 2026-11-29): which photos were announced, when, and the
-- last failure. Telemetry only: no photo state depends on it, and nothing here can approve,
-- hide or delete a photo. Codes and times only (never a token, a message text or a chat id).
-- Also the staff setting 「검수 재알림 대기 시간」 (event_settings.review_alert_minutes) and its
-- audited function. `ftl_settings_update` is left exactly as it is, so code and migration can go
-- out in either order: without this migration alerts read the default (5 minutes), and saving
-- the setting or recording an alert fails with a code shown on /admin. Re-runnable.

alter table public.event_settings
  add column if not exists review_alert_minutes integer not null default 5
    check (review_alert_minutes between 1 and 120);

-- Stores the wait and writes the audit row in the same transaction.
create or replace function public.ftl_settings_set_review_alert_minutes(
  p_minutes integer,
  p_actor_id uuid
) returns setof public.event_settings
language plpgsql set search_path = '' as $$
declare
  v_old public.event_settings;
  v_row public.event_settings;
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 120 then
    raise exception 'p_minutes must be 1..120';
  end if;
  select * into v_old from public.event_settings where id = 1 for update;
  update public.event_settings
     set review_alert_minutes = p_minutes,
         updated_at = now(),
         updated_by = p_actor_id
   where id = 1
  returning * into v_row;
  insert into public.audit_events (actor_type, actor_id, action, subject_type, subject_id, from_state, to_state)
  values ('staff', p_actor_id, 'update_settings', 'settings', 'event',
          jsonb_build_object('review_alert_minutes', v_old.review_alert_minutes)::text,
          jsonb_build_object('review_alert_minutes', v_row.review_alert_minutes)::text);
  return next v_row;
end $$;

create table if not exists public.review_alerts (
  photo_id uuid primary key references public.photos (id) on delete cascade,
  sends integer not null default 0 check (sends >= 0),
  first_sent_at timestamptz,
  last_sent_at timestamptz,
  -- The last time a sender took this photo (the compare-and-set column of the claim below).
  last_attempt_at timestamptz not null,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  last_error_at timestamptz
);

create index if not exists review_alerts_last_sent_idx on public.review_alerts (last_sent_at desc);
create index if not exists review_alerts_last_error_idx on public.review_alerts (last_error_at desc);

-- Server only (service role). No policies: anon and authenticated see nothing.
alter table public.review_alerts enable row level security;
revoke all on table public.review_alerts from public, anon, authenticated;
grant select, insert, update on table public.review_alerts to service_role;

-- One sender per photo: true for the caller that inserted the row (p_expected null) or moved
-- last_attempt_at from exactly p_expected; false for everyone else.
create or replace function public.ftl_review_alert_claim(
  p_photo_id uuid,
  p_expected timestamptz,
  p_now timestamptz
) returns boolean
language plpgsql set search_path = '' as $$
declare
  v_n integer;
begin
  if p_expected is null then
    insert into public.review_alerts (photo_id, last_attempt_at)
    values (p_photo_id, p_now)
    on conflict (photo_id) do nothing;
  else
    update public.review_alerts
       set last_attempt_at = p_now
     where photo_id = p_photo_id and last_attempt_at = p_expected;
  end if;
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

create or replace function public.ftl_review_alert_record(
  p_photo_id uuid,
  p_ok boolean,
  p_code text,
  p_at timestamptz
) returns void
language plpgsql set search_path = '' as $$
begin
  if p_ok then
    update public.review_alerts
       set sends = sends + 1,
           first_sent_at = coalesce(first_sent_at, p_at),
           last_sent_at = p_at
     where photo_id = p_photo_id;
  else
    update public.review_alerts
       set last_error_code = p_code,
           last_error_at = p_at
     where photo_id = p_photo_id;
  end if;
end $$;

-- ── least privilege ───────────────────────────────────────────────────────────────────────────
revoke all on function public.ftl_settings_set_review_alert_minutes(integer, uuid) from public, anon, authenticated;
grant execute on function public.ftl_settings_set_review_alert_minutes(integer, uuid) to service_role;
revoke all on function public.ftl_review_alert_claim(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.ftl_review_alert_claim(uuid, timestamptz, timestamptz) to service_role;
revoke all on function public.ftl_review_alert_record(uuid, boolean, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ftl_review_alert_record(uuid, boolean, text, timestamptz) to service_role;
