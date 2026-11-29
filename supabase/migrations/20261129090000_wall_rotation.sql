-- 미디어월 송출 순서 (2026-11-29, a user request): the wall's three-tier priority rules and the
-- review-alert pace, set by staff in /admin (lib/wall/rotation-settings.ts).
--
-- One new column and its own small function, like camera_engine: `ftl_settings_update` is left
-- exactly as it is, so the code running today keeps working whichever of the two is deployed
-- first. Without this migration the setting reads as its defaults. Re-runnable.

alter table public.event_settings
  -- null (default): `DEFAULT_WALL_ROTATION` (today 70 %, minimum 15 today, 2 guaranteed turns,
  -- no repeat within 10, half-life 3 days, alerts again after 5 minutes). Otherwise the whole
  -- setting as one object; the server validates it on the way in (`wallRotationProblem`) and
  -- reads it leniently (`normalizeWallRotation`, which reports a damaged value to staff).
  add column if not exists wall_rotation jsonb
    check (wall_rotation is null or jsonb_typeof(wall_rotation) = 'object');

-- Stores the setting and writes the audit row in the same transaction.
create or replace function public.ftl_settings_set_wall_rotation(
  p_value jsonb,
  p_actor_id uuid
) returns setof public.event_settings
language plpgsql set search_path = '' as $$
declare
  v_old public.event_settings;
  v_row public.event_settings;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object' then
    raise exception 'p_value must be a json object';
  end if;
  select * into v_old from public.event_settings where id = 1 for update;
  update public.event_settings
     set wall_rotation = p_value,
         updated_at = now(),
         updated_by = p_actor_id
   where id = 1
  returning * into v_row;
  insert into public.audit_events (actor_type, actor_id, action, subject_type, subject_id, from_state, to_state)
  values ('staff', p_actor_id, 'update_settings', 'settings', 'event',
          jsonb_build_object('wall_rotation', v_old.wall_rotation)::text,
          jsonb_build_object('wall_rotation', v_row.wall_rotation)::text);
  return next v_row;
end $$;

-- ── least privilege ───────────────────────────────────────────────────────────────────────────
revoke all on function public.ftl_settings_set_wall_rotation(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.ftl_settings_set_wall_rotation(jsonb, uuid) to service_role;
