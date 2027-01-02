-- Staff Hub Supervisor Attendance & Leave — run ONCE in Supabase SQL Editor
-- Project: the SAME v2 project already used by StaffHubAuth (profiles table).
-- Safe to re-run: creates only new objects, does not touch existing tables/data.
-- Supervisor accounts: create user in Authentication > Users, then set
--   profiles.role to 'supervisor' (or 'main'/'admin' for Admin), active=true.
-- Never use the service-role key in the website.

create extension if not exists pgcrypto;

create or replace function public.attendance_current_role()
returns text language sql stable security definer set search_path = public as $$
  select lower(coalesce(role,'')) from public.profiles
  where id = auth.uid() and coalesce(active,true) limit 1
$$;
create or replace function public.is_attendance_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select public.attendance_current_role() in ('main','admin','sub','supervisor','manager')
$$;
create or replace function public.is_attendance_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select public.attendance_current_role() in ('main','admin')
$$;

create table if not exists public.daily_attendance (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null,
  staff_name text not null,
  department text not null default '',
  attendance_date date not null,
  status text not null check (status in
    ('Present','Absent','Sick Leave','Week Off','Pending Off','Annual Leave','Other Approved Leave')),
  shift text not null default 'Off' check (shift in ('Morning','Evening','Both','Off')),
  duty_start time, duty_end time,
  working_hours numeric(5,2) check (working_hours is null or (working_hours>=0 and working_hours<=24)),
  remarks text not null default '',
  created_by uuid references auth.users(id), updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (staff_id, attendance_date)
);
create index if not exists daily_attendance_date_idx on public.daily_attendance(attendance_date);
create index if not exists daily_attendance_staff_idx on public.daily_attendance(staff_id, attendance_date);

create table if not exists public.sick_leave_records (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null, staff_name text not null, department text not null default '',
  sick_start_date date not null, sick_end_date date not null,
  total_days integer generated always as (sick_end_date - sick_start_date + 1) stored,
  reason text not null default '',
  approval_status text not null default 'Pending'
    check (approval_status in ('Pending','Approved','Rejected')),
  created_by uuid references auth.users(id), approved_by uuid references auth.users(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (sick_end_date >= sick_start_date)
);

create table if not exists public.sick_leave_documents (
  id uuid primary key default gen_random_uuid(),
  sick_leave_id uuid not null references public.sick_leave_records(id) on delete cascade,
  storage_path text not null unique, file_name text not null,
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png')),
  file_size bigint check (file_size is null or file_size <= 10485760),
  uploaded_by uuid references auth.users(id),
  uploaded_at timestamptz not null default now()  -- upload date, separate from sick dates
);

create table if not exists public.attendance_history (
  id uuid primary key default gen_random_uuid(),
  staff_id text, attendance_date date, action text not null,
  old_value jsonb, new_value jsonb,
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now()
);
create index if not exists attendance_history_staff_idx
  on public.attendance_history(staff_id, changed_at desc);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists daily_attendance_touch on public.daily_attendance;
create trigger daily_attendance_touch before update on public.daily_attendance
  for each row execute function public.touch_updated_at();
drop trigger if exists sick_leave_touch on public.sick_leave_records;
create trigger sick_leave_touch before update on public.sick_leave_records
  for each row execute function public.touch_updated_at();

create or replace function public.log_attendance_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.attendance_history(staff_id,attendance_date,action,old_value,new_value,changed_by)
  values (coalesce(new.staff_id,old.staff_id), coalesce(new.attendance_date,old.attendance_date),
          tg_op, case when tg_op='INSERT' then null else to_jsonb(old) end,
          case when tg_op='DELETE' then null else to_jsonb(new) end, auth.uid());
  return coalesce(new,old);
end $$;
drop trigger if exists daily_attendance_history on public.daily_attendance;
create trigger daily_attendance_history after insert or update or delete on public.daily_attendance
  for each row execute function public.log_attendance_change();

alter table public.daily_attendance enable row level security;
alter table public.sick_leave_records enable row level security;
alter table public.sick_leave_documents enable row level security;
alter table public.attendance_history enable row level security;

drop policy if exists att_manager_all on public.daily_attendance;
create policy att_manager_all on public.daily_attendance for all to authenticated
  using (public.is_attendance_manager()) with check (public.is_attendance_manager());
drop policy if exists sick_manager_all on public.sick_leave_records;
create policy sick_manager_all on public.sick_leave_records for all to authenticated
  using (public.is_attendance_manager()) with check (public.is_attendance_manager());
drop policy if exists sickdoc_manager_all on public.sick_leave_documents;
create policy sickdoc_manager_all on public.sick_leave_documents for all to authenticated
  using (public.is_attendance_manager()) with check (public.is_attendance_manager());
drop policy if exists hist_manager_read on public.attendance_history;
create policy hist_manager_read on public.attendance_history for select to authenticated
  using (public.is_attendance_manager());
drop policy if exists hist_manager_insert on public.attendance_history;
create policy hist_manager_insert on public.attendance_history for insert to authenticated
  with check (public.is_attendance_manager());

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('sick-certificates','sick-certificates',false,10485760,
        array['application/pdf','image/jpeg','image/png'])
on conflict (id) do update set public=false,
  file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists sickcert_manager_read on storage.objects;
create policy sickcert_manager_read on storage.objects for select to authenticated
  using (bucket_id='sick-certificates' and public.is_attendance_manager());
drop policy if exists sickcert_manager_insert on storage.objects;
create policy sickcert_manager_insert on storage.objects for insert to authenticated
  with check (bucket_id='sick-certificates' and public.is_attendance_manager());
drop policy if exists sickcert_admin_delete on storage.objects;
create policy sickcert_admin_delete on storage.objects for delete to authenticated
  using (bucket_id='sick-certificates' and public.is_attendance_admin());
