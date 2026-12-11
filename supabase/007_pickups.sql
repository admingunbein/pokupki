-- v8: One shopping item may also be shown on «Что забрать».
-- Additive. Existing shopping items, categories, tasks, auth and Push untouched.
-- Run AFTER 006_offline.sql and BEFORE publishing the v8 client.
begin;

create table if not exists public.shopping_pickups (
  item_id uuid primary key references public.shopping_items(id) on delete cascade,
  list_id uuid not null,
  added_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists shopping_pickups_list_idx on public.shopping_pickups(list_id);
alter table public.shopping_pickups enable row level security;
revoke all on public.shopping_pickups from public, anon, authenticated;
grant select on public.shopping_pickups to authenticated;
drop policy if exists shopping_pickups_read on public.shopping_pickups;
create policy shopping_pickups_read on public.shopping_pickups
  for select to authenticated using (list_id = (select public.my_shopping_list()));

-- Only this RPC can add/remove pickup references. No INSERT, DELETE or UPDATE
-- privileges are granted to web clients. Request IDs make retries idempotent.
create or replace function public.set_shopping_pickup(
  p_request_id uuid, p_item_id uuid, p_pickup boolean
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid;
  v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_inserted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_item_id is null or p_pickup is null then
    raise exception 'INVALID_PICKUP' using errcode = '22023'; end if;
  -- Lock original item to avoid a concurrent permanent deletion in the middle.
  perform id from public.shopping_items
    where id=p_item_id and list_id=v_list for update;
  if not found then
    -- An old request may already be committed and its item later deleted.
    select * into v_request from public.shopping_requests where id=p_request_id;
    v_payload := jsonb_build_object('item_id',p_item_id,'pickup',p_pickup);
    if v_request.id is not null and v_request.user_id=v_uid
      and v_request.list_id=v_list and v_request.kind='pickup'
      and v_request.payload=v_payload then return; end if;
    raise exception 'INVALID_PICKUP' using errcode = '22023';
  end if;
  v_payload := jsonb_build_object('item_id',p_item_id,'pickup',p_pickup);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'pickup',v_payload) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted=0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id<>v_uid or v_request.list_id<>v_list
      or v_request.kind<>'pickup' or v_request.payload<>v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;
  if p_pickup then
    insert into public.shopping_pickups(item_id,list_id,added_by)
      values(p_item_id,v_list,v_uid) on conflict(item_id) do nothing;
  else
    delete from public.shopping_pickups
      where item_id=p_item_id and list_id=v_list;
  end if;
end $$;
revoke all on function public.set_shopping_pickup(uuid,uuid,boolean) from public, anon;
grant execute on function public.set_shopping_pickup(uuid,uuid,boolean) to authenticated;

-- Realtime replication is optional: older Supabase projects may have a
-- differently configured publication. Poll/refresh remains a fallback.
do $$ begin
  alter publication supabase_realtime add table public.shopping_pickups;
exception when duplicate_object then null;
end $$;
commit;
