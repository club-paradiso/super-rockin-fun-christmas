-- 「배경 설정」 (virtual backdrop) behind a staff switch (2026-12-07, a user decision): off by default.
--
-- A new column and its own small function, like mobile_upload: `ftl_settings_update` is left exactly
-- as it is, so the code running today keeps working whichever of the two is deployed first.
-- Re-runnable.

alter table public.event_settings
  -- false (default): the booth offers no background and runs nothing of it.
  add column if not exists virtual_backdrop boolean not null default false;

-- Turns the booth's background setting on or off and writes the audit row in the same transaction.
create or replace function public.ftl_settings_set_virtual_backdrop(
  p_enabled boolean,
  p_actor_id uuid
) returns setof public.event_settings
language plpgsql set search_path = '' as $$
declare
  v_old public.event_settings;
  v_row public.event_settings;
begin
  if p_enabled is null then
    raise exception 'p_enabled must not be null';
  end if;
  select * into v_old from public.event_settings where id = 1 for update;
  update public.event_settings
     set virtual_backdrop = p_enabled,
         updated_at = now(),
         updated_by = p_actor_id
   where id = 1
  returning * into v_row;
  insert into public.audit_events (actor_type, actor_id, action, subject_type, subject_id, from_state, to_state)
  values ('staff', p_actor_id, 'update_settings', 'settings', 'event',
          jsonb_build_object('virtual_backdrop', v_old.virtual_backdrop)::text,
          jsonb_build_object('virtual_backdrop', v_row.virtual_backdrop)::text);
  return next v_row;
end $$;

-- ── least privilege ───────────────────────────────────────────────────────────────────────────
revoke all on function public.ftl_settings_set_virtual_backdrop(boolean, uuid) from public, anon, authenticated;
grant execute on function public.ftl_settings_set_virtual_backdrop(boolean, uuid) to service_role;
