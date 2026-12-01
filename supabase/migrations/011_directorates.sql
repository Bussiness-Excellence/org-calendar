-- =====================================================================
--  Directorates: separate trees in one company.
--
--  directorate (e.g. "Marketing, Medical & Training", "Scientific Office")
--    └─ department            (groups, parent_id null)
--         └─ sub-group        (groups, parent_id = department)
--
--  * Every department belongs to a directorate; a sub-group always follows
--    its department.
--  * A super admin with a directorate_id manages only that directorate
--    (its departments, sub-groups, events and people). A super admin with
--    no directorate_id is the company owner and manages everything.
--  * Sharing stays company-wide: anyone can be assigned, events can be
--    shared with departments of any directorate, "Everyone" = the company.
--  Additive: existing rows keep every value; departments are only given
--  their directorate.
-- =====================================================================

create table if not exists public.directorates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (org_id, name),
  unique (org_id, id)
);

alter table public.groups
  add column if not exists directorate_id uuid;
alter table public.groups
  add constraint groups_directorate_fkey foreign key (org_id, directorate_id)
  references public.directorates (org_id, id) on delete set null (directorate_id);
create index if not exists groups_directorate_idx on public.groups (directorate_id);

alter table public.user_profiles
  add column if not exists directorate_id uuid;
alter table public.user_profiles
  add constraint user_profiles_directorate_fkey foreign key (org_id, directorate_id)
  references public.directorates (org_id, id) on delete set null (directorate_id);

-- ---------- helpers -----------------------------------------------------
create or replace function public.dir_of(gid uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select directorate_id from public.groups where id = gid
$$;

-- The directorate a super admin is limited to (null = whole company).
create or replace function public.my_scope()
returns uuid language sql stable security definer set search_path = public as $$
  select directorate_id from public.user_profiles
   where id = auth.uid() and is_active and role = 'super_admin'
$$;

-- Is the caller a super admin over team `gid`?
create or replace function public.super_over(gid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_super()
     and (public.my_scope() is null
          or coalesce(public.dir_of(gid) = public.my_scope(), false))
$$;

-- Company owner: a super admin not limited to a directorate.
create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_super() and public.my_scope() is null
$$;

revoke execute on function public.dir_of(uuid), public.my_scope(), public.super_over(uuid), public.is_owner() from public, anon;
grant execute on function public.dir_of(uuid), public.my_scope(), public.super_over(uuid), public.is_owner() to authenticated;

-- ---------- sub-groups follow their department ---------------------------
create or replace function public.group_directorate()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is not null then
    new.directorate_id := (select directorate_id from public.groups where id = new.parent_id);
  elsif new.directorate_id is null and tg_op = 'INSERT' and auth.uid() is not null then
    new.directorate_id := public.my_scope();
  end if;
  return new;
end $$;
revoke execute on function public.group_directorate() from public, anon, authenticated;
create trigger t15_group_directorate before insert or update on public.groups
  for each row execute function public.group_directorate();

create or replace function public.group_directorate_cascade()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null and new.directorate_id is distinct from old.directorate_id then
    update public.groups set directorate_id = new.directorate_id where parent_id = new.id;
  end if;
  return null;
end $$;
revoke execute on function public.group_directorate_cascade() from public, anon, authenticated;
create trigger t30_group_directorate_cascade after update of directorate_id on public.groups
  for each row execute function public.group_directorate_cascade();

-- ---------- who may do what ------------------------------------------------
alter table public.directorates enable row level security;
create policy directorates_select on public.directorates
  for select to authenticated using (org_id = (select public.my_org()));
create policy directorates_write on public.directorates
  for all to authenticated
  using (org_id = (select public.my_org()) and (select public.is_owner()))
  with check (org_id = (select public.my_org()) and (select public.is_owner()));
revoke truncate on public.directorates from anon, authenticated;
grant select, insert, update, delete on public.directorates to authenticated;

alter policy groups_insert on public.groups
  with check (org_id = (select public.my_org()) and (select public.is_super())
              and ((select public.my_scope()) is null or directorate_id = (select public.my_scope())));
alter policy groups_update on public.groups
  using (org_id = (select public.my_org()) and (select public.is_super())
         and ((select public.my_scope()) is null or directorate_id = (select public.my_scope())))
  with check (org_id = (select public.my_org())
              and ((select public.my_scope()) is null or directorate_id = (select public.my_scope())));
alter policy groups_delete on public.groups
  using (org_id = (select public.my_org()) and (select public.is_super())
         and ((select public.my_scope()) is null or directorate_id = (select public.my_scope())));

alter policy assignments_select on public.assignments
  using (org_id = (select public.my_org()) and (
    public.super_over(group_id)
    or created_by = (select auth.uid())
    or (select auth.uid()) = any (assignees)
    or public.manages_group(group_id)
    or (status = 'approved' and visibility = 'company')
    or (status = 'approved' and visibility = 'group' and exists (
          select 1
            from unnest(case when cardinality(shared_group_ids) > 0 then shared_group_ids else array[group_id] end) as tg(id)
           where tg.id = (select public.my_group())
              or tg.id = (select public.my_dept())
              or public.manages_group(tg.id)
              or public.super_over(tg.id)))));
alter policy assignments_insert on public.assignments
  with check (org_id = (select public.my_org()) and created_by = (select auth.uid())
              and (public.super_over(group_id) or group_id = (select public.my_group()) or public.manages_group(group_id)));
alter policy assignments_update on public.assignments
  using (org_id = (select public.my_org())
         and (created_by = (select auth.uid()) or public.super_over(group_id) or public.manages_group(group_id)))
  with check (org_id = (select public.my_org())
              and (public.super_over(group_id) or group_id = (select public.my_group()) or public.manages_group(group_id)));
alter policy assignments_delete on public.assignments
  using (org_id = (select public.my_org())
         and (created_by = (select auth.uid()) or public.super_over(group_id) or public.manages_group(group_id)));

-- approvals (paid plan only): a limited super admin approves only their directorate
create or replace function public.guard_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_manager boolean;
begin
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  if auth.uid() is null then return new; end if;
  if not public.org_is_pro(new.org_id) then
    new.status := 'approved';
    new.rejection_note := null;
    return new;
  end if;
  v_manager := (public.super_over(new.group_id) and (tg_op = 'INSERT' or public.super_over(old.group_id)))
    or (public.manages_group(new.group_id)
        and (tg_op = 'INSERT' or public.manages_group(old.group_id)));
  if not v_manager then
    new.status := 'pending';
    new.rejection_note := null;
  elsif tg_op = 'INSERT' then
    new.status := 'approved';
    new.rejection_note := null;
  elsif new.status = 'approved' then
    new.rejection_note := null;
  end if;
  return new;
end $$;

-- review requests go to the super admins of the event's directorate (and the owner)
create or replace function public.notify_on_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := coalesce(auth.uid(), new.created_by);
  v_targets uuid[] := case when cardinality(new.shared_group_ids) > 0 then new.shared_group_ids else array[new.group_id] end;
  v_became_pending  boolean := new.status = 'pending'  and (tg_op = 'INSERT' or old.status is distinct from 'pending');
  v_became_approved boolean := new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved');
  v_became_rejected boolean := new.status = 'rejected' and tg_op = 'UPDATE' and old.status is distinct from 'rejected';
begin
  -- assigned to someone new (each person once)
  insert into public.notifications (org_id, user_id, kind, event_id, event_title, event_date, actor_id)
  select new.org_id, u, 'assigned', new.id, new.title, new.date, v_actor
    from unnest(new.assignees) as u
   where u <> v_actor
     and (tg_op = 'INSERT' or not (u = any (old.assignees)));

  -- waiting for approval: the team's manager, its department's manager, the super admins
  if v_became_pending then
    insert into public.notifications (org_id, user_id, kind, event_id, event_title, event_date, actor_id)
    select new.org_id, p.id, 'review_needed', new.id, new.title, new.date, v_actor
      from public.user_profiles p
     where p.org_id = new.org_id and p.is_active and p.id <> v_actor
       and ((p.role = 'super_admin'
             and (p.directorate_id is null or p.directorate_id = public.dir_of(new.group_id)))
            or (p.role = 'group_admin'
                and (p.group_id = new.group_id or p.group_id = public.dept_of(new.group_id))));
  end if;

  -- the creator hears the decision
  if tg_op = 'UPDATE' and new.created_by <> v_actor and (v_became_approved or v_became_rejected)
     and old.status = 'pending' then
    insert into public.notifications (org_id, user_id, kind, event_id, event_title, event_date, actor_id, note)
    values (new.org_id, new.created_by, case when v_became_approved then 'approved' else 'sent_back' end,
            new.id, new.title, new.date, v_actor, case when v_became_rejected then new.rejection_note end);
  end if;

  -- newly published shared events: the chosen departments / sub-groups, or everyone
  if v_became_approved and new.visibility in ('group', 'company') then
    insert into public.notifications (org_id, user_id, kind, event_id, event_title, event_date, actor_id)
    select new.org_id, p.id, 'shared', new.id, new.title, new.date, v_actor
      from public.user_profiles p
     where p.org_id = new.org_id and p.is_active
       and p.id <> v_actor and p.id <> new.created_by
       and not (p.id = any (new.assignees))
       and (new.visibility = 'company'
            or p.group_id = any (v_targets)
            or public.dept_of(p.group_id) = any (v_targets));
  end if;
  return null;
end $$;

-- people cannot change their own directorate (only the admin function can)
create or replace function public.guard_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.org_id := old.org_id;
  if auth.uid() is not null then
    new.id             := old.id;
    new.role           := old.role;
    new.group_id       := old.group_id;
    new.is_active      := old.is_active;
    new.email          := old.email;
    new.created_by     := old.created_by;
    new.directorate_id := old.directorate_id;
  end if;
  return new;
end $$;
