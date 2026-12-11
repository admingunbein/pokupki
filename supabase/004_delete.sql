-- v6 additive migration. Run AFTER 003_categories.sql in the existing Supabase
-- SQL Editor. Never deletes/migrates existing data by itself.
-- Does not alter shopping-item INSERT/UPDATE RPCs, Push triggers, auth, tasks.
begin;

-- Removing a named category returns ALL of its purchases to the virtual
-- «Общие» category via the existing category_id FK ON DELETE SET NULL.
-- Old purchases are not deleted. User must be a member of that household.
create or replace function public.delete_shopping_category(
  p_request_id uuid, p_category_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid;
  v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_inserted integer; v_deleted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_category_id is null then
    raise exception 'INVALID_CATEGORY' using errcode = '22023'; end if;
  v_payload := jsonb_build_object('category_id',p_category_id);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'delete_category',v_payload)
    on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list
      or v_request.kind <> 'delete_category' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return; -- A safe retry after lost HTTP response.
  end if;
  delete from public.shopping_categories where id=p_category_id and list_id=v_list;
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then raise exception 'INVALID_CATEGORY' using errcode = '22023'; end if;
end $$;

-- Permanently remove ONLY specific completed items that the caller saw.
-- ID + expected version protects against deleting a freshly restored or changed
-- item on the other phone. One RPC is atomic across the whole selection.
create or replace function public.delete_completed_shopping_items(
  p_request_id uuid, p_changes jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid;
  v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_count integer; v_inserted integer; v_deleted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_changes is null
    or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;
  v_count := jsonb_array_length(p_changes);
  if v_count not between 1 and 10000 then
    raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_changes) as c(id uuid, version integer)
    where c.id is null or c.version is null or c.version < 1
  ) or (
    select count(distinct c.id)
    from jsonb_to_recordset(p_changes) as c(id uuid, version integer)
  ) <> v_count then
    raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;

  v_payload := p_changes;
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'delete_done',v_payload)
    on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list
      or v_request.kind <> 'delete_done' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;

  -- Lock in stable order; do not delete any row if ONE was changed on another
  -- device or was never marked done. Postgres rolls back the full transaction.
  perform i.id from public.shopping_items i
    join jsonb_to_recordset(p_changes) as c(id uuid, version integer) on c.id=i.id
    where i.list_id=v_list order by i.id for update of i;
  delete from public.shopping_items i
    using jsonb_to_recordset(p_changes) as c(id uuid, version integer)
    where i.id=c.id and i.list_id=v_list and i.done = true
      and i.version=c.version;
  get diagnostics v_deleted = row_count;
  if v_deleted <> v_count then
    raise exception 'STALE_ITEMS' using errcode = '40001'; end if;
end $$;

revoke all on function public.delete_shopping_category(uuid,uuid) from public, anon;
revoke all on function public.delete_completed_shopping_items(uuid,jsonb) from public, anon;
grant execute on function public.delete_shopping_category(uuid,uuid) to authenticated;
grant execute on function public.delete_completed_shopping_items(uuid,jsonb) to authenticated;
commit;
