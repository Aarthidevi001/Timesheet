-- Run once, after migrate_v8.sql. Adds admin-only deletion for setup entries and people.
-- Entries that recorded work or time off still refer to cannot be deleted (set them Inactive),
-- so timesheet history is never changed by removing a setup entry.
-- Deleting a person permanently removes their account and all of their records.
begin;

create function public.delete_setup(p_kind text,p_id text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare target uuid;
declare target_year int;
declare used bigint;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if p_kind = 'leave-year' then target_year := p_id::int; else target := p_id::uuid; end if;

  case p_kind
  when 'code' then
    select count(*) into used from public.work_activities where activity_code_id = target;
    if used > 0 then
      raise exception 'This activity code is used by % recorded activities, so it cannot be deleted. Set its status to Inactive instead.',used;
    end if;
    delete from public.team_activity_codes where activity_code_id = target;
    delete from public.shift_activities where activity_code_id = target;
    delete from public.activity_codes where id = target;
  when 'project' then
    select (select count(*) from public.work_activities where project_id = target)
      + (select count(*) from public.shift_entries where project_id = target) into used;
    if used > 0 then
      raise exception 'This Task Code is used by recorded shifts, so it cannot be deleted. Set its status to Inactive instead.';
    end if;
    delete from public.projects where id = target;
  when 'team' then
    select count(*) into used from public.profiles where team_id = target;
    if used > 0 then
      raise exception '% people are assigned to this team. Move them to another team first.',used;
    end if;
    if exists (select 1 from public.shift_entries where team_id = target)
      or exists (select 1 from public.leaves where team_id = target) then
      raise exception 'This team has recorded shifts or time off, so it cannot be deleted. Set its status to Inactive instead.';
    end if;
    delete from public.team_activity_codes where team_id = target;
    delete from public.teams where id = target;
  when 'category' then
    select count(*) into used from public.profiles where category_id = target;
    if used > 0 then
      raise exception '% people are in this category. Move them to another category first.',used;
    end if;
    -- People who moved to another category keep the hours they were given.
    update public.leave_entitlements set policy_id = null
      where policy_id in (select id from public.leave_policies where category_id = target);
    delete from public.leave_policies where category_id = target;
    delete from public.employee_categories where id = target;
  when 'leave-type' then
    if exists (select 1 from public.leaves where leave_type_id = target) then
      raise exception 'This leave type has time-off requests, so it cannot be deleted. Set its status to Inactive instead.';
    end if;
    delete from public.leave_entitlements where leave_type_id = target;
    delete from public.leave_policies where leave_type_id = target;
    delete from public.leave_types where id = target;
  when 'leave-year' then
    if exists (select 1 from public.leave_segments where year = target_year) then
      raise exception 'This leave year has time-off requests, so it cannot be deleted.';
    end if;
    delete from public.leave_entitlements where year = target_year;
    delete from public.leave_policies where year = target_year;
    delete from public.leave_allocations where year = target_year;
    delete from public.leave_years where year = target_year;
  else
    raise exception 'Unknown entry type';
  end case;
end $$;

create function public.delete_person(p_user uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if p_user = auth.uid() then raise exception 'You cannot delete your own account'; end if;
  perform public.lock_employee(p_user);
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'This person was already deleted';
  end if;
  delete from public.notifications where user_id = p_user;
  delete from public.leave_segments where user_id = p_user;
  delete from public.leaves where user_id = p_user;
  delete from public.work_activities where user_id = p_user;
  delete from public.shift_entries where user_id = p_user;
  delete from public.leave_entitlements where user_id = p_user;
  delete from public.leave_allocations where user_id = p_user;
  delete from public.roster where user_id = p_user;
  -- Keep other people's records that this person approved or configured.
  update public.leaves set decided_by = null where decided_by = p_user;
  update public.leave_policies set created_by = null where created_by = p_user;
  update public.leave_entitlements set created_by = null where created_by = p_user;
  update public.leave_allocations set updated_by = null where updated_by = p_user;
  -- Removes the sign-in; the profile is removed with it.
  delete from auth.users where id = p_user;
end $$;

revoke all on function public.delete_setup(text,text),public.delete_person(uuid) from public,anon;
grant execute on function public.delete_setup(text,text),public.delete_person(uuid) to authenticated;

commit;
