-- Review alerts to Telegram (lib/notify, 2026-11-29): which photos were announced, when, and the
-- last failure. Telemetry only: no photo state depends on it, and nothing here can approve,
-- hide or delete a photo. Codes and times only (never a token, a message text or a chat id).
-- Re-runnable.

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
revoke all on function public.ftl_review_alert_claim(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.ftl_review_alert_claim(uuid, timestamptz, timestamptz) to service_role;
revoke all on function public.ftl_review_alert_record(uuid, boolean, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ftl_review_alert_record(uuid, boolean, text, timestamptz) to service_role;
