-- D137 (2026-12-05, a user decision): each photo row keeps the SHA-256 of the picture stored
-- under it.
--
-- Why: after the venue report of a guest seeing another guest's photo (D135), "which picture
-- does this row hold" could only be answered by opening the picture. With the hash on the row the
-- server can check, without anyone looking at a photo, that
--   * a repeat upload of a session is the very same picture (no trip to storage),
--   * what storage gives back for a guest link is the picture that was stored for it,
--   * a picture someone reports can be traced to its row, and no two sessions hold one picture.
--
-- Additive and nullable: photos stored before this keep null and are handled as before. Nothing
-- is backfilled, because that would mean reading every guest's stored picture. Apply this
-- BEFORE deploying the code that writes the column. Safe to run twice.

alter table public.photos
  add column if not exists content_sha256 text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'photos_content_sha256_format'
  ) then
    alter table public.photos
      add constraint photos_content_sha256_format
      check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$');
  end if;
end $$;

comment on column public.photos.content_sha256 is
  'SHA-256 (hex) of the stored picture. Null for photos stored before 2026-12-05. Server-only.';

-- Tracing a reported picture to its row, and checking that no two sessions hold the same one.
create index if not exists photos_content_sha256_idx
  on public.photos (content_sha256)
  where content_sha256 is not null;
