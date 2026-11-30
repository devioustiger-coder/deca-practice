create table if not exists public.deca_practice (
  owner uuid primary key references auth.users(id) on delete cascade,
  revision integer not null check (revision > 0),
  records jsonb not null check (jsonb_typeof(records) = 'object')
);
alter table public.deca_practice enable row level security;
revoke all on public.deca_practice from public, anon, authenticated;
grant select, insert, update on public.deca_practice to authenticated;
drop policy if exists owner_access on public.deca_practice;
create policy owner_access on public.deca_practice for all to authenticated
using ((select auth.uid()) = owner) with check ((select auth.uid()) = owner);
