-- Run between test-admin.sql and migrate_v6.sql to exercise the dated roster backfill.
update public.activity_codes set code = 'M0' where code = 'A001';
insert into public.roster (user_id,work_date,start_time,end_time)
values ('a0000000-0000-0000-0000-000000000001',current_date-7,'22:00','06:00');
insert into public.roster_activities (id,user_id,work_date,activity_code_id,name,code,start_time,end_time)
select 'c0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',current_date-7,
  id,name,code,'01:00','02:00' from public.activity_codes where code = 'M0';
insert into public.roster (user_id,work_date)
values ('a0000000-0000-0000-0000-000000000001',current_date-9);
insert into public.roster_activities (id,user_id,work_date,activity_code_id,name,code,start_time,end_time)
select 'c0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001',current_date-9,
  id,name,code,'09:00','11:00' from public.activity_codes where code = 'M0';
insert into public.leave_allocations (user_id,leave_type_id,year,allocated_hours)
select 'a0000000-0000-0000-0000-000000000001',id,extract(year from current_date-7)::int,75
from public.leave_types where name = 'Vacation';
insert into public.leaves (id,user_id,from_date,to_date,leave_type_id,status)
select 'd0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',current_date-7,current_date-7,id,'Approved'
from public.leave_types where name = 'Vacation';
