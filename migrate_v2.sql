-- Upgrade an EXISTING ARSÈNE Timesheet project to v2 (super admin + shift activities + leave balances).
-- Run this whole file once in Supabase > SQL Editor. Safe to run only once per project.
-- Do NOT run schema.sql again over a live project — it would try to recreate tables that already exist.

-- 1. Shift activities (named sub-blocks inside a shift, e.g. Lunch, Front counter) ------------------
create table if not exists public.shift_activities (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  name text not null,
  color text not null default 'Green',
  start_time time not null,
  end_time time not null,
  paid boolean not null default true
);
create index if not exists shift_activities_shift_id_idx on public.shift_activities(shift_id);
alter table public.shift_activities enable row level security;
drop policy if exists shact_read on public.shift_activities;
drop policy if exists shact_admin on public.shift_activities;
create policy shact_read  on public.shift_activities for select to authenticated using (true);
create policy shact_admin on public.shift_activities for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- 2. Configurable leave types with a yearly hour balance ---------------------------------------------
create table if not exists public.leave_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  color text not null default 'Green',
  hours_per_year numeric,
  paid boolean not null default true,
  sort int not null default 0
);
alter table public.leave_types enable row level security;
drop policy if exists ltypes_read on public.leave_types;
drop policy if exists ltypes_admin on public.leave_types;
create policy ltypes_read  on public.leave_types for select to authenticated using (true);
create policy ltypes_admin on public.leave_types for all    to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.leave_types (name, color, hours_per_year, paid, sort)
  select * from (values
    ('Vacation','Blue',120::numeric,true,1),
    ('Sick Day','Pink',48::numeric,true,2),
    ('Personal Leave','Purple',40::numeric,true,3),
    ('Parental Leave','Yellow',0::numeric,true,4),
    ('Unpaid','White',null::numeric,false,5)
  ) as v(name,color,hours_per_year,paid,sort)
  where not exists (select 1 from public.leave_types);

-- 3. Point existing leaves at leave_types instead of a free-text column ------------------------------
alter table public.leaves add column if not exists leave_type_id uuid references public.leave_types(id) on delete set null;
update public.leaves l set leave_type_id = lt.id
  from public.leave_types lt
  where l.leave_type_id is null and l.leave_type is not null and lower(lt.name) = lower(l.leave_type);
update public.leaves l set leave_type_id = (select id from public.leave_types where name = 'Unpaid' limit 1)
  where l.leave_type_id is null;
alter table public.leaves drop column if exists leave_type;

-- 4. Super admin: allow the create-user Edge Function to set a role at signup time -------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- if new.email not ilike '%@arsenetechnology.com' then
  --   raise exception 'Please use your company email address';
  -- end if;
  insert into public.profiles (id, full_name, email, role)
  values (new.id,
          coalesce(nullif(new.raw_user_meta_data->>'full_name',''), split_part(new.email,'@',1)),
          new.email,
          coalesce(new.raw_user_meta_data->>'role',
                    case when exists (select 1 from public.profiles) then 'employee' else 'admin' end));
  return new;
end $$;

-- Now in the Supabase dashboard: Authentication > Providers > Email > turn OFF "Allow new users to sign up".
-- From this point on, create every new login from Team & setup > People in the app (uses the
-- admin-users Edge Function below), not the public sign-up page.
