-- =====================================================================
--  Events that last several days: an optional end_date (inclusive).
--  Additive: existing events keep end_date empty (one day). An end date
--  on or before the start date is cleared, so an older app that moves an
--  event's date never leaves it ending before it starts.
-- =====================================================================
alter table public.assignments add column if not exists end_date date;

create or replace function public.normalize_end_date()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.end_date is not null and new.end_date <= new.date then
    new.end_date := null;
  end if;
  if new.end_date is not null and new.end_date - new.date > 366 then
    raise exception 'END_DATE: An event can last at most one year.' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.normalize_end_date() from public, anon, authenticated;

create trigger t16_end_date before insert or update on public.assignments
  for each row execute function public.normalize_end_date();

create index if not exists assignments_end_date_idx on public.assignments (end_date) where end_date is not null;
