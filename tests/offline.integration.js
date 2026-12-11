// Full database integration: executed by CI with PGlite, not a SQL text mock.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
const sql = name => readFile(new URL(`../supabase/${name}`, import.meta.url),'utf8');

test('v7.3 offline creates have stable IDs, exactly-once retries, RLS and no direct writes', async t => {
  const pg = new PGlite();
  const vova=randomUUID(),olya=randomUUID(),outsider=randomUUID();
  const shared=randomUUID(),other=randomUUID(),noMembership=randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    for (const migration of ['001_schema.sql','002_tasks.sql','003_categories.sql','004_delete.sql','005_category_colors.sql','006_offline.sql'])
      await pg.exec(await sql(migration));
    await pg.query('insert into auth.users values ($1),($2),($3),($4)',[vova,olya,outsider,noMembership]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,outsider,shared,other,'Вова','Оля','Другой']);
    async function asUser(uid, query, args=[]) {
      await pg.exec('begin; set local role authenticated;');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result=await pg.query(query,args);
        await pg.exec('commit');return result.rows;
      } catch(e){await pg.exec('rollback');throw e;}
    }
    const itemId=randomUUID(),taskId=randomUUID();
    const items=JSON.stringify([{id:itemId,title:'Яблоки'}]);
    const tasks=JSON.stringify([{id:taskId,title:'Купить билеты'}]);
    const itemReq=randomUUID(),taskReq=randomUUID();
    await t.test('both users see original UUID after retry, without duplicate inserts',async()=>{
      for(let i=0;i<2;i++) await asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',[itemReq,items,null]);
      for(let i=0;i<2;i++) await asUser(vova,'select public.add_shopping_tasks_offline($1,$2,$3)',[taskReq,tasks,olya]);
      const a=await asUser(olya,'select * from public.shopping_items where id=$1',[itemId]);
      const b=await asUser(olya,'select * from public.shopping_tasks where id=$1',[taskId]);
      assert.equal(a.length,1);assert.equal(a[0].title,'Яблоки');
      assert.equal(b.length,1);assert.equal(b[0].assigned_to,olya);
    });
    await t.test('different retry payload is rejected, not silently inserted',async()=>{
      await assert.rejects(asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',
        [itemReq,JSON.stringify([{id:itemId,title:'Хлеб'}]),null]),/REQUEST_MISMATCH/);
    });
    await t.test('valid new ID may be checked using original version 1',async()=>{
      await asUser(vova,'select public.set_shopping_done($1,$2,$3)',
        [randomUUID(),JSON.stringify([{id:itemId,version:1}]),true]);
      const rows=await asUser(olya,'select done,version from public.shopping_items where id=$1',[itemId]);
      assert.equal(rows[0].done,true);assert.equal(rows[0].version,2);
    });
    await t.test('outsider, invalid category, duplicate id and direct writes are rejected',async()=>{
      const neverSaved=JSON.stringify([{id:randomUUID(),title:'Not a member'}]);
      await assert.rejects(asUser(noMembership,'select public.add_shopping_items_offline($1,$2,$3)',
        [randomUUID(),neverSaved,null]), error=>error.code==='42501');
      assert.deepEqual(await asUser(outsider,'select id from public.shopping_items'),[]);
      assert.deepEqual(await asUser(outsider,'select id from public.shopping_tasks'),[]);
      await assert.rejects(asUser(outsider,'select public.add_shopping_items_offline($1,$2,$3)',[randomUUID(),items,null]), error=>error.code==='22023' && /INVALID_ITEMS/.test(error.message));
      await assert.rejects(asUser(outsider,'select public.add_shopping_tasks_offline($1,$2,$3)',
        [randomUUID(),tasks,outsider]), error=>error.code==='22023' && /INVALID_TASKS/.test(error.message));
      await assert.rejects(asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',[randomUUID(),items,randomUUID()]),/CATEGORY_UNAVAILABLE/);
      await assert.rejects(asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',
        [randomUUID(),JSON.stringify([{id:itemId,title:'One'},{id:itemId,title:'Two'}]),null]),/INVALID_ITEMS/);
      await assert.rejects(asUser(vova,'insert into public.shopping_items(id,list_id,title,created_by) values ($1,$2,$3,$4)',
        [randomUUID(),shared,'Bypass',vova]),/permission denied/);
    });
    await t.test('unavailable category rolls back the receipt so the same addition can go to General',async()=>{
      const entries=JSON.stringify([{id:randomUUID(),title:'Молоко'}]), request=randomUUID();
      await assert.rejects(asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',
        [request,entries,randomUUID()]),/CATEGORY_UNAVAILABLE/);
      await asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',[request,entries,null]);
      const rows=await asUser(olya,'select category_id from public.shopping_items where title=$1',['Молоко']);
      assert.deepEqual(rows,[{category_id:null}]);
    });
    await t.test('migration may be executed again without losing rows',async()=>{
      await pg.exec(await sql('006_offline.sql'));
      const a=await asUser(vova,'select id from public.shopping_items where id=$1',[itemId]);
      assert.equal(a.length,1);
    });
  } finally {await pg.close();}
});
