-- v7.3: Idempotent inserts with client-chosen UUIDs for offline-first PWA.
-- Additive migration. Does NOT modify existing rows, triggers, subscriptions,
-- authentication, RLS or Push behavior. Run in Supabase SQL Editor BEFORE deploying v7.3.
begin;
create or replace function public.add_shopping_items_offline(p_request_id uuid, p_entries jsonb, p_category_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_inserted integer; v_count integer;
begin
  select list_id into v_list from public.shopping_members where user_id=v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode='42501'; end if;
  if p_request_id is null or p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'INVALID_ITEMS' using errcode='22023'; end if;
  v_count := jsonb_array_length(p_entries);
  if v_count not between 1 and 50 or
    (select count(distinct t.id) from jsonb_to_recordset(p_entries) as t(id uuid,title text)) <> v_count or
    exists(select 1 from jsonb_to_recordset(p_entries) as t(id uuid,title text)
      where t.id is null or t.title is null or char_length(btrim(t.title)) not between 1 and 120)
  then raise exception 'INVALID_ITEMS' using errcode='22023'; end if;
  v_payload := jsonb_build_object('entries',p_entries,'category',p_category_id);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'add_offline',v_payload) on conflict do nothing;
  get diagnostics v_inserted=row_count;
  if v_inserted=0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or
      v_request.kind <> 'add_offline' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode='22023'; end if;
    return;
  end if;
  -- Check after the receipt so a committed retry is acknowledged even if
  -- the category was subsequently deleted. Lock against concurrent deletion.
  if p_category_id is not null then
    perform 1 from public.shopping_categories c
      where c.id=p_category_id and c.list_id=v_list for key share;
    if not found then raise exception 'CATEGORY_UNAVAILABLE' using errcode='22023'; end if;
  end if;
  insert into public.shopping_items(id,list_id,title,created_by,category_id)
    select t.id,v_list,btrim(t.title),v_uid,p_category_id
    from jsonb_to_recordset(p_entries) as t(id uuid,title text);
exception when unique_violation then
  raise exception 'INVALID_ITEMS' using errcode='22023';
end $$;
revoke all on function public.add_shopping_items_offline(uuid,jsonb,uuid) from public, anon;
grant execute on function public.add_shopping_items_offline(uuid,jsonb,uuid) to authenticated;

create or replace function public.add_shopping_tasks_offline(p_request_id uuid, p_entries jsonb, p_assignee uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_payload jsonb; v_request public.shopping_requests%rowtype;
  v_inserted integer; v_count integer;
begin
  select list_id into v_list from public.shopping_members where user_id=v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode='42501'; end if;
  if p_request_id is null or p_assignee is null or not exists
    (select 1 from public.shopping_members where user_id=p_assignee and list_id=v_list) or
    p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'INVALID_TASKS' using errcode='22023'; end if;
  v_count := jsonb_array_length(p_entries);
  if v_count not between 1 and 50 or
    (select count(distinct t.id) from jsonb_to_recordset(p_entries) as t(id uuid,title text)) <> v_count or
    exists(select 1 from jsonb_to_recordset(p_entries) as t(id uuid,title text)
      where t.id is null or t.title is null or char_length(btrim(t.title)) not between 1 and 120)
  then raise exception 'INVALID_TASKS' using errcode='22023'; end if;
  v_payload := jsonb_build_object('entries',p_entries,'assignee',p_assignee);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'add_task_offline',v_payload) on conflict do nothing;
  get diagnostics v_inserted=row_count;
  if v_inserted=0 then
    select * into v_request from public.shopping_requests where id=p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or
      v_request.kind <> 'add_task_offline' or v_request.payload <> v_payload then
      raise exception 'REQUEST_MISMATCH' using errcode='22023'; end if;
    return;
  end if;
  insert into public.shopping_tasks(id,list_id,title,created_by,assigned_to)
    select t.id,v_list,btrim(t.title),v_uid,p_assignee
    from jsonb_to_recordset(p_entries) as t(id uuid,title text);
exception when unique_violation then
  raise exception 'INVALID_TASKS' using errcode='22023';
end $$;
revoke all on function public.add_shopping_tasks_offline(uuid,jsonb,uuid) from public, anon;
grant execute on function public.add_shopping_tasks_offline(uuid,jsonb,uuid) to authenticated;
commit;
