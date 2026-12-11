// Run using npm test in CI: real Postgres engine via PGlite, not mock state.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

const migration = await readFile(new URL('../supabase/003_categories.sql', import.meta.url),'utf8');

test('categories migration: existing items, safe sharing, RLS, retries, old push-compatible RPC', async t => {
  const pg = new PGlite();
  const vova=randomUUID(), olya=randomUUID(), outsider=randomUUID(), family=randomUUID(), other=randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    await pg.exec(await readFile(new URL('../supabase/001_schema.sql',import.meta.url),'utf8'));
    await pg.exec(await readFile(new URL('../supabase/002_tasks.sql',import.meta.url),'utf8'));
    await pg.query('insert into auth.users values ($1),($2),($3)',[vova,olya,outsider]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,outsider,family,other,'Вова','Оля','Чужой']);
    async function asUser(uid, sql, args=[]) {
      await pg.exec('begin; set local role authenticated;');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result=await pg.query(sql,args);
        await pg.exec('commit'); return result.rows;
      } catch(error) { await pg.exec('rollback'); throw error; }
    }
    // Legacy row exists BEFORE applying migration.
    await asUser(vova,'select public.add_shopping_items($1,$2)',[randomUUID(),['Квартира']]);
    await pg.exec(migration);
    await pg.exec(migration); // rerunning must not duplicate seed or drop anything
    const addCategory=(uid,name,id=randomUUID()) =>
      asUser(uid,'select public.create_shopping_category($1,$2) as id',[id,name]);
    const addItems=(uid,titles,category,id=randomUUID()) =>
      asUser(uid,'select public.add_shopping_items_to_category($1,$2,$3)',[id,titles,category]);
    await t.test('approved default, seeded examples and legacy items remain intact',async()=>{
      const existing=await asUser(olya,'select title,category_id from public.shopping_items');
      assert.deepEqual(existing,[{title:'Квартира',category_id:null}]);
      const labels=await asUser(vova,'select name from public.shopping_categories order by sort_order,name');
      assert.deepEqual(labels.map(r=>r.name),['Олины','Поездка']);
    });
    await t.test('both users share new categories and each sees associated purchases',async()=>{
      const catId=randomUUID();
      await addCategory(vova,'Дача',catId);
      await addCategory(vova,'Дача',catId); // retry same idempotency key
      assert.equal((await asUser(olya,'select name from public.shopping_categories where id=$1',[catId]))[0].name,'Дача');
      await addItems(olya,['Садовый шланг'],catId);
      const purchases=await asUser(vova,'select title,category_id from public.shopping_items where title=$1',['Садовый шланг']);
      assert.equal(purchases.length,1); assert.equal(purchases[0].category_id,catId);
    });
    await t.test('batch retry never duplicates and mismatch is rejected',async()=>{
      const c=(await asUser(vova,'select id from public.shopping_categories where name=$1',['Дача']))[0].id;
      const key=randomUUID();
      await addItems(vova,['Семена'],c,key); await addItems(vova,['Семена'],c,key);
      assert.equal((await asUser(olya,'select title from public.shopping_items where title=$1',['Семена'])).length,1);
      await assert.rejects(addItems(vova,['Лопата'],c,key),/REQUEST_MISMATCH/);
      await assert.rejects(addCategory(vova,'Другое',c),/REQUEST_MISMATCH/);
    });
    await t.test('outsider cannot read or insert, cannot use another list category',async()=>{
      const c=(await asUser(vova,'select id from public.shopping_categories limit 1'))[0].id;
      assert.equal((await asUser(outsider,'select * from public.shopping_categories')).length,2); // outsider sees ONLY their seeded examples
      await assert.rejects(addItems(outsider,['Чужое'],c),/INVALID_CATEGORY/);
      await assert.rejects(asUser(vova,'insert into public.shopping_categories(list_id,name,created_by) values ($1,$2,$3)',[family,'Нельзя',vova]),/permission denied/);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from public.shopping_categories'),/permission denied/);
      await pg.exec('reset role');
    });
    await t.test('old add and complete methods still operate and include category rows',async()=>{
      await asUser(olya,'select public.add_shopping_items($1,$2)',[randomUUID(),['Хлеб']]);
      const items=await asUser(vova,'select * from public.shopping_items');
      assert.equal(items.find(i=>i.title==='Хлеб').category_id,null);
      const target=items.find(i=>i.title==='Семена');
      await asUser(vova,'select public.set_shopping_done($1,$2,$3)',[randomUUID(),JSON.stringify([{id:target.id,version:target.version}]),true]);
      const checked=await asUser(olya,'select done from public.shopping_items where id=$1',[target.id]);
      assert.equal(checked[0].done,true);
    });
  } finally { await pg.close(); }
});
