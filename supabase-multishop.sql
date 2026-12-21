-- Replace OWNER-UUID-HERE with the UID from Supabase Authentication > Users.

create table if not exists public.print_shops (
  id text primary key,
  name text not null,
  admin_user_id uuid not null,
  created_at timestamptz not null default now()
);

create table if not exists public.print_shop_owners (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);

alter table public.print_shops enable row level security;
alter table public.print_shop_owners enable row level security;

drop policy if exists "owners_manage_shops" on public.print_shops;
create policy "owners_manage_shops"
on public.print_shops for all to authenticated
using (
  exists (
    select 1 from public.print_shop_owners owners
    where owners.user_id = auth.uid()
  )
)
with check (
  exists (
    select 1 from public.print_shop_owners owners
    where owners.user_id = auth.uid()
  )
);

drop policy if exists "admins_read_assigned_shop" on public.print_shops;
create policy "admins_read_assigned_shop"
on public.print_shops for select to authenticated
using (admin_user_id = auth.uid());

drop policy if exists "admins_read_owner_row" on public.print_shop_owners;
create policy "admins_read_owner_row"
on public.print_shop_owners for select to authenticated
using (user_id = auth.uid());

grant select, insert, update, delete on public.print_shops to authenticated;
grant select on public.print_shop_owners to authenticated;

insert into public.print_shop_owners (user_id)
values ('OWNER-UUID-HERE'::uuid)
on conflict (user_id) do nothing;
