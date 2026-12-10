-- Apply once to the EXISTING Supabase project (SQL Editor). Does not touch shopping_items,
-- users, existing sessions, or existing shopping Push triggers/functions.
-- Safe to run again if a previous run completed successfully.
begin;
create table if not exists public.shopping_tasks (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  created_by uuid not null references auth.users(id),
  assigned_to uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  done boolean not null default false,
  done_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0)
);
create index if not exists shopping_tasks_list_created_idx on public.shopping_tasks(list_id, created_at, id);
alter table public.shopping_tasks enable row level security;
drop policy if exists tasks_read on public.shopping_tasks;
create policy tasks_read on public.shopping_tasks for select to authenticated
  using (list_id = (select public.my_shopping_list()));
revoke all on public.shopping_tasks from anon, authenticated;
grant select on public.shopping_tasks to authenticated;

create or replace function public.add_shopping_tasks(p_request_id uuid, p_titles text[], p_assignee uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_request public.shopping_requests%rowtype;
  v_payload jsonb := jsonb_build_object('titles',p_titles,'assignee',p_assignee); v_inserted integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_assignee is null
    or not exists(select 1 from public.shopping_members where user_id = p_assignee and list_id = v_list)
    or p_titles is null or coalesce(array_length(p_titles, 1),0) not between 1 and 50
    or array_ndims(p_titles) <> 1
    or exists(select 1 from unnest(p_titles) t where t is null or char_length(btrim(t)) not between 1 and 120)
    then raise exception 'INVALID_TASKS' using errcode = '22023'; end if;
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'add_task',v_payload) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id = p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or v_request.kind <> 'add_task' or v_request.payload <> v_payload
      then raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;
  insert into public.shopping_tasks(list_id,title,created_by,assigned_to)
    select v_list,btrim(t),v_uid,p_assignee from unnest(p_titles) t;
end $$;

create or replace function public.set_shopping_task_done(p_request_id uuid, p_task_id uuid, p_version integer, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_list uuid; v_payload jsonb;
  v_request public.shopping_requests%rowtype; v_inserted integer; v_changed integer;
begin
  select list_id into v_list from public.shopping_members where user_id = v_uid;
  if v_list is null then raise exception 'NO_ACCESS' using errcode = '42501'; end if;
  if p_request_id is null or p_task_id is null or p_version is null or p_version < 1 or p_done is null
    then raise exception 'INVALID_TASK' using errcode = '22023'; end if;
  v_payload := jsonb_build_object('id',p_task_id,'version',p_version,'done',p_done);
  insert into public.shopping_requests(id,user_id,list_id,kind,payload)
    values(p_request_id,v_uid,v_list,'task_done',v_payload) on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into v_request from public.shopping_requests where id = p_request_id;
    if v_request.user_id <> v_uid or v_request.list_id <> v_list or v_request.kind <> 'task_done' or v_request.payload <> v_payload
      then raise exception 'REQUEST_MISMATCH' using errcode = '22023'; end if;
    return;
  end if;
  update public.shopping_tasks set done=p_done, done_by=case when p_done then v_uid else null end,
    version=version+1, updated_at=now()
    where id=p_task_id and list_id=v_list and version=p_version;
  get diagnostics v_changed = row_count;
  if v_changed <> 1 then raise exception 'STALE_TASK' using errcode = '40001'; end if;
end $$;
revoke all on function public.add_shopping_tasks(uuid,text[],uuid) from public, anon;
revoke all on function public.set_shopping_task_done(uuid,uuid,integer,boolean) from public, anon;
grant execute on function public.add_shopping_tasks(uuid,text[],uuid) to authenticated;
grant execute on function public.set_shopping_task_done(uuid,uuid,integer,boolean) to authenticated;
-- Don't add existing triggers or change current push notification routing.
do $$begin
  if not exists(select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='shopping_tasks') then
    alter publication supabase_realtime add table public.shopping_tasks;
  end if;
end$$;
commit;
