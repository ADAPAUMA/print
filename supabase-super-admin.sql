-- Run AFTER supabase-multishop.sql.
-- Replace SUPER-ADMIN-UUID-HERE with the Supabase Auth user UID.

insert into public.super_admins (user_id)
values ('SUPER-ADMIN-UUID-HERE'::uuid)
on conflict (user_id) do nothing;

-- Link the existing SHOP-01 shop to a shopkeeper only after that user is created.
-- Replace SHOPKEEPER-UUID-HERE with that shopkeeper Auth UID.
-- This UPDATE is safe to run repeatedly.
update public.print_shops
set owner_id = 'SHOPKEEPER-UUID-HERE'::uuid,
    is_active = true
where id = 'SHOP-01';
