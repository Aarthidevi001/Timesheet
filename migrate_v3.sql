-- v3: adds an optional short "Code" field to shift activities, matching Microsoft Teams Shifts'
-- "Shift activities" editor (Name, Code, Color, Start, End, Paid).
-- Run this once in Supabase > SQL Editor, after migrate_v2.sql.

alter table public.shift_activities add column if not exists code text;
