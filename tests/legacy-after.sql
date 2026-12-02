-- Run after migrate_v6.sql with legacy-before.sql fixtures present.
do $$
begin
  if not exists (select 1 from public.shift_entries where work_date = current_date-7
    and starts_at = current_date-7 + time '22:00' and ends_at = current_date-6 + time '06:00') then
    raise exception 'Historical overnight shift was not preserved';
  end if;
  if not exists (select 1 from public.work_activities where id = 'c0000000-0000-0000-0000-000000000001'
    and code = 'M0' and starts_at = current_date-6 + time '01:00' and ends_at = current_date-6 + time '02:00') then
    raise exception 'Historical activity or original code was not preserved';
  end if;
  if not exists (select 1 from public.work_activities a join public.shift_entries e on e.id = a.shift_entry_id
    where a.id = 'c0000000-0000-0000-0000-000000000002' and e.starts_at = current_date-9 + time '09:00'
    and e.ends_at = current_date-9 + time '11:00') then
    raise exception 'Historical activity without a shift time frame was not preserved';
  end if;
  if not exists (select 1 from public.leave_entitlements where source = 'legacy' and hours = 75) then
    raise exception 'Historical leave allocation was not preserved';
  end if;
  if not exists (select 1 from public.leave_segments where leave_id = 'd0000000-0000-0000-0000-000000000001'
    and requested_hours = 8 and approved_hours = 8) then
    raise exception 'Historical approved leave was not preserved';
  end if;
end $$;
