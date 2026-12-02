-- Run after schema.sql on a fresh project, or after migrate_v5.sql on an existing project.
-- The whole migration is atomic. See README.md for first-admin provisioning.
begin;

create table public.employee_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  active boolean not null default true
);
insert into public.employee_categories (name) values ('Regular Employee'), ('Intern');

alter table public.teams add column code text, add column active boolean not null default true,
  add column project_rule text not null default 'optional' check (project_rule in ('optional','required','hidden'));
insert into public.teams (name, code, project_rule) values
  ('Digital Solutions','DS001','required'), ('Learning','L001','optional'),
  ('Innovation','I001','optional'), ('HR',null,'optional'), ('IT',null,'optional')
on conflict (name) do update set code = excluded.code, project_rule = excluded.project_rule;
create unique index teams_code_unique on public.teams (upper(trim(code))) where code is not null;
alter table public.teams add check (length(trim(name)) > 0 and (code is null or length(trim(code)) > 0));

alter table public.activity_codes add column common boolean not null default true;
-- Give existing codes unique catalog identifiers without modifying their historical snapshots.
with duplicates as (
  select id, row_number() over (partition by upper(trim(code)) order by sort,id) as position
  from public.activity_codes
)
update public.activity_codes a set code = a.code || '-' || a.id::text
from duplicates d where d.id = a.id and d.position > 1;
update public.activity_codes set code = id::text where trim(code) = '';
update public.activity_codes set name = code where trim(name) = '';
create unique index activity_codes_code_unique on public.activity_codes (upper(trim(code)));
alter table public.activity_codes add check (length(trim(code)) > 0 and length(trim(name)) > 0);
insert into public.activity_codes (name, code, color, paid, sort) values
  ('Internal Meeting','A001','#90C978',true,1), ('External Meeting','C001','#FED201',true,2),
  ('Break','B001','#9AA0A6',false,5) on conflict do nothing;

create table public.team_activity_codes (
  team_id uuid not null references public.teams,
  activity_code_id uuid not null references public.activity_codes,
  primary key (team_id, activity_code_id)
);
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  client text not null check (length(trim(client)) > 0),
  code text not null check (length(trim(code)) > 0),
  active boolean not null default true
);
create unique index projects_code_unique on public.projects (upper(trim(code)));
insert into public.projects (name, client, code) values
  ('Chandantech','Chandantech','CH001'), ('Techbro','Techbro','TE001'), ('SAUR','SAUR','SA001');

alter table public.profiles
  add column category_id uuid references public.employee_categories,
  add column activation_required boolean not null default false,
  add column activation_delivery text not null default 'Not sent',
  add column activation_error text,
  add column daily_hours numeric not null default 8 check (daily_hours > 0 and daily_hours <= 24),
  add column work_days int[] not null default array[1,2,3,4,5,6,7]
    check (cardinality(work_days) > 0 and work_days <@ array[1,2,3,4,5,6,7]),
  add column work_start time not null default '09:00',
  add column work_end time not null default '17:00',
  add check (work_end > work_start);
update public.profiles set category_id = (select id from public.employee_categories where name = 'Regular Employee');
alter table public.profiles alter column category_id set not null;

create table public.shift_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles,
  work_date date not null,
  starts_at timestamp not null,
  ends_at timestamp not null check (ends_at > starts_at),
  template_id uuid references public.shifts on delete set null,
  label text not null default 'Shift',
  team_id uuid references public.teams,
  team_code text,
  team_name text,
  project_id uuid references public.projects,
  project_code text,
  project_name text,
  client_name text,
  notes text not null default '',
  overlap_reason text,
  revision bigint not null default 0,
  check (starts_at::date = work_date)
);
create index shift_entries_user_date on public.shift_entries (user_id,work_date);
create table public.work_activities (
  id uuid primary key default gen_random_uuid(),
  shift_entry_id uuid not null references public.shift_entries on delete cascade,
  user_id uuid not null references public.profiles,
  work_date date not null,
  activity_code_id uuid references public.activity_codes,
  code text,
  name text not null,
  color text not null,
  paid boolean not null,
  starts_at timestamp not null,
  ends_at timestamp not null check (ends_at > starts_at),
  notes text not null default ''
);
create index work_activities_entry on public.work_activities (shift_entry_id);
create index work_activities_user_date on public.work_activities (user_id,work_date);

insert into public.shift_entries
  (user_id,work_date,starts_at,ends_at,template_id,label,team_id,team_code,team_name)
select r.user_id, r.work_date,
  case when times.start_time is not null and times.end_time is not null then r.work_date + times.start_time else orphan.starts_at end,
  case when times.start_time is not null and times.end_time is not null then r.work_date + times.end_time +
    case when times.end_time <= times.start_time then interval '1 day' else interval '0' end else orphan.ends_at end,
  s.id, coalesce(s.name,'Shift'), t.id, t.code, t.name
from public.roster r join public.profiles p on p.id = r.user_id
left join public.shifts s on s.id = coalesce(r.shift_id,p.shift_id)
left join public.teams t on t.id = p.team_id
cross join lateral (values (coalesce(r.start_time,s.start_time),coalesce(r.end_time,s.end_time))) times(start_time,end_time)
left join lateral (
  select min(r.work_date + a.start_time) as starts_at,
    max(r.work_date + a.end_time + case when a.end_time <= a.start_time then interval '1 day' else interval '0' end) as ends_at
  from public.roster_activities a where a.user_id = r.user_id and a.work_date = r.work_date
) orphan on times.start_time is null or times.end_time is null
where not r.is_off and ((times.start_time is not null and times.end_time is not null) or orphan.starts_at is not null);

insert into public.work_activities
  (id,shift_entry_id,user_id,work_date,activity_code_id,code,name,color,paid,starts_at,ends_at)
select a.id, e.id, e.user_id, e.work_date, a.activity_code_id, a.code, a.name, a.color, a.paid,
  times.starts_at, e.work_date + a.end_time +
    case when e.work_date + a.end_time <= times.starts_at then interval '1 day' else interval '0' end
from public.shift_entries e join public.roster_activities a using (user_id,work_date)
cross join lateral (values (e.work_date + a.start_time +
  case when e.ends_at::date > e.work_date and a.start_time < e.starts_at::time then interval '1 day' else interval '0' end)) times(starts_at);

insert into public.work_activities
  (shift_entry_id,user_id,work_date,activity_code_id,code,name,color,paid,starts_at,ends_at)
select e.id, e.user_id, e.work_date, a.activity_code_id, a.code, a.name, a.color, a.paid,
  times.starts_at, e.work_date + a.end_time +
    case when e.work_date + a.end_time <= times.starts_at then interval '1 day' else interval '0' end
from public.shift_entries e join public.shift_activities a on a.shift_id = e.template_id
cross join lateral (values (e.work_date + a.start_time +
  case when e.ends_at::date > e.work_date and a.start_time < e.starts_at::time then interval '1 day' else interval '0' end)) times(starts_at);

alter table public.leave_types add column active boolean not null default true;
insert into public.leave_types (name,color,paid,sort)
select 'Unpaid Leave','#6b7280',false,5
where not exists (select 1 from public.leave_types where name in ('Unpaid','Unpaid Leave'));
alter table public.leaves drop constraint if exists leaves_status_check;
alter table public.leaves add check (status in ('Pending','Approved','Rejected','Cancelled','Correction requested'));
alter table public.leaves
  add column kind text not null default 'Leave' check (kind in ('Leave','Permission')),
  add column type_name text,
  add column note text not null default '',
  add column team_id uuid references public.teams,
  add column team_name text,
  add column decided_at timestamptz;
update public.leaves l set type_name = (select name from public.leave_types where id = l.leave_type_id),
  team_id = p.team_id, team_name = (select name from public.teams where id = p.team_id)
from public.profiles p where p.id = l.user_id;

create table public.leave_years (
  year int primary key check (year between 1900 and 9998),
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  exclude using gist (daterange(starts_on, ends_on, '[]') with &&)
);
insert into public.leave_years (year,starts_on,ends_on)
select year,make_date(year,1,1),make_date(year,12,31)
from (select extract(year from current_date)::int as year union select year from public.leave_allocations
  union select distinct extract(year from d)::int from public.leaves l
    cross join lateral generate_series(l.from_date,l.to_date,interval '1 day') d) years;

create table public.leave_policies (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.employee_categories,
  leave_type_id uuid not null references public.leave_types,
  year int not null references public.leave_years,
  effective_on date not null,
  hours numeric check (hours >= 0),
  scope text not null check (scope in ('new','all','selected')),
  selected_users uuid[] not null default '{}',
  created_by uuid references public.profiles,
  created_at timestamptz not null default clock_timestamp()
);
create index leave_policies_lookup on public.leave_policies (category_id,year,leave_type_id,effective_on desc,created_at desc);
create table public.leave_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles,
  leave_type_id uuid not null references public.leave_types,
  year int not null references public.leave_years,
  effective_on date not null,
  hours numeric check (hours >= 0),
  source text not null check (source in ('legacy','policy','override')),
  policy_id uuid references public.leave_policies,
  created_by uuid references public.profiles,
  created_at timestamptz not null default clock_timestamp()
);
create index leave_entitlements_lookup on public.leave_entitlements (user_id,year,leave_type_id,effective_on desc,created_at desc);
insert into public.leave_entitlements (user_id,leave_type_id,year,effective_on,hours,source,created_by)
select user_id,leave_type_id,year,make_date(year,1,1),allocated_hours,'legacy',updated_by from public.leave_allocations;
-- Preserve the prior fallback on upgrades only when a type had real leave history.
insert into public.leave_entitlements (user_id,leave_type_id,year,effective_on,hours,source)
select distinct l.user_id,t.id,y.year,y.starts_on,t.hours_per_year,'legacy'
from public.leaves l join public.leave_types t on t.id = l.leave_type_id
join public.leave_years y on l.from_date <= y.ends_on and l.to_date >= y.starts_on
where not exists (select 1 from public.leave_allocations a
  where a.user_id = l.user_id and a.leave_type_id = t.id and a.year = y.year);

create table public.leave_segments (
  id uuid primary key default gen_random_uuid(),
  leave_id uuid not null references public.leaves,
  user_id uuid not null references public.profiles,
  work_date date not null,
  starts_at timestamp not null,
  ends_at timestamp not null check (ends_at > starts_at),
  requested_hours numeric not null check (requested_hours > 0),
  approved_hours numeric not null default 0 check (approved_hours between 0 and requested_hours),
  year int references public.leave_years,
  unique (leave_id,work_date)
);
create index leave_segments_user_date on public.leave_segments (user_id,work_date);
insert into public.leave_segments (leave_id,user_id,work_date,starts_at,ends_at,requested_hours,approved_hours,year)
select l.id,l.user_id,d.day,start_at,end_at,hours,case when l.status = 'Approved' then hours else 0 end,y.year
from public.leaves l cross join lateral generate_series(l.from_date,l.to_date,interval '1 day') as dates(value)
cross join lateral (values (dates.value::date)) d(day)
join public.leave_years y on d.day between y.starts_on and y.ends_on
join public.profiles p on p.id = l.user_id
left join public.roster r on r.user_id = l.user_id and r.work_date = d.day
left join public.shifts sh on sh.id = case when r.is_off or (r.user_id is not null and r.shift_id is null) then null
  else coalesce(r.shift_id,p.shift_id) end
cross join lateral (values (case when not coalesce(r.is_off,false) and r.start_time is not null and r.end_time is not null
  then r.start_time else coalesce(sh.start_time,p.work_start) end,
  case when not coalesce(r.is_off,false) and r.start_time is not null and r.end_time is not null
  then r.end_time else coalesce(sh.end_time,p.work_end) end)) times(st,en)
cross join lateral (values (d.day + times.st,d.day + times.en +
  case when times.en <= times.st then interval '1 day' else interval '0' end)) span(start_at,end_at)
cross join lateral (values (extract(epoch from end_at-start_at)/3600)) duration(hours);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles,
  leave_id uuid not null references public.leaves,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user on public.notifications (user_id,created_at desc);
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;
create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid,
  table_name text not null,
  action text not null,
  before_value jsonb,
  after_value jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active and not activation_required)
$$;
create function public.has_access() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and not activation_required)
$$;
create function public.can_read_employee(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.has_access() and (p_user = auth.uid() or public.is_admin())
$$;

create function public.record_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.audit_log (actor_id,table_name,action,before_value,after_value)
  values (auth.uid(),tg_table_name,tg_op,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;

do $$
declare tbl text;
begin
  foreach tbl in array array['employee_categories','team_activity_codes','projects','shift_entries','work_activities',
    'leave_years','leave_policies','leave_entitlements','leave_segments','notifications','audit_log'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from anon, authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
  end loop;
  foreach tbl in array array['employee_categories','teams','activity_codes','team_activity_codes','projects',
    'shift_entries','work_activities','leave_years','leave_types','leave_policies','leave_entitlements','leaves',
    'leave_segments','profiles','shifts','shift_activities','roster'] loop
    execute format('create trigger v6_audit after insert or update or delete on public.%I
      for each row execute function public.record_change()',tbl);
  end loop;
  foreach tbl in array array['employee_categories','team_activity_codes','projects','leave_years'] loop
    execute format('create policy v6_setup_read on public.%I for select to authenticated using (public.has_access())',tbl);
  end loop;
  foreach tbl in array array['employee_categories','projects','team_activity_codes','leave_years'] loop
    execute format('create policy v6_setup_admin on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',tbl);
    execute format('grant insert,update on public.%I to authenticated',tbl);
  end loop;
  foreach tbl in array array['shift_entries','work_activities','leave_entitlements','leave_segments'] loop
    execute format('create policy v6_personal_read on public.%I for select to authenticated using (public.can_read_employee(user_id))',tbl);
  end loop;
end $$;
grant delete on public.team_activity_codes to authenticated;
create policy v6_policy_read on public.leave_policies for select to authenticated using (public.is_admin());
create policy v6_audit_read on public.audit_log for select to authenticated using (public.is_admin());
create policy v6_notice_read on public.notifications for select to authenticated using (public.has_access() and user_id = auth.uid());

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
revoke update on public.profiles from authenticated, anon;
grant update (full_name,role,team_id,shift_id,active,category_id,daily_hours,work_days,work_start,work_end)
  on public.profiles to authenticated;

drop policy if exists teams_read on public.teams;
drop policy if exists shifts_read on public.shifts;
drop policy if exists accodes_read on public.activity_codes;
drop policy if exists shact_read on public.shift_activities;
drop policy if exists ltypes_read on public.leave_types;
create policy teams_read on public.teams for select to authenticated using (public.has_access());
create policy shifts_read on public.shifts for select to authenticated using (public.has_access());
create policy accodes_read on public.activity_codes for select to authenticated using (public.has_access());
create policy shact_read on public.shift_activities for select to authenticated using (public.has_access());
create policy ltypes_read on public.leave_types for select to authenticated using (public.has_access());
revoke delete on public.teams,public.activity_codes,public.leave_types from authenticated,anon;

drop policy if exists roster_read on public.roster;
drop policy if exists roster_self on public.roster;
drop policy if exists roster_admin on public.roster;
drop policy if exists ra_read on public.roster_activities;
drop policy if exists ra_self on public.roster_activities;
drop policy if exists ra_admin on public.roster_activities;
drop policy if exists lalloc_read on public.leave_allocations;
drop policy if exists lalloc_admin on public.leave_allocations;
drop policy if exists leaves_read on public.leaves;
drop policy if exists leaves_insert on public.leaves;
drop policy if exists leaves_update on public.leaves;
drop policy if exists leaves_delete on public.leaves;
create policy roster_read on public.roster for select to authenticated using (public.can_read_employee(user_id));
create policy ra_read on public.roster_activities for select to authenticated using (public.can_read_employee(user_id));
create policy lalloc_read on public.leave_allocations for select to authenticated using (public.can_read_employee(user_id));
create policy leaves_read on public.leaves for select to authenticated using (public.can_read_employee(user_id));
revoke insert,update,delete on public.roster,public.roster_activities,public.leave_allocations,public.leaves from authenticated,anon;

-- Earlier deployments may retain the retired clock API and records.
do $$
begin
  if to_regclass('public.time_logs') is not null then
    execute 'revoke all on public.time_logs from authenticated,anon';
  end if;
  if to_regprocedure('public.clock_in()') is not null then
    execute 'revoke all on function public.clock_in() from public,authenticated,anon';
  end if;
  if to_regprocedure('public.clock_out()') is not null then
    execute 'revoke all on function public.clock_out() from public,authenticated,anon';
  end if;
end $$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
-- Admin account creation writes the user row, then sets app_metadata in a
-- second statement in the same transaction. This trigger is deferred to
-- commit time and re-reads the row so it sees that final metadata instead
-- of the empty snapshot captured at insert.
declare setup jsonb;
declare category uuid;
declare team uuid;
begin
  select raw_app_meta_data->'timesheet_setup' into setup from auth.users where id = new.id;
  category := (setup->>'category_id')::uuid;
  team := (setup->>'team_id')::uuid;
  if setup is null then
    raise exception 'An administrator must provision timesheet accounts';
  end if;
  if not exists (select 1 from public.employee_categories where id = category and active) then
    raise exception 'Choose an active employee category';
  end if;
  if team is not null and not exists (select 1 from public.teams where id = team and active) then
    raise exception 'Choose an active team';
  end if;
  insert into public.profiles (id,full_name,email,role,category_id,team_id,shift_id,activation_required)
  values (new.id,setup->>'full_name',new.email,setup->>'role',category,team,(setup->>'shift_id')::uuid,true);
  insert into public.leave_entitlements (user_id,leave_type_id,year,effective_on,hours,source,policy_id,created_by)
  select new.id,p.leave_type_id,p.year,p.effective_on,p.hours,'policy',p.id,(setup->>'actor_id')::uuid
  from public.leave_policies p join public.leave_years y using (year)
  where p.category_id = category and y.ends_on >= current_date
    and p.id = (select newest.id from public.leave_policies newest where newest.category_id = category
      and newest.leave_type_id = p.leave_type_id and newest.year = p.year
      and greatest(newest.effective_on,current_date) = greatest(p.effective_on,current_date)
      order by newest.effective_on desc,newest.created_at desc limit 1);
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create constraint trigger on_auth_user_created after insert on auth.users
deferrable initially deferred for each row execute function public.handle_new_user();

-- Serialize mutations affecting one employee's availability and balances.
create function public.lock_employee(p_user uuid) returns void
language sql set search_path = public, pg_temp as $$
  select pg_advisory_xact_lock(hashtextextended(p_user::text,0))
$$;

create function public.save_shift(p_user uuid,p_day date,p_id uuid,p_revision bigint,p_start time,p_end time,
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
  if p_team is not null then select * into team from public.teams where id = p_team; end if;
  if team.id is null or (not team.active and team.id is distinct from entry.team_id) then
    raise exception 'Choose an active team';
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
      if not team.active or (project.id is not null and not project.active) then
        raise exception 'Choose active setup values before adding an activity';
      end if;
      select * into catalog from public.activity_codes c where c.id = item.code_id and c.active
        and (c.common or exists (select 1 from public.team_activity_codes m where m.team_id = team.id and m.activity_code_id = c.id));
      if not found then raise exception 'Choose an active activity code available for this team'; end if;
      if item.id is not null then delete from public.work_activities where id = item.id; end if;
      insert into public.work_activities (shift_entry_id,user_id,work_date,activity_code_id,code,name,color,paid,starts_at,ends_at,notes)
      values (entry.id,p_user,p_day,catalog.id,catalog.code,catalog.name,catalog.color,catalog.paid,ast,aen,coalesce(item.note,''))
      returning id into item.id;
    else
      if team.id is distinct from old_team
        and not exists (select 1 from public.activity_codes c where c.id = item.code_id and c.active and
          (c.common or exists (select 1 from public.team_activity_codes m where m.team_id = team.id and m.activity_code_id = c.id))) then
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

create function public.entitlement_on(p_user uuid,p_type uuid,p_year int,p_day date)
returns setof public.leave_entitlements
language sql stable set search_path = public, pg_temp as $$
  select * from public.leave_entitlements
  where user_id = p_user and leave_type_id = p_type and year = p_year and effective_on <= p_day
  order by effective_on desc,created_at desc,id desc limit 1
$$;

create function public.save_leave_policy(p_category uuid,p_type uuid,p_year int,p_effective date,
  p_hours numeric,p_scope text,p_users uuid[])
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare policy_id uuid;
declare employee record;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if not exists (select 1 from public.leave_years where year = p_year and p_effective between starts_on and ends_on) then
    raise exception 'Effective date must fall in the selected leave year';
  end if;
  if p_scope is null or p_scope not in ('new','all','selected') then raise exception 'Choose a policy scope'; end if;
  if not exists (select 1 from public.employee_categories where id = p_category and active)
    or not exists (select 1 from public.leave_types where id = p_type and active) then
    raise exception 'Choose an active category and leave type';
  end if;
  if p_scope = 'selected' and (coalesce(cardinality(p_users),0) = 0 or exists (
    select 1 from unnest(p_users) as user_ids(id) where not exists (
      select 1 from public.profiles p where p.id = user_ids.id and p.category_id = p_category and p.active))) then
    raise exception 'Select active employees from the chosen category';
  end if;
  insert into public.leave_policies (category_id,leave_type_id,year,effective_on,hours,scope,selected_users,created_by)
  values (p_category,p_type,p_year,p_effective,p_hours,p_scope,
    case when p_scope = 'selected' then p_users else '{}'::uuid[] end,auth.uid())
  returning id into policy_id;
  if p_scope <> 'new' then
    for employee in select id from public.profiles where active and category_id = p_category
      and (p_scope = 'all' or id = any(p_users)) order by id
    loop
      perform public.lock_employee(employee.id);
      if not exists (select 1 from public.entitlement_on(employee.id,p_type,p_year,p_effective) where source = 'override') then
        insert into public.leave_entitlements (user_id,leave_type_id,year,effective_on,hours,source,policy_id,created_by)
        values (employee.id,p_type,p_year,p_effective,p_hours,'policy',policy_id,auth.uid());
      end if;
    end loop;
  end if;
  return policy_id;
end $$;

create function public.save_leave_override(p_user uuid,p_type uuid,p_year int,p_effective date,p_hours numeric)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if not exists (select 1 from public.leave_years where year = p_year and p_effective between starts_on and ends_on) then
    raise exception 'Effective date must fall in the selected leave year';
  end if;
  if not exists (select 1 from public.profiles where id = p_user and active)
    or not exists (select 1 from public.leave_types where id = p_type and active) then
    raise exception 'Choose an active employee and leave type';
  end if;
  perform public.lock_employee(p_user);
  insert into public.leave_entitlements (user_id,leave_type_id,year,effective_on,hours,source,created_by)
  values (p_user,p_type,p_year,p_effective,p_hours,'override',auth.uid());
end $$;

create function public.guard_leave_year() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new is distinct from old and
    (exists (select 1 from public.leave_policies where year = old.year)
      or exists (select 1 from public.leave_entitlements where year = old.year)
      or exists (select 1 from public.leave_segments where year = old.year)) then
    raise exception 'A leave year with policies, entitlements, or requests cannot change dates';
  end if;
  return new;
end $$;
create trigger v6_guard_leave_year before update on public.leave_years
  for each row execute function public.guard_leave_year();

create function public.request_time_off(p_kind text,p_type uuid,p_reason text,p_note text,p_segments jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare employee public.profiles%rowtype;
declare leave_type public.leave_types%rowtype;
declare shift_template public.shifts%rowtype;
declare entry record;
declare entitlement public.leave_entitlements%rowtype;
declare req_id uuid;
declare yr int;
declare first_day date;
declare last_day date;
declare s timestamp;
declare e timestamp;
declare schedule_start time;
declare schedule_end time;
declare used numeric;
begin
  if not public.has_access() then raise exception 'Account access required'; end if;
  if p_kind is null or p_kind not in ('Leave','Permission') or nullif(trim(p_reason),'') is null then
    raise exception 'Choose a request type and enter a reason';
  end if;
  if jsonb_typeof(p_segments) is distinct from 'array' or jsonb_array_length(p_segments) not between 1 and 366 then
    raise exception 'Enter one to 366 dates of time off';
  end if;
  select min(day),max(day) into first_day,last_day from jsonb_to_recordset(p_segments) as d(day date);
  if p_kind = 'Permission' and jsonb_array_length(p_segments) <> 1 then
    raise exception 'Hourly permission covers one date per request';
  end if;
  perform public.lock_employee(auth.uid());
  select * into employee from public.profiles where id = auth.uid();
  select * into shift_template from public.shifts where id = employee.shift_id;
  schedule_start := case when shift_template.end_time > shift_template.start_time then shift_template.start_time else employee.work_start end;
  schedule_end := case when shift_template.end_time > shift_template.start_time then shift_template.end_time else employee.work_end end;
  if p_kind = 'Leave' then
    select * into leave_type from public.leave_types where id = p_type and active;
    if not found then raise exception 'Choose an active leave type'; end if;
  end if;
  insert into public.leaves (user_id,from_date,to_date,leave_type_id,type_name,kind,reason,note,team_id,team_name)
  values (employee.id,first_day,last_day,leave_type.id,coalesce(leave_type.name,'Hourly Permission'),p_kind,
    trim(p_reason),coalesce(p_note,''),employee.team_id,(select name from public.teams where id = employee.team_id))
  returning id into req_id;
  for entry in select * from jsonb_to_recordset(p_segments) as d(day date,st time,minutes int) order by day loop
    if entry.day is null or entry.st is null or entry.minutes is null or entry.minutes <= 0 or entry.minutes > employee.daily_hours * 60 then
      raise exception 'Enter a start time and hours within the employee daily working limit';
    end if;
    s := entry.day + entry.st;
    e := s + make_interval(mins => entry.minutes);
    if not (extract(isodow from entry.day)::int = any(employee.work_days))
      or exists (select 1 from public.roster where user_id = employee.id and work_date = entry.day and is_off) then
      raise exception '% is outside the employee working schedule',entry.day;
    end if;
    if (s < entry.day + schedule_start or e > entry.day + schedule_end)
      and not exists (select 1 from public.shift_entries where user_id = employee.id and work_date = entry.day
        and starts_at >= entry.day and ends_at <= entry.day + 1
        and (starts_at = e or ends_at = s)) then
      raise exception 'Time off on % must fit the working hours or adjoin a scheduled work period',entry.day;
    end if;
    if e > entry.day + 1 then raise exception 'Time off must finish on the selected date'; end if;
    if exists (select 1 from public.shift_entries where user_id = employee.id and starts_at < e and ends_at > s)
      or exists (select 1 from public.work_activities where user_id = employee.id and starts_at < e and ends_at > s) then
      raise exception 'Time off on % overlaps a shift or activity. Adjust the shift before submitting',entry.day;
    end if;
    if exists (select 1 from public.leave_segments d join public.leaves l on l.id = d.leave_id
      where d.user_id = employee.id and (l.status = 'Pending' or (l.status = 'Approved' and d.approved_hours > 0))
        and d.starts_at < e and d.ends_at > s) then
      raise exception 'Time off on % overlaps another request',entry.day;
    end if;
    select coalesce(sum(case when l.status = 'Approved' then d.approved_hours else d.requested_hours end),0) into used
    from public.leave_segments d join public.leaves l on l.id = d.leave_id
    where d.user_id = employee.id and d.work_date = entry.day and l.status in ('Approved','Pending');
    if used + entry.minutes::numeric/60 > employee.daily_hours + 0.000001 then
      raise exception 'Time off on % exceeds the daily working-hour limit',entry.day;
    end if;
    if p_kind = 'Leave' then
      select year into yr from public.leave_years where entry.day between starts_on and ends_on;
      if yr is null then raise exception 'An admin must configure the leave year covering %',entry.day; end if;
      select * into entitlement from public.entitlement_on(employee.id,p_type,yr,entry.day);
      if not found then raise exception 'No entitlement is available for this leave type on %',entry.day; end if;
      select coalesce(sum(case when l.status = 'Approved' then d.approved_hours else d.requested_hours end),0) into used
      from public.leave_segments d join public.leaves l on l.id = d.leave_id
      where d.user_id = employee.id and d.year = yr and l.leave_type_id = p_type and l.status in ('Approved','Pending');
      if entitlement.hours is not null and used + entry.minutes::numeric / 60 > entitlement.hours + 0.000001 then
        raise exception 'The request exceeds the available balance after pending holds for leave year %',yr;
      end if;
    end if;
    insert into public.leave_segments (leave_id,user_id,work_date,starts_at,ends_at,requested_hours,year)
    values (req_id,employee.id,entry.day,s,e,entry.minutes::numeric/60,yr);
  end loop;
  insert into public.notifications (user_id,leave_id,message)
  values (employee.id,req_id,p_kind || ' request submitted for ' || first_day::text || '.');
  return req_id;
end $$;

create function public.decide_time_off(p_id uuid,p_status text,p_comment text,p_minutes jsonb default '{}')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare request public.leaves%rowtype;
declare entry public.leave_segments%rowtype;
declare entitlement public.leave_entitlements%rowtype;
declare allowed int;
declare used numeric;
declare new_end timestamp;
begin
  select * into request from public.leaves where id = p_id;
  if not found or not public.can_read_employee(request.user_id) then raise exception 'Request access denied'; end if;
  perform public.lock_employee(request.user_id);
  select * into request from public.leaves where id = p_id;
  if p_status not in ('Approved','Rejected','Cancelled','Correction requested') or p_status is null
    or (not public.is_admin() and (p_status <> 'Cancelled' or request.status not in ('Pending','Correction requested'))) then
    raise exception 'This request cannot be changed by your account';
  end if;
  if p_status = request.status and (p_status <> 'Approved' or not exists (
    select 1 from public.leave_segments d where d.leave_id = p_id
      and (p_minutes->>d.id::text)::int is distinct from round(d.approved_hours * 60)::int
      and p_minutes ? d.id::text)) then return; end if;
  if request.status not in ('Pending','Approved','Correction requested')
    or (request.status = 'Approved' and p_status not in ('Approved','Cancelled'))
    or (request.status = 'Correction requested' and p_status <> 'Cancelled') then
    raise exception 'This request status cannot change to the selected status';
  end if;
  if (request.status = 'Approved' or p_status in ('Rejected','Correction requested'))
    and nullif(trim(p_comment),'') is null then raise exception 'Enter the reason for this decision'; end if;
  if p_status = 'Approved' then
    for entry in select * from public.leave_segments where leave_id = p_id order by work_date loop
      allowed := coalesce((p_minutes->>entry.id::text)::int,
        round((case when request.status = 'Approved' then entry.approved_hours else entry.requested_hours end) * 60)::int);
      if allowed < 0 or allowed > round((case when request.status = 'Approved' then entry.approved_hours
          else entry.requested_hours end) * 60) then
        raise exception 'Approved time must be within the requested or previously approved hours';
      end if;
      new_end := entry.starts_at + make_interval(mins => allowed);
      if request.status <> 'Approved' and allowed > 0 then
        if exists (select 1 from public.shift_entries where user_id = request.user_id and starts_at < new_end and ends_at > entry.starts_at)
          or exists (select 1 from public.work_activities where user_id = request.user_id and starts_at < new_end and ends_at > entry.starts_at)
          or exists (select 1 from public.leave_segments d join public.leaves l on l.id = d.leave_id
            where d.user_id = request.user_id and l.id <> p_id and l.status in ('Pending','Approved')
            and (l.status = 'Pending' or d.approved_hours > 0) and d.starts_at < new_end and d.ends_at > entry.starts_at) then
          raise exception 'The approved time on % overlaps recorded work or other time off',entry.work_date;
        end if;
        if request.kind = 'Leave' then
          select * into entitlement from public.entitlement_on(request.user_id,request.leave_type_id,entry.year,entry.work_date);
          if not found then raise exception 'No leave entitlement is available on %',entry.work_date; end if;
          select coalesce(sum(d.approved_hours),0) into used
          from public.leave_segments d join public.leaves l on l.id = d.leave_id
          where d.user_id = request.user_id and d.year = entry.year and l.leave_type_id = request.leave_type_id
            and (l.status = 'Approved' or (l.id = p_id and d.work_date < entry.work_date));
          if entitlement.hours is not null and used + allowed::numeric/60 > entitlement.hours + 0.000001 then
            raise exception 'Approval exceeds the available leave balance for year %',entry.year;
          end if;
        end if;
      end if;
      update public.leave_segments set approved_hours = allowed::numeric/60,
        ends_at = case when allowed > 0 then new_end else ends_at end where id = entry.id;
    end loop;
    if not exists (select 1 from public.leave_segments where leave_id = p_id and approved_hours > 0) then
      raise exception 'Approve positive hours or cancel/reject the request';
    end if;
  end if;
  update public.leaves set status = p_status, decided_by = auth.uid(), decided_at = now(),
    admin_comment = nullif(trim(p_comment),'') where id = p_id;
  insert into public.notifications (user_id,leave_id,message) values
    (request.user_id,p_id,request.kind || ' request for ' || request.from_date::text || ': ' ||
      case when request.status = 'Approved' and p_status = 'Approved' then 'Approved hours adjusted' else p_status end || '.');
end $$;

create function public.read_notifications() returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.notifications set read_at = now() where user_id = auth.uid() and read_at is null and public.has_access()
$$;

create function public.delete_shift(p_user uuid,p_id uuid,p_revision bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.can_read_employee(p_user) then raise exception 'Shift access denied'; end if;
  perform public.lock_employee(p_user);
  delete from public.shift_entries where id = p_id and user_id = p_user and revision = p_revision;
  if not found then raise exception 'This shift was removed or changed. Refresh and try again'; end if;
end $$;

create function public.set_day_off(p_user uuid,p_day date,p_off boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.can_read_employee(p_user) then raise exception 'Schedule access denied'; end if;
  perform public.lock_employee(p_user);
  if not exists (select 1 from public.profiles where id = p_user and active and not activation_required) then
    raise exception 'Choose an active employee';
  end if;
  if p_off then
    if exists (select 1 from public.shift_entries where user_id = p_user and starts_at < p_day + 1 and ends_at > p_day)
      or exists (select 1 from public.leave_segments d join public.leaves l on l.id = d.leave_id where
        d.user_id = p_user and d.work_date = p_day and (l.status = 'Pending' or (l.status = 'Approved' and d.approved_hours > 0))) then
      raise exception 'Resolve scheduled shifts or time off before marking this date off';
    end if;
    insert into public.roster (user_id,work_date,is_off) values (p_user,p_day,true)
      on conflict (user_id,work_date) do update set is_off = true;
  else
    update public.roster set is_off = false where user_id = p_user and work_date = p_day and is_off;
  end if;
end $$;

revoke all on function public.record_change(),public.handle_new_user(),public.guard_leave_year(),
  public.lock_employee(uuid),public.entitlement_on(uuid,uuid,int,date) from public,anon,authenticated;
revoke all on function public.is_admin(),public.has_access(),public.can_read_employee(uuid),
  public.save_shift(uuid,date,uuid,bigint,time,time,uuid,uuid,uuid,text,text,jsonb),public.delete_shift(uuid,uuid,bigint),
  public.set_day_off(uuid,date,boolean),public.save_leave_policy(uuid,uuid,int,date,numeric,text,uuid[]),
  public.save_leave_override(uuid,uuid,int,date,numeric),public.request_time_off(text,uuid,text,text,jsonb),
  public.decide_time_off(uuid,text,text,jsonb),public.read_notifications() from public,anon;
grant execute on function public.is_admin(),public.has_access(),public.can_read_employee(uuid),
  public.save_shift(uuid,date,uuid,bigint,time,time,uuid,uuid,uuid,text,text,jsonb),public.delete_shift(uuid,uuid,bigint),
  public.set_day_off(uuid,date,boolean),public.save_leave_policy(uuid,uuid,int,date,numeric,text,uuid[]),
  public.save_leave_override(uuid,uuid,int,date,numeric),public.request_time_off(text,uuid,text,text,jsonb),
  public.decide_time_off(uuid,text,text,jsonb),public.read_notifications() to authenticated;

commit;
