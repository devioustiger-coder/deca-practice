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
alter table deca_private.gate
 add column if not exists created_at timestamptz not null default now(),
 add column if not exists expires_at timestamptz not null default (now()+interval '3 hours');

create or replace function deca_private.valid_generation(candidate text) returns bigint
language plpgsql security definer set search_path='' as $$

declare g deca_private.gate%rowtype;
begin
 select * into strict g from deca_private.gate for share;
 if now() >= g.expires_at then raise exception 'This access code has expired after 3 hours. Ask the admin for a new one.'; end if;
 if candidate=g.code then return g.generation; end if;
 return null;
end $$;
revoke all on function deca_private.valid_generation(text) from public,anon,authenticated;

create or replace function public.deca_code_expired() returns boolean
language sql stable security definer set search_path='' as $$

 select now() >= expires_at from deca_private.gate
$$;

create or replace function public.deca_admin_manage(action text default 'read', custom_code text default null) returns jsonb
language plpgsql security definer set search_path='' as $$

declare fresh text; issued timestamptz; g deca_private.gate%rowtype;
begin
 if not deca_private.is_admin() then raise insufficient_privilege; end if;
 select * into strict g from deca_private.gate for update;
 case action
 when 'generate' then fresh := 'DECA-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
 when 'custom' then
  fresh := trim(custom_code);
  if fresh is null or length(fresh) not between 12 and 128 then raise exception 'Use 12 to 128 characters'; end if;
  if fresh=g.code then raise exception 'Choose a different access code'; end if;
 when 'read' then null;
 else raise exception 'Unknown code action';
 end case;
 if fresh is not null then
  issued := clock_timestamp();
  update deca_private.gate set code=fresh, generation=generation+1,
   created_at=issued, expires_at=issued+interval '3 hours' where singleton returning * into g;
 end if;
 return jsonb_build_object('code',g.code,'code_version',g.generation,'created_at',g.created_at,'expires_at',g.expires_at,'server_time',clock_timestamp());
end $$;
revoke all on function public.deca_admin_manage(text,text), public.deca_code_expired() from public,anon,authenticated;
grant execute on function public.deca_admin_manage(text,text), public.deca_code_expired() to authenticated;

create or replace function public.deca_access() returns boolean
language sql stable security definer set search_path='' as $$
 select deca_private.is_admin() or exists(select from deca_private.members m
 join deca_private.gate g using(generation) where m.member=auth.uid() and now()<g.expires_at)
$$;
create or replace function public.deca_signup_ticket(address text, candidate text) returns uuid
language plpgsql security definer set search_path='' as $$
declare issued uuid;
begin
 delete from deca_private.tickets where expires<now();
 insert into deca_private.tickets(email,generation)
 select lower(trim(address)),generation from deca_private.gate
 where generation=deca_private.valid_generation(candidate) and length(address) between 3 and 320 returning ticket into issued;
 return issued;
end $$;
create or replace function deca_private.enroll() returns trigger
language plpgsql security definer set search_path='' as $$
declare accepted bigint;
begin
 delete from deca_private.tickets t using deca_private.gate g
 where t.ticket::text=new.raw_user_meta_data->>'deca_ticket' and t.email=lower(new.email)
 and now()<g.expires_at and t.expires>now() and t.generation=g.generation returning t.generation into accepted;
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
 select auth.uid(),generation from deca_private.gate where generation=deca_private.valid_generation(candidate) and auth.uid() is not null
 on conflict(member) do update set generation=excluded.generation;
 return found;
end $$;
create or replace function public.deca_admin_code(replacement text default null) returns text
language plpgsql security definer set search_path='' as $$
begin
 if not deca_private.is_admin() then raise insufficient_privilege; end if;
 return public.deca_admin_manage(case when replacement is null then 'read' else 'custom' end,replacement)->>'code';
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
