// CI integration tests run the REAL PostgreSQL functions and RLS in PGlite.
// This file is intentionally additive: no existing data or Push logic changed.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

test('safe category deletion and completed-item cleanup: isolation, idempotency, conflict protection', async t => {
  const pg = new PGlite();
  const vova=randomUUID(), olya=randomUUID(), outsider=randomUUID();
  const household=randomUUID(), unrelated=randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    for (const script of ['001_schema.sql','002_tasks.sql','003_categories.sql','004_delete.sql']) {
      await pg.exec(await readFile(new URL(`../supabase/${script}`,import.meta.url),'utf8'));
    }
    await pg.query('insert into auth.users values ($1),($2),($3)',[vova,olya,outsider]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,outsider,household,unrelated,'Вова','Оля','Другой']);
    async function asUser(uid, sql, args=[]) {
      await pg.exec('begin; set local role authenticated;');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result=await pg.query(sql,args);
        await pg.exec('commit'); return result.rows;
      } catch (error) {await pg.exec('rollback'); throw error;}
    }
    const category = randomUUID(), xCategory=randomUUID();
    const list = uid => asUser(uid,'select * from public.shopping_items order by title');
    const categories = uid => asUser(uid,'select * from public.shopping_categories order by name');
    const createCategory = (uid, id, name) => asUser(uid,
      'select public.create_shopping_category($1,$2)', [id,name]);
    const addTo = (uid, id, titles, req=randomUUID()) => asUser(uid,
      'select public.add_shopping_items_to_category($1,$2,$3)',[req,titles,id]);
    const mark = (uid, row, value, req=randomUUID()) => asUser(uid,
      'select public.set_shopping_done($1,$2,$3)',[req,JSON.stringify([{id:row.id,version:row.version}]),value]);
    const removeCategory = (uid,id,req=randomUUID()) => asUser(uid,
      'select public.delete_shopping_category($1,$2)',[req,id]);
    const removeDone = (uid,rows,req=randomUUID()) => asUser(uid,
      'select public.delete_completed_shopping_items($1,$2)',
      [req,JSON.stringify(rows.map(i=>({id:i.id,version:i.version}))) ]);

    await t.test('deleting a category moves even completed products to «Общие», preserves product identities and authors', async () => {
      await createCategory(vova, category,'Поездка 2027');
      await createCategory(outsider, xCategory,'Чужая');
      await addTo(vova,category,['Хлеб','Яблоки']);
      const before=await list(olya);
      await mark(olya,before[0],true);
      const checked=await list(vova);
      assert.equal(checked.filter(i=>i.category_id===category).length,2);
      const req=randomUUID();
      await removeCategory(olya,category,req);
      await removeCategory(olya,category,req); // response-loss retry is safe
      const after=await list(vova);
      assert.equal(after.length,2);
      assert.ok(after.every(i=>i.category_id===null));
      assert.ok(after.some(i=>i.done));
      assert.deepEqual(after.map(i=>i.id).sort(),before.map(i=>i.id).sort());
      assert.ok((await categories(vova)).every(c=>c.id!==category));
    });
    await t.test('cross-household category deletion and direct deletes are prohibited', async () => {
      await assert.rejects(removeCategory(vova,xCategory),/INVALID_CATEGORY/);
      await assert.rejects(removeCategory(outsider,category),/INVALID_CATEGORY/);
      await assert.rejects(asUser(vova,'delete from public.shopping_categories'),/permission denied/);
      await assert.rejects(asUser(vova,'delete from public.shopping_items'),/permission denied/);
      assert.equal((await categories(outsider)).length,1);
    });
    await t.test('deleting checked items works by ID and expected version, with no duplicates', async () => {
      const rows=await list(vova);
      const checked=rows.filter(i=>i.done);
      const unchecked=rows.filter(i=>!i.done);
      await assert.rejects(removeDone(vova,unchecked),/STALE_ITEMS/);
      const req=randomUUID();
      await removeDone(olya,checked,req);
      await removeDone(olya,checked,req); // idempotent retry
      assert.equal((await list(vova)).length,unchecked.length);
      assert.deepEqual((await list(vova)).map(x=>x.id),unchecked.map(x=>x.id));
    });
    await t.test('a restored item is protected from stale deletion and bulk delete is atomic', async () => {
      await addTo(vova,xCategory,['Wrong list']).then(()=>{throw Error('must reject')}).catch(e=>{assert.match(e.message,/INVALID_CATEGORY/)});
      await asUser(vova,'select public.add_shopping_items($1,$2)',[randomUUID(),['Молоко','Сыр']]);
      const rows=await list(vova);
      const milk=rows.find(i=>i.title==='Молоко');
      const cheese=rows.find(i=>i.title==='Сыр');
      await mark(vova,milk,true); await mark(vova,cheese,true);
      const old=await list(olya);
      const checked=old.filter(i=>i.title==='Молоко'||i.title==='Сыр');
      await mark(olya,checked[0],false); // concurrent restore on second phone
      await assert.rejects(removeDone(vova,checked),/STALE_ITEMS/);
      assert.equal((await list(vova)).filter(i=>i.title==='Молоко'||i.title==='Сыр').length,2);
      const currentlyDone=(await list(vova)).filter(i=>i.done);
      await removeDone(vova,currentlyDone);
      assert.equal((await list(olya)).filter(i=>i.done).length,0);
    });
    await t.test('outsider cannot delete another household completed item or category',async () => {
      const row=(await list(vova))[0];
      await assert.rejects(removeDone(outsider,[row]),/STALE_ITEMS/);
      await assert.rejects(removeCategory(outsider,randomUUID()),/INVALID_CATEGORY/);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select public.delete_shopping_category($1,$2)',[randomUUID(),randomUUID()]),/permission denied/);
      await assert.rejects(pg.query('select public.delete_completed_shopping_items($1,$2)',[randomUUID(),JSON.stringify([{id:row.id,version:row.version}])]),/permission denied/);
      await pg.exec('reset role');
    });
  } finally {await pg.close();}
});
