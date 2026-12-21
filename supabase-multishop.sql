-- Smart Xerox multi-shop migration
-- Safe to run repeatedly. Existing SHOP-01 state is not re-activated.

create table if not exists public.print_shops (
  id text primary key,
  name text not null,
  owner_id uuid,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.print_shops add column if not exists owner_id uuid;
alter table public.print_shops add column if not exists is_active boolean;

-- Preserve owner assignments from an earlier admin_user_id schema.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'print_shops'
      and column_name = 'admin_user_id'
  ) then
    execute 'update public.print_shops set owner_id = admin_user_id where owner_id is null';
  end if;
end $$;

alter table public.print_shops alter column is_active set default true;
update public.print_shops set is_active = true where is_active is null;
alter table public.print_shops alter column is_active set not null;

create table if not exists public.super_admins (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);

alter table public.print_jobs add column if not exists shop_id text;
alter table public.print_jobs alter column file_url drop not null;
update public.print_jobs set shop_id = 'SHOP-01' where shop_id is null;

-- Create SHOP-01 only when it does not exist. Never re-enable an existing shop.
insert into public.print_shops (id, name, is_active)
values ('SHOP-01', 'Smart Xerox & Print', true)
on conflict (id) do update set
  name = coalesce(public.print_shops.name, excluded.name);

drop table if exists public.print_shop_owners cascade;

create or replace function public.is_active_shop(p_shop_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (
    select 1
    from public.print_shops shop
    where shop.id = p_shop_id
      and shop.is_active = true
  );
$$;

revoke all on function public.is_active_shop(text) from public;
grant execute on function public.is_active_shop(text) to anon, authenticated;

drop view if exists public.print_public_shops;
create view public.print_public_shops
with (security_invoker=false)
  as
select id, name, is_active
from public.print_shops
where is_active = true;

alter table public.print_shops enable row level security;
alter table public.super_admins enable row level security;
alter table public.print_jobs enable row level security;

-- Drop all existing policies on the affected public tables.
do $$
declare policy_record record;
begin
  for policy_record in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('print_jobs', 'print_shops', 'super_admins')
  loop
    execute format('drop policy if exists %I on public.%I',
      policy_record.policyname,
      policy_record.tablename);
  end loop;
end $$;

create policy "anon_insert_active_shop_pending_job"
  on public.print_jobs
  for insert
  to anon
  with check (
    status = 'pending'
    and shop_id is not null
    and public.is_active_shop(shop_id)
    and storage_path like shop_id || '/%'
  );

create policy "authenticated_manage_owned_jobs"
  on public.print_jobs
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.print_shops shop
      where shop.id = print_jobs.shop_id
        and shop.owner_id = auth.uid()
    )
    or exists (
      select 1
      from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1
      from public.print_shops shop
      where shop.id = print_jobs.shop_id
        and shop.owner_id = auth.uid()
    )
    or exists (
      select 1
      from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  );

create policy "super_admin_manage_shops"
  on public.print_shops
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1
      from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  );

create policy "shopkeeper_read_owned_shop"
  on public.print_shops
  for select
  to authenticated
  using (
    owner_id = auth.uid()
    or exists (
      select 1
      from public.super_admins admin
      where admin.user_id = auth.uid()
    )
  );

create policy "super_admin_read_self"
  on public.super_admins
  for select
  to authenticated
  using (user_id = auth.uid());

revoke all on public.print_shops from anon;
revoke all on public.print_jobs from anon;
revoke all on public.print_jobs from authenticated;
revoke all on public.super_admins from anon;

revoke all on public.print_public_shops from anon, authenticated;
grant select on public.print_public_shops to anon, authenticated;

grant select on public.print_shops to authenticated;
grant insert, update, delete on public.print_shops to authenticated;

grant insert on public.print_jobs to anon;
grant select, update, delete on public.print_jobs to authenticated;
grant select on public.super_admins to authenticated;

update storage.buckets
set public = false
where id = 'print-files';

-- Drop every legacy/current policy on Storage objects.
do $$
declare policy_record record;
begin
  for policy_record in
    select policyname
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
  loop
    execute format('drop policy if exists %I on storage.objects', policy_record.policyname);
  end loop;
end $$;

create policy "anon_upload_active_shop_files"
  on storage.objects
  for insert
  to anon
  with check (
    bucket_id = 'print-files'
    and array_length(storage.foldername(name), 1) >= 3
    and public.is_active_shop((storage.foldername(name))[1])
  );

create policy "authenticated_read_owned_or_legacy_files"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'print-files'
    and (
      exists (
        select 1
        from public.print_shops shop
        where shop.owner_id = auth.uid()
          and (storage.foldername(name))[1] = shop.id
      )
      or exists (
        select 1
        from public.super_admins admin
        where admin.user_id = auth.uid()
      )
      or exists (
        select 1
        from public.print_jobs job
        join public.print_shops shop on shop.id = job.shop_id
        where shop.owner_id = auth.uid()
          and (
            job.storage_path = name
            or job.storage_path like '%/' || name
            or coalesce(job.file_url, '') like '%/' || name
          )
      )
    )
  );

create policy "authenticated_delete_owned_or_legacy_files"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'print-files'
    and (
      exists (
        select 1
        from public.print_shops shop
        where shop.owner_id = auth.uid()
          and (storage.foldername(name))[1] = shop.id
      )
      or exists (
        select 1
        from public.super_admins admin
        where admin.user_id = auth.uid()
      )
      or exists (
        select 1
        from public.print_jobs job
        join public.print_shops shop on shop.id = job.shop_id
        where shop.owner_id = auth.uid()
          and (
            job.storage_path = name
            or job.storage_path like '%/' || name
            or coalesce(job.file_url, '') like '%/' || name
          )
      )
    )
  );
