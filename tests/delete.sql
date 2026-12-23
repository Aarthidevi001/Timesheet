-- Run against a disposable database with schema.sql and migrate_v6.sql to migrate_v9.sql installed,
-- a000...001 bootstrapped as active admin (see test-admin.sql).
begin;

insert into auth.users (id,email,raw_app_meta_data)
select 'b0000000-0000-0000-0000-000000000001','gone@example.test',jsonb_build_object('timesheet_setup',jsonb_build_object(
  'full_name','Delete Fixture','role','employee','category_id',c.id,'team_id',t.id))
from public.employee_categories c, public.teams t where c.name = 'Intern' and t.name = 'Digital Solutions';
set constraints all immediate;
update public.profiles set activation_required = false where id = 'b0000000-0000-0000-0000-000000000001';

-- Fails the run unless the statement is rejected with a matching message.
create function pg_temp.rejects(p_sql text,p_like text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when raise_exception then
    if sqlerrm not like p_like then raise; end if;
    return;
  end;
  raise exception 'Expected rejection: %',p_sql;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','a0000000-0000-0000-0000-000000000001',true);
do $$
declare person uuid := 'b0000000-0000-0000-0000-000000000001';
declare team uuid := (select id from public.teams where name = 'Digital Solutions');
declare category uuid := (select id from public.employee_categories where name = 'Intern');
declare activity uuid := (select id from public.activity_codes where code = 'A001');
declare unused uuid := (select id from public.activity_codes where code = 'C001');
declare project uuid := (select id from public.projects where code = 'TE001');
declare vacation uuid := (select id from public.leave_types where name = 'Vacation');
declare yr int := extract(year from current_date);
begin
  perform public.save_leave_policy(category,vacation,yr,date_trunc('year',current_date)::date,40,'all','{}');
  perform public.save_shift(person,current_date,null,null,'09:00','10:00',team,null,'',null,
    jsonb_build_array(jsonb_build_object('code_id',activity,'project_id',project,'st','09:00','en','10:00')));
  insert into public.team_activity_codes values (team,unused);

  perform pg_temp.rejects(format('select public.delete_setup(''code'',%L)',activity),'This activity code is used%');
  perform pg_temp.rejects(format('select public.delete_setup(''project'',%L)',project),'This Task Code is used%');
  perform pg_temp.rejects(format('select public.delete_setup(''team'',%L)',team),'1 people are assigned%');
  perform pg_temp.rejects(format('select public.delete_setup(''category'',%L)',category),'1 people are in%');

  perform public.delete_setup('code',unused::text);
  if exists (select 1 from public.activity_codes where id = unused)
    or exists (select 1 from public.team_activity_codes where activity_code_id = unused) then
    raise exception 'Activity code was not deleted';
  end if;
  perform public.delete_setup('project',(select id::text from public.projects where code = 'SA001'));
  perform public.delete_setup('team',(select id::text from public.teams where name = 'HR'));
  if exists (select 1 from public.projects where code = 'SA001') or exists (select 1 from public.teams where name = 'HR') then
    raise exception 'Task Code or team was not deleted';
  end if;

  perform pg_temp.rejects(format('select public.delete_person(%L)',auth.uid()),'You cannot delete your own%');
  perform public.delete_person(person);
  if exists (select 1 from public.profiles where id = person) or exists (select 1 from public.shift_entries)
    or exists (select 1 from public.work_activities) or exists (select 1 from public.leave_entitlements) then
    raise exception 'Person was not fully deleted';
  end if;

  perform public.delete_setup('category',category::text);
  perform public.delete_setup('leave-type',vacation::text);
  perform public.delete_setup('leave-year',yr::text);
  perform public.delete_setup('code',activity::text);
  if exists (select 1 from public.leave_policies) or exists (select 1 from public.leave_years where year = yr)
    or exists (select 1 from public.leave_types where id = vacation) then
    raise exception 'Leave setup was not deleted';
  end if;
end $$;

-- Non-admins cannot delete.
select set_config('request.jwt.claim.sub','c0000000-0000-0000-0000-000000000009',true);
do $$
begin
  perform pg_temp.rejects('select public.delete_setup(''team'',gen_random_uuid()::text)','Admin access required');
  perform pg_temp.rejects('select public.delete_person(gen_random_uuid())','Admin access required');
end $$;
rollback;
