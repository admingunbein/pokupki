// Integration tests run the REAL PostgreSQL functions and RLS through PGlite.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

test('new to-do lists: assignment, isolation, duplicate retries and optimistic completion', async t => {
  const pg = new PGlite();
  const vova = randomUUID(), olya = randomUUID(), stranger = randomUUID(), unassigned = randomUUID();
  const listId = randomUUID(), otherListId = randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    await pg.exec(await readFile(new URL('../supabase/001_schema.sql', import.meta.url), 'utf8'));
    await pg.exec(await readFile(new URL('../supabase/002_tasks.sql', import.meta.url), 'utf8'));
    // Migration can be applied twice without destroying existing state.
    await pg.exec(await readFile(new URL('../supabase/002_tasks.sql', import.meta.url), 'utf8'));
    await pg.query('insert into auth.users values ($1),($2),($3),($4)', [vova,olya,stranger,unassigned]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,stranger,listId,otherListId,'Вова','Оля','Другой']);
    async function asUser(uid, sql, args=[]) {
      await pg.exec('begin; set local role authenticated;');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result = await pg.query(sql,args);
        await pg.exec('commit'); return result.rows;
      } catch (error) { await pg.exec('rollback'); throw error; }
    }
    const add = (uid, titles, assigned, req=randomUUID()) =>
      asUser(uid,'select public.add_shopping_tasks($1,$2,$3)',[req,titles,assigned]);
    const update = (uid, row, desired, req=randomUUID()) =>
      asUser(uid,'select public.set_shopping_task_done($1,$2,$3,$4)',[req,row.id,row.version,desired]);
    const read = uid => asUser(uid,'select * from public.shopping_tasks order by title');

    await t.test('both people see new tasks, separated by assigned_to, with real author', async () => {
      await add(vova,['Позвонить в сервис'],vova);
      await add(olya,['Купить билеты'],vova);
      await add(vova,['Записаться к врачу'],olya);
      const rows = await read(olya);
      assert.equal(rows.length,3);
      assert.equal(rows.filter(r=>r.assigned_to===vova).length,2);
      assert.equal(rows.filter(r=>r.assigned_to===olya).length,1);
      assert.equal(rows.find(r=>r.title==='Купить билеты').created_by,olya);
    });
    await t.test('other lists are isolated, nonmembers cannot create tasks, and direct writes are prohibited', async () => {
      assert.equal((await read(stranger)).length,0);
      await assert.rejects(add(stranger,['Чужое дело'],vova),/INVALID_TASKS/);
      assert.equal((await read(unassigned)).length,0);
      await assert.rejects(add(unassigned,['Чужое дело'],vova),/NO_ACCESS/);
      assert.equal((await read(vova)).length,3);
      await assert.rejects(asUser(vova,'insert into public.shopping_tasks(list_id,title,created_by,assigned_to) values($1,$2,$3,$4)',[listId,'Без RPC',vova,olya]),/permission denied/);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from public.shopping_tasks'),/permission denied/);
      await pg.exec('reset role');
    });
    await t.test('cannot assign to someone outside the shared list', async () => {
      await assert.rejects(add(vova,['Нельзя'],stranger),/INVALID_TASKS/);
      await assert.rejects(add(vova,[' '],olya),/INVALID_TASKS/);
      await assert.rejects(add(vova,Array(51).fill('X'),olya),/INVALID_TASKS/);
    });
    await t.test('idempotent add and mismatch protection', async () => {
      const request=randomUUID();
      await add(vova,['Одно дело'],olya,request);
      await add(vova,['Одно дело'],olya,request);
      assert.equal((await read(vova)).filter(r=>r.title==='Одно дело').length,1);
      await assert.rejects(add(vova,['Другое дело'],olya,request),/REQUEST_MISMATCH/);
    });
    await t.test('different people can complete and restore tasks; stale writes fail', async () => {
      const task=(await read(vova)).find(r=>r.title==='Позвонить в сервис');
      const req=randomUUID();
      await update(olya,task,true,req);
      await update(olya,task,true,req);
      await assert.rejects(update(vova,task,false),/STALE_TASK/);
      const after=(await read(vova)).find(r=>r.id===task.id);
      assert.equal(after.done,true); assert.equal(after.done_by,olya); assert.equal(after.version,2);
      await update(vova,after,false);
      const restored=(await read(olya)).find(r=>r.id===task.id);
      assert.equal(restored.done,false); assert.equal(restored.done_by,null); assert.equal(restored.version,3);
    });
    await t.test('shopping items are intact and publication includes both tables', async () => {
      const pubs = await pg.query("select tablename from pg_publication_tables where pubname='supabase_realtime' and schemaname='public'");
      assert.deepEqual(pubs.rows.map(x=>x.tablename).sort(),['shopping_items','shopping_tasks']);
      await asUser(vova,'select public.add_shopping_items($1,$2)',[randomUUID(),['Хлеб']]);
      const existing = await asUser(olya,'select title from public.shopping_items');
      assert.equal(existing.length,1); assert.equal(existing[0].title,'Хлеб');
    });
  } finally { await pg.close(); }
});
