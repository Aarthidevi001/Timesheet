-- Run against a disposable database with schema.sql and migrate_v6.sql installed,
-- a000...001 bootstrapped as active admin (see test-admin.sql), and no fixture employees.
begin;

set local role authenticated;
select set_config('request.jwt.claim.sub','a0000000-0000-0000-0000-000000000001',true);
select public.save_leave_policy(
  (select id from public.employee_categories where name = 'Intern'),
  (select id from public.leave_types where name = 'Vacation'),
  extract(year from current_date)::int, date_trunc('year',current_date)::date, 8,'new','{}');
reset role;

-- The same trusted application metadata is populated by the admin Edge Function.
insert into auth.users (id,email,raw_app_meta_data)
select u.id::uuid,u.email,jsonb_build_object('timesheet_setup',jsonb_build_object(
  'full_name',u.name,'role','employee','category_id',c.id,'team_id',t.id))
from (values
  ('b0000000-0000-0000-0000-000000000001','intern@example.test','Intern Fixture'),
  ('b0000000-0000-0000-0000-000000000002','other@example.test','Other Fixture')
) u(id,email,name)
cross join public.employee_categories c cross join public.teams t
where c.name = 'Intern' and t.name = 'Digital Solutions';

do $$
begin
  begin
    insert into auth.users (id,email,raw_user_meta_data) values (gen_random_uuid(),'self@example.test','{"role":"admin"}');
    raise exception 'Expected provisioning rejection';
  exception when raise_exception then
    if sqlerrm not like 'An administrator must provision%' then raise; end if;
  end;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','b0000000-0000-0000-0000-000000000001',true);
do $$
begin
  if (select count(*) from public.profiles) <> 1 or exists (select 1 from public.teams)
    or exists (select 1 from public.leave_entitlements) then
    raise exception 'Activation gate failed';
  end if;
end $$;
reset role;
update public.profiles set activation_required = false where id in
  ('b0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002');

set local role authenticated;
do $$
declare team uuid := (select id from public.teams where name = 'Digital Solutions');
declare project uuid := (select id from public.projects where code = 'TE001');
declare activity uuid := (select id from public.activity_codes where code = 'A001');
declare vacation uuid := (select id from public.leave_types where name = 'Vacation');
declare activity_plan jsonb := jsonb_build_array(jsonb_build_object('code_id',activity,'st','09:00','en','10:00'));
declare shift uuid;
declare permission uuid;
declare request uuid;
begin
  if (select count(*) from public.profiles) <> 1 or (select count(*) from public.leave_entitlements) <> 1 then
    raise exception 'Employee privacy or category entitlement failed';
  end if;
  begin
    perform public.save_shift(auth.uid(),current_date,null,null,'09:00','10:00',team,null,null,'',null,activity_plan);
    raise exception 'Expected project validation';
  exception when raise_exception then
    if sqlerrm not like 'Select a client/project%' then raise; end if;
  end;
  shift := public.save_shift(auth.uid(),current_date,null,null,'09:00','10:00',team,project,null,'',null,activity_plan);
  perform public.save_shift(auth.uid(),current_date,null,null,'13:00','14:00',team,project,null,'',null,'[]');
  if (select count(*) from public.shift_entries where work_date=current_date) <> 2
    or (select count(*) from public.work_activities) <> 1 then raise exception 'Multiple shifts or activity save failed'; end if;
  begin
    perform public.save_shift(auth.uid(),current_date,null,null,'09:30','11:00',team,project,null,'','Override','[]');
    raise exception 'Expected overlap validation';
  exception when raise_exception then
    if sqlerrm not like 'This overlaps another shift%' then raise; end if;
  end;
  begin
    perform public.save_shift(auth.uid(),current_date,shift,3,'09:00','10:00',team,project,null,'',null,activity_plan);
    raise exception 'Expected stale edit rejection';
  exception when raise_exception then
    if sqlerrm not like 'This shift changed%' then raise; end if;
  end;

  permission := public.request_time_off('Permission',null,'Appointment','',
    jsonb_build_array(jsonb_build_object('day',current_date,'st','11:00','minutes',120)));
  request := public.request_time_off('Leave',vacation,'Family event','Note',
    jsonb_build_array(jsonb_build_object('day',current_date,'st','15:00','minutes',120)));
  perform set_config('timesheet.test_permission',permission::text,true);
  perform set_config('timesheet.test_leave',request::text,true);
  begin
    perform public.save_shift(auth.uid(),current_date,null,null,'12:00','12:30',team,project,null,'',null,'[]');
    raise exception 'Expected pending permission conflict';
  exception when raise_exception then
    if sqlerrm not like 'This shift conflicts%' then raise; end if;
  end;
  begin
    perform public.decide_time_off(request,'Approved','');
    raise exception 'Expected approval denial';
  exception when raise_exception then
    if sqlerrm not like 'This request cannot be changed%' then raise; end if;
  end;
  if exists (select 1 from public.leave_segments where approved_hours > 0) then
    raise exception 'Pending request affected approved hours';
  end if;
end $$;

select set_config('request.jwt.claim.sub','b0000000-0000-0000-0000-000000000002',true);
do $$
begin
  if exists (select 1 from public.shift_entries) or exists (select 1 from public.leaves)
    or exists (select 1 from public.leave_segments) or exists (select 1 from public.work_activities) then
    raise exception 'Another employee can access private records';
  end if;
end $$;

select set_config('request.jwt.claim.sub','a0000000-0000-0000-0000-000000000001',true);
do $$
declare request uuid := current_setting('timesheet.test_leave')::uuid;
declare permission uuid := current_setting('timesheet.test_permission')::uuid;
declare segment uuid;
declare team uuid := (select id from public.teams where name = 'Digital Solutions');
declare project uuid := (select id from public.projects where code = 'TE001');
begin
  update public.projects set code = 'NEW001',name = 'Updated name' where id = project;
  if not exists (select 1 from public.shift_entries where project_code = 'TE001' and project_name = 'Techbro') then
    raise exception 'The historical project snapshot changed';
  end if;
  perform public.decide_time_off(permission,'Approved','');
  perform public.decide_time_off(request,'Approved','');
  perform public.decide_time_off(request,'Approved','');
  if (select sum(approved_hours) from public.leave_segments where leave_id = request) <> 2 then
    raise exception 'Repeated approval changed the deduction';
  end if;
  select id into segment from public.leave_segments where leave_id = request;
  perform public.decide_time_off(request,'Approved','',jsonb_build_object(segment::text,120));
  perform public.decide_time_off(request,'Approved','Employee only needs one hour',jsonb_build_object(segment::text,60));
  if (select approved_hours from public.leave_segments where id = segment) <> 1 then raise exception 'Approved adjustment failed'; end if;
  perform public.save_shift('b0000000-0000-0000-0000-000000000001',current_date,null,null,'16:00','17:00',team,project,null,'',null,'[]');
  perform public.decide_time_off(request,'Cancelled','Employee cancelled plans');
  if exists (select 1 from public.leave_segments d join public.leaves l on l.id=d.leave_id where l.id = request and l.status='Approved') then
    raise exception 'Cancellation did not release the balance';
  end if;
  if not exists (select 1 from public.audit_log where table_name='projects' and before_value->>'code'='TE001')
    or not exists (select 1 from public.audit_log where table_name='leaves' and after_value->>'status'='Cancelled') then
    raise exception 'Audit trail missing';
  end if;
end $$;

select set_config('request.jwt.claim.sub','b0000000-0000-0000-0000-000000000001',true);
do $$
begin
  if (select count(*) from public.notifications) <> 6 then raise exception 'Notification or idempotency check failed'; end if;
  perform public.read_notifications();
  if exists(select 1 from public.notifications where read_at is null) then raise exception 'Mark read failed'; end if;
end $$;
rollback;
