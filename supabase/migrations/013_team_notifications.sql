-- =====================================================================
--  Team events reach their department: an event tagged with a team
--  (e.g. "Platinum 1") notifies that team's department manager (Platinums)
--  and the super admin of its directorate (Scientific Office), and they
--  can open it. Additive: no data changes.
-- =====================================================================

-- departments of the teams named in an event's team text ("Platinum 1, Falcon 2")
create or replace function public.team_depts(p_org uuid, p_team text)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct t.group_id), '{}'::uuid[])
    from public.org_teams t
   where t.org_id = p_org and t.group_id is not null and t.is_active
     and lower(t.name) in (select lower(btrim(x)) from unnest(string_to_array(coalesce(p_team, ''), ',')) as x)
$$;
revoke execute on function public.team_depts(uuid, text) from public, anon;
grant execute on function public.team_depts(uuid, text) to authenticated;

-- who sees an event: + the managers / super admins of the departments of its teams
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
              or public.super_over(tg.id)))
    or (status = 'approved' and team is not null and exists (
          select 1 from unnest(public.team_depts(org_id, team)) as td(id)
           where public.manages_group(td.id) or public.super_over(td.id)))));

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
  -- events tagged with a team (Platinum 1, Falcon 2, ...): that team's department
  -- manager and the super admin(s) of its directorate, once per event
  if new.status = 'approved'
     and (v_became_approved or coalesce(new.team, '') is distinct from coalesce(old.team, '')) then
    insert into public.notifications (org_id, user_id, kind, event_id, event_title, event_date, actor_id)
    select distinct new.org_id, p.id, 'shared', new.id, new.title, new.date, v_actor
      from unnest(public.team_depts(new.org_id, new.team)) as d(id)
      join public.user_profiles p
        on p.org_id = new.org_id and p.is_active
       and ((p.role = 'group_admin' and p.group_id = d.id)
            or (p.role = 'super_admin' and p.directorate_id = public.dir_of(d.id)))
     where p.id <> v_actor
       and not (p.id = any (new.assignees))
       and not exists (select 1 from public.notifications n
                        where n.event_id = new.id and n.user_id = p.id and n.kind = 'shared');
  end if;
  return null;
end $$;
