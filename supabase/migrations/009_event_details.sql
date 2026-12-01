-- =====================================================================
--  Event details, several assignees, several departments.
--  Additive: nothing is dropped and every existing value is carried over.
--
--  * location / team / topic: new event fields (the app makes them
--    required for new events; older events keep them empty).
--  * assignees uuid[]: everyone the event is assigned to. assigned_to
--    stays and always mirrors the first assignee, so older app versions
--    (which only know assigned_to) keep working both ways.
--  * shared_group_ids uuid[]: the departments / sub-groups a "group"
--    event is shared with. shared_group_id mirrors the first one.
-- =====================================================================

alter table public.assignments
  add column if not exists location text check (location is null or char_length(location) <= 200),
  add column if not exists team text check (team is null or char_length(team) <= 100),
  add column if not exists topic text check (topic is null or char_length(topic) <= 200),
  add column if not exists assignees uuid[] not null default '{}',
  add column if not exists shared_group_ids uuid[] not null default '{}';

create index if not exists assignments_assignees_idx on public.assignments using gin (assignees);

-- ---------- carry over today's values (no triggers: nothing else changes)
alter table public.assignments disable trigger user;
update public.assignments set assignees = array[assigned_to]
 where assigned_to is not null and cardinality(assignees) = 0;
update public.assignments set shared_group_ids = array[shared_group_id]
 where shared_group_id is not null and cardinality(shared_group_ids) = 0;
alter table public.assignments enable trigger user;

-- ---------- keep the lists clean and the old columns in step -----------
-- (replaces the body of the existing t15_shared_team trigger function)
create or replace function public.normalize_shared_team()
returns trigger language plpgsql set search_path = public as $$
begin
  -- an older app only sets assigned_to / shared_group_id: follow it
  if tg_op = 'INSERT' then
    if cardinality(new.assignees) = 0 and new.assigned_to is not null then
      new.assignees := array[new.assigned_to];
    end if;
    if cardinality(new.shared_group_ids) = 0 and new.shared_group_id is not null then
      new.shared_group_ids := array[new.shared_group_id];
    end if;
  else
    if new.assigned_to is distinct from old.assigned_to and new.assignees = old.assignees then
      new.assignees := case when new.assigned_to is null then '{}'::uuid[] else array[new.assigned_to] end;
    end if;
    if new.shared_group_id is distinct from old.shared_group_id and new.shared_group_ids = old.shared_group_ids then
      new.shared_group_ids := case when new.shared_group_id is null then '{}'::uuid[] else array[new.shared_group_id] end;
    end if;
  end if;

  -- unique, in the order given, no blanks
  new.assignees := coalesce((
    select array_agg(u order by o) from (
      select u, min(o) as o from unnest(new.assignees) with ordinality as t(u, o)
       where u is not null group by u) s), '{}'::uuid[]);
  new.shared_group_ids := coalesce((
    select array_agg(g order by o) from (
      select g, min(o) as o from unnest(new.shared_group_ids) with ordinality as t(g, o)
       where g is not null group by g) s), '{}'::uuid[]);

  if new.visibility <> 'group' then
    new.shared_group_ids := '{}'::uuid[];
  end if;

  if cardinality(new.assignees) > 100 then
    raise exception 'ASSIGNEES: An event can be assigned to at most 100 people.' using errcode = 'P0001';
  end if;
  if cardinality(new.shared_group_ids) > 50 then
    raise exception 'SHARED_GROUPS: Choose at most 50 departments or sub-groups.' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(new.assignees) u
              where not exists (select 1 from public.user_profiles p where p.id = u and p.org_id = new.org_id)) then
    raise exception 'ASSIGNEES: Everyone assigned must belong to this organization.' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(new.shared_group_ids) g
              where not exists (select 1 from public.groups x where x.id = g and x.org_id = new.org_id)) then
    raise exception 'SHARED_GROUPS: Unknown department or sub-group.' using errcode = 'P0001';
  end if;

  new.assigned_to := new.assignees[1];
  new.shared_group_id := new.shared_group_ids[1];
  return new;
end $$;

-- ---------- who sees an event -------------------------------------------
alter policy assignments_select on public.assignments
  using (org_id = (select public.my_org()) and (
    (select public.is_super())
    or created_by = (select auth.uid())
    or (select auth.uid()) = any (assignees)
    or public.manages_group(group_id)
    or (status = 'approved' and visibility = 'company')
    or (status = 'approved' and visibility = 'group' and exists (
          select 1
            from unnest(case when cardinality(shared_group_ids) > 0 then shared_group_ids else array[group_id] end) as tg(id)
           where tg.id = (select public.my_group())
              or tg.id = (select public.my_dept())
              or public.manages_group(tg.id)))));

-- ---------- notifications: each new assignee, each shared department ----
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
       and (p.role = 'super_admin'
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
