-- Run once in Supabase SQL Editor as project owner. No user credentials here.
begin;
create table public.shopping_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  list_id uuid not null,
  display_name text not null check (char_length(display_name) between 1 and 40)
);
create index on public.shopping_members(list_id);
create table public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  done boolean not null default false,
  done_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check(version > 0)
);
create index on public.shopping_items(list_id, created_at, id);
create table public.shopping_requests (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  list_id uuid not null,
  kind text not null,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.shopping_members enable row level security;
alter table public.shopping_items enable row level security;
alter table public.shopping_requests enable row level security;

-- Fixed search_path and fully qualified names in every privileged function.
create function public.my_shopping_list() returns uuid
language sql stable security definer set search_path = '' as $$
  select list_id from public.shopping_members where user_id = (select auth.uid())
$$;
revoke all on function public.my_shopping_list() from public, anon;
grant execute on function public.my_shopping_list() to authenticated;
create policy members_read on public.shopping_members for select to authenticated
  using (list_id = (select public.my_shopping_list()));
create policy items_read on public.shopping_items for select to authenticated
  using (list_id = (select public.my_shopping_list()));
-- No write policies: clients may only mutate through validated atomic RPCs.
revoke all on public.shopping_members, public.shopping_items, public.shopping_requests from anon, authenticated;
grant select on public.shopping_members, public.shopping_items to authenticated;

create function public.add_shopping_items(p_request_id uuid, p_titles text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_request public.shopping_requests%rowtype;
  v_payload jsonb := to_jsonb(p_titles); v_inserted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_titles is null or coalesce(array_length(p_titles, 1),0) not between 1 and 50
    or array_ndims(p_titles) <> 1
    or exists(select 1 from unnest(p_titles) t where t is null or char_length(btrim(t)) not between 1 and 120)
    then raise exception 'INVALID_ITEMS' using errcode = '22023'; end if;
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'add',v_payload) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id = p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or v_request.kind <> 'add' or v_request.payload <> v_payload
      then raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;
  insert into public.shopping_items(list_id,title,created_by)
    select v_list,btrim(t),v_uid from unnest(p_titles) t;
end $$;

create function public.set_shopping_done(p_request_id uuid, p_changes jsonb, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_payload jsonb;
  v_request public.shopping_requests%rowtype; v_inserted integer; v_count integer; v_changed integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_done is null or p_changes is null or jsonb_typeof(p_changes) <> 'array'
    then raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;
  v_count := jsonb_array_length(p_changes);
  if v_count not between 1 and 50 then raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;
  if exists(select 1 from jsonb_to_recordset(p_changes) as c(id uuid, version integer) where c.id is null or c.version is null or c.version < 1)
    or (select count(distinct c.id) from jsonb_to_recordset(p_changes) as c(id uuid, version integer)) <> v_count
    then raise exception 'INVALID_CHANGES' using errcode = '22023'; end if;
  v_payload := jsonb_build_object('changes',p_changes,'done',p_done);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'done',v_payload) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id = p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or v_request.kind <> 'done' or v_request.payload <> v_payload
      then raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;
  -- Stable lock ordering prevents cross-batch deadlocks. Never toggle blindly.
  perform i.id from public.shopping_items i
    join jsonb_to_recordset(p_changes) as c(id uuid, version integer) on c.id=i.id
    where i.list_id=v_list order by i.id for update of i;
  update public.shopping_items i set done=p_done, done_by=case when p_done then v_uid else null end,
    version=i.version+1, updated_at=now()
    from jsonb_to_recordset(p_changes) as c(id uuid, version integer)
    where i.id=c.id and i.list_id=v_list and i.version=c.version;
  get diagnostics v_changed = row_count;
  if v_changed <> v_count then
    -- Rolls back ALL updates and the request record; client must reload.
    raise exception 'STALE_ITEMS' using errcode = '40001';
  end if;
end $$;
revoke all on function public.add_shopping_items(uuid,text[]) from public, anon;
revoke all on function public.set_shopping_done(uuid,jsonb,boolean) from public, anon;
grant execute on function public.add_shopping_items(uuid,text[]) to authenticated;
grant execute on function public.set_shopping_done(uuid,jsonb,boolean) to authenticated;
alter publication supabase_realtime add table public.shopping_items;
commit;
