-- Run once, after migrate_v6.sql. Makes the Team / vertical field on a shift optional:
-- save_shift no longer requires a team to be chosen. Project/Task Code rules (required/hidden)
-- still apply when a team is chosen; with no team, only common activity codes are available.
begin;

create or replace function public.save_shift(p_user uuid,p_day date,p_id uuid,p_revision bigint,p_start time,p_end time,
  p_team uuid,p_project uuid,p_template uuid,p_notes text,p_override text,p_activities jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare entry public.shift_entries%rowtype;
declare team public.teams%rowtype;
declare project public.projects%rowtype;
declare prior public.work_activities%rowtype;
declare catalog public.activity_codes%rowtype;
declare item record;
declare s timestamp := p_day + p_start;
declare e timestamp := p_day + p_end;
declare ast timestamp;
declare aen timestamp;
declare kept uuid[] := '{}';
declare overlap_exists boolean;
declare old_team uuid;
begin
  if not public.can_read_employee(p_user) then raise exception 'Shift access denied'; end if;
  perform public.lock_employee(p_user);
  if not exists (select 1 from public.profiles where id = p_user and active and not activation_required) then
    raise exception 'Choose an active employee';
  end if;
  if s is null or e is null or s >= e then raise exception 'End time must be later than start time on the same date'; end if;
  if p_id is not null then
    select * into entry from public.shift_entries where id = p_id and user_id = p_user and work_date = p_day;
    if not found then raise exception 'Shift not found'; end if;
    if p_revision is distinct from entry.revision then raise exception 'This shift changed. Reopen it and try again'; end if;
    old_team := entry.team_id;
  end if;
  if p_team is not null then
    select * into team from public.teams where id = p_team;
    if team.id is null or (not team.active and team.id is distinct from entry.team_id) then
      raise exception 'Choose an active team';
    end if;
  end if;
  if p_project is not null then
    select * into project from public.projects where id = p_project;
    if project.id is null or (not project.active and project.id is distinct from entry.project_id) then
      raise exception 'Choose an active project';
    end if;
  end if;
  if team.project_rule = 'required' and project.id is null then raise exception 'Select a client/project for this team'; end if;
  if team.project_rule = 'hidden' and project.id is not null then raise exception 'This team does not use projects'; end if;
  if exists (select 1 from public.leave_segments d join public.leaves l on l.id = d.leave_id
    where d.user_id = p_user and (l.status = 'Pending' or (l.status = 'Approved' and d.approved_hours > 0))
      and d.starts_at < e and d.ends_at > s) then
    raise exception 'This shift conflicts with pending or approved leave or permission';
  end if;
  select exists (select 1 from public.shift_entries x where x.user_id = p_user and x.id is distinct from p_id
    and x.starts_at < e and x.ends_at > s) into overlap_exists;
  if overlap_exists and (not public.is_admin() or nullif(trim(p_override),'') is null) then
    raise exception 'This overlaps another shift. An admin must enter an override reason';
  end if;
  if p_id is null then
    insert into public.shift_entries (user_id,work_date,starts_at,ends_at,template_id,label,team_id,team_code,team_name,
      project_id,project_code,project_name,client_name,notes,overlap_reason)
    values (p_user,p_day,s,e,p_template,coalesce((select name from public.shifts where id = p_template),'Shift'),
      team.id,team.code,team.name,project.id,project.code,project.name,project.client,coalesce(p_notes,''),
      case when overlap_exists then trim(p_override) end) returning * into entry;
  else
    update public.shift_entries set starts_at = s,ends_at = e,template_id = p_template,
      label = case when template_id is not distinct from p_template then label
        else coalesce((select name from public.shifts where id = p_template),'Shift') end,
      team_code = case when team_id = team.id then team_code else team.code end,
      team_name = case when team_id = team.id then team_name else team.name end,team_id = team.id,
      project_code = case when project_id = project.id then project_code else project.code end,
      project_name = case when project_id = project.id then project_name else project.name end,
      client_name = case when project_id = project.id then client_name else project.client end,project_id = project.id,
      notes = coalesce(p_notes,''),overlap_reason = case when overlap_exists then trim(p_override) end,revision = revision + 1
    where id = p_id returning * into entry;
  end if;
  for item in select * from jsonb_to_recordset(coalesce(p_activities,'[]')) as a(id uuid,code_id uuid,st time,en time,note text)
  loop
    ast := p_day + item.st;
    aen := p_day + item.en;
    if ast is null or aen is null or ast >= aen or ast < s or aen > e then
      raise exception 'Each activity needs start and end times inside the shift';
    end if;
    if exists (select 1 from public.work_activities a where a.shift_entry_id = entry.id and a.id = any(kept)
      and a.starts_at < aen and a.ends_at > ast) then raise exception 'Activities in this shift overlap'; end if;
    if exists (select 1 from public.work_activities a where a.user_id = p_user and a.shift_entry_id <> entry.id
      and a.starts_at < aen and a.ends_at > ast) then raise exception 'An activity overlaps work in another shift'; end if;
    if item.id = any(kept) then raise exception 'Duplicate activity'; end if;
    if item.id is not null then
      select * into prior from public.work_activities where id = item.id and shift_entry_id = entry.id;
      if not found then raise exception 'Activity not found'; end if;
    end if;
    if item.id is null or item.code_id is distinct from prior.activity_code_id then
      if (team.id is not null and not team.active) or (project.id is not null and not project.active) then
        raise exception 'Choose active setup values before adding an activity';
      end if;
      select * into catalog from public.activity_codes c where c.id = item.code_id and c.active
        and (c.common or (team.id is not null and exists (select 1 from public.team_activity_codes m where m.team_id = team.id and m.activity_code_id = c.id)));
      if not found then raise exception 'Choose an active activity code available for this team'; end if;
      if item.id is not null then delete from public.work_activities where id = item.id; end if;
      insert into public.work_activities (shift_entry_id,user_id,work_date,activity_code_id,code,name,color,paid,starts_at,ends_at,notes)
      values (entry.id,p_user,p_day,catalog.id,catalog.code,catalog.name,catalog.color,catalog.paid,ast,aen,coalesce(item.note,''))
      returning id into item.id;
    else
      if team.id is distinct from old_team
        and not exists (select 1 from public.activity_codes c where c.id = item.code_id and c.active and
          (c.common or (team.id is not null and exists (select 1 from public.team_activity_codes m where m.team_id = team.id and m.activity_code_id = c.id)))) then
        raise exception 'Choose activities available for the selected team';
      end if;
      update public.work_activities set starts_at = ast,ends_at = aen,notes = coalesce(item.note,'') where id = item.id;
    end if;
    kept := array_append(kept,item.id);
  end loop;
  delete from public.work_activities where shift_entry_id = entry.id and not (id = any(kept));
  update public.roster set is_off = false where user_id = p_user and work_date = p_day and is_off;
  return entry.id;
end $$;

commit;
