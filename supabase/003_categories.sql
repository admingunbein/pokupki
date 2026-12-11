-- v4: shopping categories. Apply ONCE to existing Supabase SQL Editor.
-- Safe to run again. Does not remove or modify existing purchases, members,
-- authentication data, shopping tasks, or Push triggers/functions.
-- Existing rows keep category_id=NULL and belong to "Общие".
begin;

create table if not exists public.shopping_categories (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 36),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  sort_order integer not null default 100
);
create unique index if not exists shopping_categories_unique_name_idx
  on public.shopping_categories (list_id, lower(btrim(name)));
create index if not exists shopping_categories_list_order_idx
  on public.shopping_categories (list_id, created_at, id);

alter table public.shopping_items add column if not exists category_id uuid;
create index if not exists shopping_items_category_idx
  on public.shopping_items (list_id, category_id, created_at, id);
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='public.shopping_items'::regclass and conname='shopping_items_category_id_fkey') then
    alter table public.shopping_items
      add constraint shopping_items_category_id_fkey
      foreign key (category_id) references public.shopping_categories(id) on delete set null;
  end if;
end $$;

alter table public.shopping_categories enable row level security;
drop policy if exists categories_read on public.shopping_categories;
create policy categories_read on public.shopping_categories for select to authenticated
  using (list_id = (select public.my_shopping_list()));
revoke all on public.shopping_categories from anon, authenticated;
grant select on public.shopping_categories to authenticated;

alter table public.shopping_categories add column if not exists sort_order integer not null default 100;

-- Match the approved mock-up. These two category names are created only
-- if they don't already exist. "Общие" is virtual (category_id=NULL).
with household as (
  select list_id, min(user_id::text)::uuid as first_member
  from public.shopping_members group by list_id
)
insert into public.shopping_categories (list_id, name, created_by, sort_order)
select h.list_id, examples.name, h.first_member, examples.sort_order
from household h cross join (values ('Олины', 10), ('Поездка', 20)) as examples(name, sort_order)
on conflict do nothing;

-- Category creation is atomic and idempotent. The request id also becomes
-- category id, so a response lost over the network can be safely retried.
create or replace function public.create_shopping_category(p_request_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_name text;
  v_payload jsonb; v_request public.shopping_requests%rowtype; v_inserted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  v_name := btrim(regexp_replace(coalesce(p_name,''), '\s+', ' ', 'g'));
  if p_request_id is null or char_length(v_name) not between 1 and 36
    or lower(v_name) = 'общие' then
    raise exception 'INVALID_CATEGORY' using errcode = '22023';
  end if;
  v_payload := jsonb_build_object('name',v_name);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'create_category',v_payload)
    on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id = p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list
      or v_request.kind <> 'create_category' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode = '22023';
    end if;
    return p_request_id;
  end if;
  if exists(select 1 from public.shopping_categories where list_id=v_list and lower(btrim(name))=lower(v_name)) then
    raise exception 'CATEGORY_EXISTS' using errcode = '23505';
  end if;
  insert into public.shopping_categories(id,list_id,name,created_by)
    values(p_request_id,v_list,v_name,v_uid);
  return p_request_id;
end $$;

-- Do not overload/replace add_shopping_items! Keeping the original RPC intact
-- preserves deployed clients and existing Push triggers on shopping_items.
create or replace function public.add_shopping_items_to_category(
  p_request_id uuid, p_titles text[], p_category_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid;
  v_payload jsonb; v_request public.shopping_requests%rowtype; v_inserted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_category_id is null or not exists (
    select 1 from public.shopping_categories c where c.id=p_category_id and c.list_id=v_list
  ) then raise exception 'INVALID_CATEGORY' using errcode = '22023'; end if;
  if p_request_id is null or p_titles is null
    or coalesce(array_length(p_titles,1),0) not between 1 and 50
    or array_ndims(p_titles) <> 1
    or exists(select 1 from unnest(p_titles) t
      where t is null or char_length(btrim(t)) not between 1 and 120)
  then raise exception 'INVALID_ITEMS' using errcode = '22023'; end if;
  v_payload := jsonb_build_object('titles',p_titles,'category_id',p_category_id);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'add_category_items',v_payload)
    on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list
      or v_request.kind <> 'add_category_items' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode = '22023';
    end if;
    return;
  end if;
  insert into public.shopping_items(list_id, title, created_by, category_id)
    select v_list,btrim(t),v_uid,p_category_id from unnest(p_titles) t;
end $$;

revoke all on function public.create_shopping_category(uuid,text) from public, anon;
revoke all on function public.add_shopping_items_to_category(uuid,text[],uuid) from public, anon;
grant execute on function public.create_shopping_category(uuid,text) to authenticated;
grant execute on function public.add_shopping_items_to_category(uuid,text[],uuid) to authenticated;
do $$ begin
  if not exists (select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='shopping_categories') then
    alter publication supabase_realtime add table public.shopping_categories;
  end if;
end $$;
commit;
