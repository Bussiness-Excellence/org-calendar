-- Each team belongs to a department (Falcon 1 and Falcon 2 -> Falcons).
-- Additive. The EIPICO teams were linked to their Scientific Office
-- departments with a one-off update (Platinum -> Platinums, Star -> Stars,
-- Focus -> Focus, Pioneer -> Pioneers, Eagle -> Eagles, Falcon -> Falcons).
alter table public.org_teams add column if not exists group_id uuid;
alter table public.org_teams add constraint org_teams_group_fkey foreign key (org_id, group_id)
  references public.groups (org_id, id) on delete set null (group_id);
create index if not exists org_teams_group_idx on public.org_teams (group_id);
