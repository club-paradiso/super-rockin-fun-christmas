-- PROJECT INSIGHT (docs/ANALYTICS.md): first-party analytics events. Additive only: no existing
-- table, row, function or retention rule is changed. Rollback = drop table analytics_events.
--
-- Append-only telemetry, never a decision about a photo. What a row may hold is fixed by
-- lib/analytics/taxonomy.ts: codes and numbers. It never holds a token, a link, an object path,
-- an IP address, a user agent, a name or free text. `session_hash` is sha256 of the booth's
-- session id (never the id itself); `photo_id` is the internal row id (opens nothing).

create table if not exists public.analytics_events (
  -- The emitter's own uuid (booth) or a deterministic id (server roll-ups): the dedupe key.
  id              text primary key check (char_length(id) between 8 and 80 and id ~ '^[a-z0-9:_-]+$'),
  schema_version  smallint not null check (schema_version between 1 and 99),
  type            text not null check (type ~ '^[a-z_]{2,40}$'),
  source          text not null check (source in ('booth', 'server')),
  occurred_at     timestamptz not null,
  received_at     timestamptz not null default now(),
  seq             integer check (seq is null or seq >= 0),
  session_hash    text check (session_hash is null or session_hash ~ '^[0-9a-f]{32}$'),
  kiosk_id        uuid,
  photo_id        uuid,
  app_build       text check (app_build is null or char_length(app_build) <= 64),
  meta            jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 2048),
  skew_ms         integer
);

comment on table public.analytics_events is
  'PROJECT INSIGHT events (lib/analytics/taxonomy.ts). Codes and numbers only; no tokens, links, IPs or text.';

create index if not exists analytics_events_occurred_idx on public.analytics_events (occurred_at);
create index if not exists analytics_events_type_idx on public.analytics_events (type, occurred_at);
create index if not exists analytics_events_session_idx on public.analytics_events (session_hash)
  where session_hash is not null;

alter table public.analytics_events enable row level security;
revoke all on table public.analytics_events from public, anon, authenticated;
grant select, insert, delete on table public.analytics_events to service_role;
