-- Run this whole file once in the Supabase SQL Editor. Safe to rerun.
begin;
create schema if not exists deca_private;
revoke all on schema deca_private from public, anon, authenticated;
create table if not exists deca_private.gate (
 singleton boolean primary key default true check(singleton),
 code text not null check(length(code) between 12 and 128),
 generation bigint not null default 1
);
create table if not exists deca_private.members (
 member uuid primary key references auth.users(id) on delete cascade,
 generation bigint not null
);
create table if not exists deca_private.tickets (
 ticket uuid primary key default gen_random_uuid(), email text not null,
 generation bigint not null, expires timestamptz not null default now()+interval '5 minutes'
);
alter table deca_private.gate enable row level security;
alter table deca_private.members enable row level security;
alter table deca_private.tickets enable row level security;
revoke all on all tables in schema deca_private from public, anon, authenticated;
-- Enroll pre-existing accounts once, never when rerunning after rotation.
with initial as (
 insert into deca_private.gate(code) values (replace(gen_random_uuid()::text,'-',''))
 on conflict do nothing returning generation
) insert into deca_private.members select u.id,i.generation from auth.users u cross join initial i
on conflict do nothing;

create or replace function deca_private.is_admin() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from auth.users where id=auth.uid()
 and lower(email)='xiaohu423@outlook.com' and email_confirmed_at is not null)
$$;
create or replace function public.deca_access() returns boolean
language sql stable security definer set search_path='' as $$
 select deca_private.is_admin() or exists(select from deca_private.members m
 join deca_private.gate g using(generation) where m.member=auth.uid())
$$;
create or replace function public.deca_signup_ticket(address text, candidate text) returns uuid
language plpgsql security definer set search_path='' as $$
declare issued uuid;
begin
 delete from deca_private.tickets where expires<now();
 insert into deca_private.tickets(email,generation)
 select lower(trim(address)),generation from deca_private.gate
 where code=candidate and length(address) between 3 and 320 returning ticket into issued;
 return issued;
end $$;
create or replace function deca_private.enroll() returns trigger
language plpgsql security definer set search_path='' as $$
declare accepted bigint;
begin
 delete from deca_private.tickets t using deca_private.gate g
 where t.ticket::text=new.raw_user_meta_data->>'deca_ticket' and t.email=lower(new.email)
 and t.expires>now() and t.generation=g.generation returning t.generation into accepted;
 if accepted is null then raise exception 'Valid DECA signup ticket required'; end if;
 insert into deca_private.members values(new.id,accepted);
 return new;
end $$;
drop trigger if exists deca_enroll on auth.users;
create trigger deca_enroll after insert on auth.users for each row execute function deca_private.enroll();
create or replace function public.deca_verify(candidate text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 insert into deca_private.members(member,generation)
 select auth.uid(),generation from deca_private.gate where code=candidate and auth.uid() is not null
 on conflict(member) do update set generation=excluded.generation;
 return found;
end $$;
create or replace function public.deca_admin_code(replacement text default null) returns text
language plpgsql security definer set search_path='' as $$
begin
 if not deca_private.is_admin() then raise insufficient_privilege; end if;
 if replacement is not null then
  if length(trim(replacement)) not between 12 and 128 then raise exception 'Use 12 to 128 characters'; end if;
  update deca_private.gate set code=trim(replacement),generation=generation+1 where code<>trim(replacement);
 end if;
 return (select code from deca_private.gate);
end $$;
revoke all on all functions in schema deca_private from public,anon,authenticated;
revoke all on function public.deca_access(),public.deca_signup_ticket(text,text),public.deca_verify(text),public.deca_admin_code(text) from public,anon,authenticated;
grant execute on function public.deca_signup_ticket(text,text) to anon;
grant execute on function public.deca_access(),public.deca_verify(text),public.deca_admin_code(text) to authenticated;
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
using ((select auth.uid()) = owner and (select public.deca_access())) with check ((select auth.uid()) = owner and (select public.deca_access()));

commit;
-- Admin bootstrap: this result is visible to the database operator running setup.
select code as current_access_code from deca_private.gate;
