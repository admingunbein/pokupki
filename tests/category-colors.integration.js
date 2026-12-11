// Runs in GitHub CI against the real PostgreSQL engine embedded by PGlite.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

const readSql = name => readFile(new URL(`../supabase/${name}`, import.meta.url), 'utf8');

test('v7 stable category colors: upgrade, shared palette, protected writes and safe retry', async t => {
  const pg = new PGlite();
  const vova=randomUUID(), olya=randomUUID(), other=randomUUID();
  const shared=randomUUID(), outside=randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    await pg.exec(await readSql('001_schema.sql'));
    await pg.query('insert into auth.users values ($1),($2),($3)',[vova,olya,other]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,other,shared,outside,'Вова','Оля','Чужой']);
    async function asUser(uid, sql, args=[]) {
      await pg.exec('begin; set local role authenticated;');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result=await pg.query(sql,args);
        await pg.exec('commit'); return result.rows;
      } catch(error) { await pg.exec('rollback'); throw error; }
    }
    await asUser(vova,'select public.add_shopping_items($1,$2)',[randomUUID(),['Хлеб']]);
    for (const migration of ['002_tasks.sql','003_categories.sql','004_delete.sql','005_category_colors.sql']) {
      await pg.exec(await readSql(migration));
    }
    const categories=uid=>asUser(uid,'select id,name,color_slot from public.shopping_categories order by color_slot');
    const create=(uid,name,id=randomUUID())=>asUser(uid,'select public.create_shopping_category($1,$2)',[id,name]);

    await t.test('existing products and seeded categories survive with distinct stable colors',async()=>{
      const rows=await categories(olya);
      assert.deepEqual(rows.map(x=>[x.name,x.color_slot]),[['Олины',1],['Поездка',2]]);
      const products=await asUser(olya,'select title,category_id from public.shopping_items');
      assert.deepEqual(products,[{title:'Хлеб',category_id:null}]);
    });
    await t.test('both users get different persistent category slots',async()=>{
      const id1=randomUUID(),id2=randomUUID();
      await create(vova,'Дача',id1);
      await create(olya,'Для ремонта',id2);
      const rows=await categories(vova);
      assert.deepEqual(rows.map(x=>x.color_slot),[1,2,3,4]);
      assert.equal(rows.find(x=>x.id===id1).color_slot,3);
      assert.equal(rows.find(x=>x.id===id2).color_slot,4);
      assert.deepEqual(await categories(vova),await categories(olya));
    });
    await t.test('retry creates no duplicate and cannot change category name',async()=>{
      const request=randomUUID();
      await create(vova,'Праздник',request);
      await create(vova,'Праздник',request);
      const matches=(await categories(olya)).filter(c=>c.id===request);
      assert.equal(matches.length,1);
      await assert.rejects(create(vova,'Переименовать',request),/REQUEST_MISMATCH/);
    });
    await t.test('system names, outsider modification and direct updates are rejected',async()=>{
      await assert.rejects(create(vova,'Все'),/INVALID_CATEGORY/);
      await assert.rejects(create(olya,'Общие'),/INVALID_CATEGORY/);
      await assert.rejects(asUser(vova,'update public.shopping_categories set color_slot=100'),/permission denied/);
      await assert.rejects(asUser(vova,'insert into public.shopping_categories(id,list_id,name,created_by,color_slot) values($1,$2,$3,$4,101)',
        [randomUUID(),shared,'Обход',vova]),/permission denied/);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from public.shopping_categories'),/permission denied/);
      await pg.exec('reset role');
      const others=await categories(other);
      assert.equal(others.length,2);
    });
    await t.test('running migration twice preserves all assigned colors',async()=>{
      const before=await categories(vova);
      await pg.exec(await readSql('005_category_colors.sql'));
      assert.deepEqual(await categories(vova),before);
      const stored=await asUser(vova,'select title from public.shopping_items');
      assert.deepEqual(stored,[{title:'Хлеб'}]);
    });
  } finally { await pg.close(); }
});
