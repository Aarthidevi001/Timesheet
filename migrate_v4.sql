-- v4: Teams-style per-day scheduling. Each person's day in Shifts can now get its own custom
-- time frame and its own shift activities, instead of only picking from the shared shift list.
-- Run this once in Supabase > SQL Editor, after migrate_v2.sql and migrate_v3.sql.

alter table public.roster add column if not exists start_time time;
alter table public.roster add column if not exists end_time time;

create table if not exists public.roster_activities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  work_date date not null,
  name text not null,
  code text,
  color text not null default 'Green',
  start_time time not null,
  end_time time not null,
  paid boolean not null default true,
  foreign key (user_id, work_date) references public.roster(user_id, work_date) on delete cascade
);
create index if not exists roster_activities_ud_idx on public.roster_activities(user_id, work_date);
alter table public.roster_activities enable row level security;
drop policy if exists ra_read on public.roster_activities;
drop policy if exists ra_admin on public.roster_activities;
create policy ra_read  on public.roster_activities for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy ra_admin on public.roster_activities for all    to authenticated using (public.is_admin()) with check (public.is_admin());
