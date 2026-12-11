-- v7: stable colors for shopping categories, including existing categories.
-- Run AFTER 003_categories.sql and 004_delete.sql. No shopping items, tasks,
-- users, sessions or Push subscriptions are removed or modified.
begin;

alter table public.shopping_categories add column if not exists color_slot integer;

-- Preserve any previously assigned colors on a repeated run and assign stable
-- slots to old categories in their existing display order.
with current_max as (
  select list_id, coalesce(max(color_slot), 0) as last_slot
  from public.shopping_categories
  group by list_id
), missing as (
  select c.id,
    cm.last_slot + row_number() over (
      partition by c.list_id order by c.sort_order, c.created_at, c.id
    ) as new_slot
  from public.shopping_categories c
  join current_max cm on cm.list_id = c.list_id
  where c.color_slot is null
)
update public.shopping_categories c
  set color_slot = m.new_slot::integer
  from missing m where c.id = m.id;

alter table public.shopping_categories alter column color_slot set not null;
create unique index if not exists shopping_categories_list_color_slot_idx
  on public.shopping_categories(list_id, color_slot);

-- Existing RPC signature and idempotent request IDs remain unchanged.
-- Only additionally allocate a durable color slot for each new category.
create or replace function public.create_shopping_category(
  p_request_id uuid, p_name text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_name text;
  v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_inserted integer; v_next_slot integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  v_name := btrim(regexp_replace(coalesce(p_name,''), '\s+', ' ', 'g'));
  if p_request_id is null or char_length(v_name) not between 1 and 36
    or lower(v_name) in ('общие', 'все') then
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
  -- Serialize category creation for this shared list: two simultaneous iPhones
  -- must never get the same color slot. Other lists are independent.
  perform pg_advisory_xact_lock(hashtextextended(v_list::text, 0));
  if exists (
    select 1 from public.shopping_categories
    where list_id=v_list and lower(btrim(name))=lower(v_name)
  ) then raise exception 'CATEGORY_EXISTS' using errcode = '23505'; end if;
  select coalesce(max(color_slot), 0) + 1 into v_next_slot
    from public.shopping_categories where list_id = v_list;
  insert into public.shopping_categories(id,list_id,name,created_by,color_slot)
    values(p_request_id,v_list,v_name,v_uid,v_next_slot);
  return p_request_id;
end $$;

revoke all on function public.create_shopping_category(uuid,text) from public, anon;
grant execute on function public.create_shopping_category(uuid,text) to authenticated;
commit;
