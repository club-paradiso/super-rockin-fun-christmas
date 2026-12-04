-- 「등장 효과」 (D133): a 「지금 띄우기」 request may carry the entrance staff chose for it, and
-- records when staff last asked. `requested_at` keeps the first request's place in the queue for
-- an enrolled display, which acknowledges what it showed; the public wall address cannot
-- acknowledge anything, so it goes by `asked_at` (a short window, lib/wall/server.ts).
-- Additive: the two-argument function stays for code deployed before this migration.
-- (Code from before it deletes a fulfilled request instead of marking it; both are fine.)
alter table public.wall_show_now_queue
  add column if not exists asked_at timestamptz not null default clock_timestamp(),
  add column if not exists effect text,
  -- When an enrolled display reported it shown. A fulfilled request is kept a short while (the
  -- app removes it): the public address goes by `asked_at`, whatever a display reported.
  add column if not exists done_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'wall_show_now_queue_effect_check') then
    alter table public.wall_show_now_queue
      add constraint wall_show_now_queue_effect_check
      check (effect is null or effect ~ '^[a-z0-9-]{2,24}$');
  end if;
end $$;
-- Requests already waiting were asked when they were first made, not now.
update public.wall_show_now_queue set asked_at = requested_at where asked_at > requested_at;

-- Same locking and eligibility recheck as the two-argument function. A repeated request keeps
-- its place (`requested_at`) and takes the new time and effect. The request and its audit row
-- are atomic; the effect is a code (the app decides which codes it can play), never free text.
create or replace function public.ftl_wall_show_now(p_photo_id uuid, p_actor_id uuid, p_effect text)
returns jsonb language plpgsql set search_path = '' as $$
declare v_request public.wall_show_now_queue%rowtype;
begin
  perform 1 from public.photos
    where id = p_photo_id and moderation_status = 'APPROVED'
      and wall_consent and deleted_at is null and object_deleted_at is null
    for update;
  if not found then return null; end if;
  insert into public.wall_show_now_queue(photo_id, requested_by, effect)
    values (p_photo_id, p_actor_id, p_effect)
    on conflict (photo_id) do update
      set asked_at = clock_timestamp(), effect = excluded.effect,
          -- one already fulfilled starts again at the back; one still waiting keeps its place
          requested_at = case when public.wall_show_now_queue.done_at is null
            then public.wall_show_now_queue.requested_at else clock_timestamp() end,
          requested_by = case when public.wall_show_now_queue.done_at is null
            then public.wall_show_now_queue.requested_by else excluded.requested_by end,
          done_at = null
    returning * into v_request;
  insert into public.audit_events(actor_type, actor_id, action, subject_type, subject_id, details)
    values ('staff', p_actor_id, 'wall_show_now', 'photo', p_photo_id::text,
      case when p_effect is null then '{}'::jsonb else jsonb_build_object('effect', p_effect) end);
  return to_jsonb(v_request);
end $$;
revoke all on function public.ftl_wall_show_now(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.ftl_wall_show_now(uuid, uuid, text) to service_role;
grant update on public.wall_show_now_queue to service_role;
