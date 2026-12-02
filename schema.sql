-- Fresh projects: run this baseline, bootstrap the first admin as described in README.md,
-- then run migrate_v6.sql. Upgrades use the applicable versioned migrations.

create extension if not exists pgcrypto;

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null unique
);
create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  start_time time not null,
  end_time time not null
);
-- Admin-managed catalog of activity codes (Internal Meeting/M0, Break/00, etc.) — Team & setup
-- manages this; it is never hardcoded in the app. Deactivate (don't delete) codes still in use.
create table public.activity_codes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null,
  color text not null default '#2F6B3E',
  paid boolean not null default true,
  active boolean not null default true,
  sort int not null default 0
);
-- Named sub-blocks inside a shift template (Teams-style "shift activities"), e.g. Lunch.
-- name/code/color are a snapshot copied from activity_codes at insert time, so renaming,
-- recoloring or deactivating a code later never changes historical rows.
create table public.shift_activities (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  activity_code_id uuid references public.activity_codes(id) on delete set null,
  name text not null,
  code text,
  color text not null default '#2F6B3E',
  start_time time not null,
  end_time time not null,
  paid boolean not null default true
);
create index on public.shift_activities(shift_id);
-- Configurable time-off reasons. Per-employee yearly allocations live in leave_allocations;
-- hours_per_year here is only a convenience default pre-filled when allocating a new employee.
create table public.leave_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default '#2F6B3E',
  hours_per_year numeric,
  paid boolean not null default true,
  sort int not null default 0
);
create table public.leave_allocations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  leave_type_id uuid not null references public.leave_types(id) on delete cascade,
  year int not null,
  allocated_hours numeric,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (user_id, leave_type_id, year)
);
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text,
  role text not null default 'employee' check (role in ('admin','employee')),
  team_id uuid references public.teams(id) on delete set null,
  shift_id uuid references public.shifts(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.leave_allocations add constraint leave_allocations_user_fk
  foreign key (user_id) references public.profiles(id) on delete cascade;
alter table public.leave_allocations add constraint leave_allocations_updated_by_fk
  foreign key (updated_by) references public.profiles(id);
-- Employees set their own day's time frame here (no admin assignment required); admin can
-- still override anyone's. shift_id is optional — employees can just pick start/end directly.
create table public.roster (
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  shift_id uuid references public.shifts(id) on delete set null,
  is_off boolean not null default false,
  start_time time,
  end_time time,
  primary key (user_id, work_date)
);
-- A custom, one-day-only set of named activities (Teams-style), scoped to one person's one day.
-- name/code/color are a snapshot from activity_codes, same reasoning as shift_activities.
create table public.roster_activities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  work_date date not null,
  activity_code_id uuid references public.activity_codes(id) on delete set null,
  name text not null,
  code text,
  color text not null default '#2F6B3E',
  start_time time not null,
  end_time time not null,
  paid boolean not null default true,
  foreign key (user_id, work_date) references public.roster(user_id, work_date) on delete cascade
);
create index on public.roster_activities(user_id, work_date);
create table public.leaves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  leave_type_id uuid references public.leave_types(id) on delete set null,
  reason text,
  status text not null default 'Pending' check (status in ('Pending','Approved','Rejected')),
  decided_by uuid references public.profiles(id),
  admin_comment text,
  created_at timestamptz not null default now(),
  check (to_date >= from_date)
);

-- helpers ------------------------------------------------------------------
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and active)
$$;

-- The baseline creates inactive profiles. The operator promotes the first administrator
-- through the SQL Editor before v6 installs the admin-only provisioning trigger.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, email, role,active)
  values (new.id,
          coalesce(nullif(new.raw_user_meta_data->>'full_name',''), split_part(new.email,'@',1)),
          new.email,'employee',false);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

-- Row Level Security ---------------------------------------------------------
alter table public.teams enable row level security;
alter table public.shifts enable row level security;
alter table public.activity_codes enable row level security;
alter table public.shift_activities enable row level security;
alter table public.leave_types enable row level security;
alter table public.leave_allocations enable row level security;
alter table public.profiles enable row level security;
alter table public.roster enable row level security;
alter table public.roster_activities enable row level security;
alter table public.leaves enable row level security;

create policy teams_read   on public.teams   for select to authenticated using (true);
create policy teams_admin  on public.teams   for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shifts_read  on public.shifts  for select to authenticated using (true);
create policy shifts_admin on public.shifts  for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy accodes_read  on public.activity_codes for select to authenticated using (true);
create policy accodes_admin on public.activity_codes for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shact_read   on public.shift_activities for select to authenticated using (true);
create policy shact_admin  on public.shift_activities for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy ltypes_read  on public.leave_types for select to authenticated using (true);
create policy ltypes_admin on public.leave_types for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy lalloc_read  on public.leave_allocations for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy lalloc_admin on public.leave_allocations for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy profiles_read  on public.profiles for select to authenticated using (true);
create policy profiles_admin on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy roster_read  on public.roster for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy roster_self  on public.roster for all    to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy roster_admin on public.roster for all    to authenticated using (public.is_admin()) with check (public.is_admin());
create policy ra_read  on public.roster_activities for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy ra_self  on public.roster_activities for all    to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy ra_admin on public.roster_activities for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy leaves_read   on public.leaves for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy leaves_insert on public.leaves for insert to authenticated with check (user_id = auth.uid() and status = 'Pending');
create policy leaves_update on public.leaves for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy leaves_delete on public.leaves for delete to authenticated using ((user_id = auth.uid() and status = 'Pending') or public.is_admin());

-- Starter data (edit later in the app)
insert into public.shifts (name, start_time, end_time) values
  ('Morning','06:00','14:00'), ('Evening','14:00','22:00');
insert into public.activity_codes (name, code, color, paid, sort) values
  ('Internal Meeting','A001','#90C978',true,1),
  ('External Meeting','C001','#FED201',true,2),
  ('Break','B001','#9AA0A6',false,3);
insert into public.leave_types (name, color, hours_per_year, paid, sort) values
  ('Vacation','#2F6FAD',null,true,1),
  ('Sick Day','#C2567E',null,true,2),
  ('Personal Leave','#7B5EA7',null,true,3),
  ('Parental Leave','#FED201',null,true,4),
  ('Unpaid Leave','#6b7280',null,false,5);
