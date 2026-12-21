-- Smart Xerox multi-shop migration
-- Run again safely: existing data and SHOP-01 files/jobs are preserved.

create table if not exists public.print_shops (
  id text primary key,
  name text not null,
  owner_id uuid,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.print_shops add column if not exists owner_id uuid;
alter table public.print_shops add column if not exists is_active boolean;

-- Preserve owner assignments if an earlier shop table used admin_user_id.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'print_shops'
      and column_name = 'admin_user_id'
  ) then
    execute 'update public.print_shops set owner_id = admin_user_id where owner_id is null';
  end if;
end $$;
update public.print_shops set is_active = true where is_active is null;
alter table public.print_shops alter column is_active set default true;
alter table public.print_shops alter column is_active set not null;

create table if not exists public.super_admins (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);

alter table public.print_jobs add column if not exists shop_id text;
update public.print_jobs set shop_id = 'SHOP-01' where shop_id is null;

drop table if exists public.print_shop_owners cascade;

insert into public.print_shops (id, name, is_active)
values ('SHOP-01', 'Smart Xerox & Print', true)
on conflict (id) do update set
  name = coalesce(public.print_shops.name, excluded.name),
  is_active = true;

create or replace view public.print_public_shops as
select id, name, is_active
from public.print_shops
where is_active = true;

alter table public.print_shops enable row level security;
alter table public.super_admins enable row level security;
alter table public.print_jobs enable row level security;

-- Drop every legacy/current policy on these tables, then add only the intended policies.
do $$
declare policy_record record;
begin
  for policy_record in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'print_jobs'
  loop
    execute format('drop policy if exists %I on public.print_jobs', policy_record.policyname);
  end loop;

  for policy_record in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'print_shops'
  loop
    execute format('drop policy if exists %I on public.print_shops', policy_record.policyname);
  end loop;

  for policy_record in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'super_admins'
  loop
    execute format('drop policy if exists %I on public.super_admins', policy_record.policyname);
  end loop;
end $$;

create policy "anon_insert_active_shop_pending_job"
on public.print_jobs
for insert to anon
with check (
  status = 'pending'
  and shop_id is not null
  and storage_path like shop_id || '/%'
  and exists (
    select 1 from public.print_shops shop
    where shop.id = print_jobs.shop_id
      and shop.is_active = true
  )
);

create policy "shopkeepers_manage_owned_jobs"
on public.print_jobs
for all to authenticated
using (
  exists (
    select 1 from public.print_shops shop
    where shop.id = print_jobs.shop_id
      and shop.owner_id = auth.uid()
  )
  or exists (
    select 1 from public.super_admins admin
    where admin.user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.print_shops shop
    where shop.id = print_jobs.shop_id
      and shop.owner_id = auth.uid()
  )
  or exists (
    select 1 from public.super_admins admin
    where admin.user_id = auth.uid()
  )
);

create policy "super_admin_manage_shops"
on public.print_shops
for all to authenticated
using (
  exists (
    select 1 from public.super_admins admin
    where admin.user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.super_admins admin
    where admin.user_id = auth.uid()
  )
);

create policy "shopkeepers_read_owned_shop"
on public.print_shops
for select to authenticated
using (
  owner_id = auth.uid()
  or exists (
    select 1 from public.super_admins admin
    where admin.user_id = auth.uid()
  )
);

create policy "super_admin_read_self"
on public.super_admins
for select to authenticated
using (user_id = auth.uid());

revoke all on public.print_shops from anon;
revoke all on public.print_jobs from anon;
revoke all on public.print_jobs from authenticated;
revoke all on public.super_admins from anon;

grant select on public.print_public_shops to anon, authenticated;
grant select on public.print_shops to authenticated;
grant select, update, delete on public.print_jobs to authenticated;
grant insert on public.print_jobs to anon;
grant select on public.super_admins to authenticated;

update storage.buckets
set public = false
where id = 'print-files';

-- Drop every legacy Storage object policy, then allow only documented paths/actions.
do $$
declare policy_record record;
begin
  for policy_record in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
  loop
    execute format('drop policy if exists %I on storage.objects', policy_record.policyname);
  end loop;
end $$;

create policy "anon_upload_active_shop_files"
on storage.objects
for insert to anon
with check (
  bucket_id = 'print-files'
  and (storage.foldername(name))[1] in (
    select id::text from public.print_shops where is_active = true
  )
);

create policy "shopkeepers_read_owned_shop_files"
on storage.objects
for select to authenticated
using (
  bucket_id = 'print-files'
  and (storage.foldername(name))[1] in (
    select id::text from public.print_shops
    where owner_id = auth.uid() or exists (
      select 1 from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  )
);

create policy "shopkeepers_delete_owned_shop_files"
on storage.objects
for delete to authenticated
using (
  bucket_id = 'print-files'
  and (storage.foldername(name))[1] in (
    select id::text from public.print_shops
    where owner_id = auth.uid() or exists (
      select 1 from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  )
);
