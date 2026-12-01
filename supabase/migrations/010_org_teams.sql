-- =====================================================================
--  The organization's team list (EIPICO's 12 sales teams), shown as a
--  multi-select dropdown on the event form, plus "Others".
--  Additive: a new table only. Events keep storing their team(s) in
--  assignments.team as text ("Eagles 1, Falcons"), so older apps still
--  show them.
-- =====================================================================

create table if not exists public.org_teams (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);
create index if not exists org_teams_org_idx on public.org_teams (org_id, sort_order);

alter table public.org_teams enable row level security;

create policy org_teams_select on public.org_teams
  for select to authenticated
  using (org_id = (select public.my_org()));

create policy org_teams_write on public.org_teams
  for all to authenticated
  using (org_id = (select public.my_org()) and (select public.is_super()))
  with check (org_id = (select public.my_org()) and (select public.is_super()));

revoke truncate on public.org_teams from anon, authenticated;
grant select, insert, update, delete on public.org_teams to authenticated;
