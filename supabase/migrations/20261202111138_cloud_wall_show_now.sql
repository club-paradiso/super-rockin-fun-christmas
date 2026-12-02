-- Persistent urgent queue for Vercel/serverless walls. Exposure counts remain local to the hub.
create table if not exists public.wall_show_now_queue (
  photo_id uuid primary key references public.photos(id) on delete cascade,
  requested_at timestamptz not null default clock_timestamp(),
  requested_by uuid not null
);
alter table public.wall_show_now_queue enable row level security;
revoke all on public.wall_show_now_queue from public, anon, authenticated;
grant select, insert, delete on public.wall_show_now_queue to service_role;
create index if not exists wall_show_now_queue_order_idx
  on public.wall_show_now_queue(requested_at, photo_id);

-- Lock and recheck eligibility; a concurrent hide/delete cannot enqueue an ineligible photo.
-- Repeated requests retain FIFO position. The request and staff audit are atomic.
create or replace function public.ftl_wall_show_now(p_photo_id uuid, p_actor_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare v_request public.wall_show_now_queue%rowtype;
begin
  perform 1 from public.photos
    where id = p_photo_id and moderation_status = 'APPROVED'
      and wall_consent and deleted_at is null and object_deleted_at is null
    for update;
  if not found then return null; end if;
  insert into public.wall_show_now_queue(photo_id, requested_by)
    values (p_photo_id, p_actor_id) on conflict (photo_id) do nothing;
  select * into v_request from public.wall_show_now_queue where photo_id = p_photo_id;
  insert into public.audit_events(actor_type, actor_id, action, subject_type, subject_id)
    values ('staff', p_actor_id, 'wall_show_now', 'photo', p_photo_id::text);
  return to_jsonb(v_request);
end $$;
revoke all on function public.ftl_wall_show_now(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ftl_wall_show_now(uuid, uuid) to service_role;

-- Cancel pending priority when staff hides/deletes a photo or consent is withdrawn.
create or replace function public.ftl_wall_show_now_cancel_ineligible()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.moderation_status <> 'APPROVED' or not new.wall_consent
      or new.deleted_at is not null or new.object_deleted_at is not null then
    delete from public.wall_show_now_queue where photo_id = new.id;
  end if;
  return new;
end $$;
revoke all on function public.ftl_wall_show_now_cancel_ineligible() from public, anon, authenticated;
grant execute on function public.ftl_wall_show_now_cancel_ineligible() to service_role;
drop trigger if exists wall_show_now_cancel_ineligible on public.photos;
create trigger wall_show_now_cancel_ineligible
  after update of moderation_status, wall_consent, deleted_at, object_deleted_at on public.photos
  for each row execute function public.ftl_wall_show_now_cancel_ineligible();
