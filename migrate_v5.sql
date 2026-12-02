-- v5: Teams-style rewrite — removes the Clock tab, moves daily shift timing + activity entry to
-- full employee self-service, replaces the hardcoded activity color/code list with an
-- admin-managed catalog, and adds per-employee leave allocation.
-- Run this once in Supabase > SQL Editor, after migrate_v2.sql, migrate_v3.sql and migrate_v4.sql.

-- 1) Admin-managed activity-code catalog (Internal Meeting/M0, Break/00, etc.) --------------
create table if not exists public.activity_codes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null,
  color text not null default '#2F6B3E',
  paid boolean not null default true,
  active boolean not null default true,
  sort int not null default 0
);
alter table public.activity_codes enable row level security;
drop policy if exists accodes_read on public.activity_codes;
drop policy if exists accodes_admin on public.activity_codes;
create policy accodes_read  on public.activity_codes for select to authenticated using (true);
create policy accodes_admin on public.activity_codes for all    to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.activity_codes (name, code, color, paid, sort)
select * from (values
  ('Internal Meeting','M0','#90C978',true,1),
  ('External Meeting','L0','#FED201',true,2),
  ('Digital Solutions','D0','#2F6B3E',true,3),
  ('Learning & Innovation','I0','#6FB7E0',true,4),
  ('Break','00','#9AA0A6',false,5)
) as seed(name, code, color, paid, sort)
where not exists (select 1 from public.activity_codes);

-- 2) Let shift_activities / roster_activities reference the catalog (name/code/color stay as a
--    per-row snapshot so renaming/recoloring/deactivating a code later never changes history) --
alter table public.shift_activities add column if not exists activity_code_id uuid references public.activity_codes(id) on delete set null;
alter table public.roster_activities add column if not exists activity_code_id uuid references public.activity_codes(id) on delete set null;
-- Older rows stored plain color names (White/Blue/Green/Purple/Pink/Yellow) — upgrade them to hex
-- so the new color-swatch UI renders correctly; anything already hex is left untouched.
update public.shift_activities set color = case color
  when 'White' then '#ffffff' when 'Blue' then '#2F6FAD' when 'Green' then '#2F6B3E'
  when 'Purple' then '#7B5EA7' when 'Pink' then '#C2567E' when 'Yellow' then '#FED201' else color end
where color not like '#%';
update public.roster_activities set color = case color
  when 'White' then '#ffffff' when 'Blue' then '#2F6FAD' when 'Green' then '#2F6B3E'
  when 'Purple' then '#7B5EA7' when 'Pink' then '#C2567E' when 'Yellow' then '#FED201' else color end
where color not like '#%';
update public.leave_types set color = case color
  when 'White' then '#ffffff' when 'Blue' then '#2F6FAD' when 'Green' then '#2F6B3E'
  when 'Purple' then '#7B5EA7' when 'Pink' then '#C2567E' when 'Yellow' then '#FED201' else color end
where color not like '#%';

-- 3) Per-employee leave allocation (replaces the one-size-fits-all leave_types.hours_per_year) --
create table if not exists public.leave_allocations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  leave_type_id uuid not null references public.leave_types(id) on delete cascade,
  year int not null,
  allocated_hours numeric,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique (user_id, leave_type_id, year)
);
alter table public.leave_allocations enable row level security;
drop policy if exists lalloc_read on public.leave_allocations;
drop policy if exists lalloc_admin on public.leave_allocations;
create policy lalloc_read  on public.leave_allocations for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy lalloc_admin on public.leave_allocations for all    to authenticated using (public.is_admin()) with check (public.is_admin());

-- Seed this year's allocation for every current employee from each leave type's old default,
-- so nobody's balance drops to zero the moment this migration runs.
insert into public.leave_allocations (user_id, leave_type_id, year, allocated_hours)
select p.id, lt.id, extract(year from now())::int, lt.hours_per_year
from public.profiles p cross join public.leave_types lt
where not exists (
  select 1 from public.leave_allocations la
  where la.user_id = p.id and la.leave_type_id = lt.id and la.year = extract(year from now())::int
);

-- 4) Admin comment on leave decisions ------------------------------------------------------
alter table public.leaves add column if not exists admin_comment text;

-- 5) Employees now set their own day's shift/time-frame directly (no admin assignment needed) --
drop policy if exists roster_self on public.roster;
create policy roster_self on public.roster for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ra_self on public.roster_activities;
create policy ra_self on public.roster_activities for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 6) Clock is removed from the app — revoke the now-unreachable RPCs (history is kept, not dropped)
revoke execute on function public.clock_in(), public.clock_out() from authenticated;
