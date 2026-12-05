-- Explicit staff-selected direct posting. No existing mode or photo is changed.
-- Apply before deploying the UI that offers direct mode. Legacy clients retain manual/auto.
alter table public.event_settings
  drop constraint if exists event_settings_moderation_mode_check,
  add constraint event_settings_moderation_mode_check
    check (moderation_mode in ('manual', 'auto', 'direct'));

create or replace function public.ftl_photo_transition(
  p_photo_id uuid,
  p_from public.moderation_status,
  p_to public.moderation_status,
  p_wall_consent boolean,
  p_wall_public boolean,
  p_deleted_at timestamptz,
  p_actor_type text,
  p_actor_id uuid,
  p_action text,
  p_note text
) returns setof public.photos
language plpgsql set search_path = '' as $$
declare
  v_row public.photos;
  v_settings public.event_settings;
begin
  -- Serialize direct consent against staff mode/pause changes. Never approve a pending photo.
  if p_action = 'guest_consent_direct' then
    select * into v_settings from public.event_settings where id = 1 for share;
    if not found or v_settings.moderation_mode <> 'direct' or v_settings.pause_submissions
      or p_from is distinct from 'NONE'::public.moderation_status
      or p_to is distinct from 'APPROVED'::public.moderation_status
      or p_wall_consent is distinct from true or p_actor_type is distinct from 'kiosk'
      or p_deleted_at is not null then
      return;
    end if;
    p_wall_public := coalesce(p_wall_public, false) and v_settings.wall_public;
  end if;
  update public.photos
     set moderation_status = p_to,
         wall_consent = coalesce(p_wall_consent, wall_consent),
         wall_public = case when p_wall_consent is null then wall_public
                            else p_wall_consent and coalesce(p_wall_public, false) end,
         deleted_at = coalesce(deleted_at, p_deleted_at)
   where id = p_photo_id and moderation_status = p_from
     and (p_action is distinct from 'guest_consent_direct' or
          (kiosk_id is not distinct from p_actor_id and frame_id not like 'phone-%'
           and not wall_consent and deleted_at is null))
  returning * into v_row;
  if not found then
    return;
  end if;
  insert into public.audit_events (actor_type, actor_id, action, subject_type, subject_id, from_state, to_state, note, details)
  values (p_actor_type, p_actor_id, p_action, 'photo', p_photo_id::text, p_from::text, p_to::text, p_note,
          case when p_wall_consent is null then '{}'::jsonb
               else jsonb_build_object('wall_public', v_row.wall_public) end);
  return next v_row;
end $$;

-- Keep the existing RPC private; CREATE OR REPLACE preserves its privileges.
revoke all on function public.ftl_photo_transition(uuid, public.moderation_status, public.moderation_status, boolean, boolean, timestamptz, text, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.ftl_photo_transition(uuid, public.moderation_status, public.moderation_status, boolean, boolean, timestamptz, text, uuid, text, text)
  to service_role;
