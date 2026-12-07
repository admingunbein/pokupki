// Actual PostgreSQL engine (WASM), not mocked policies. No cloud account needed.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

test('database isolation, atomic writes, retries, conflict handling and permissions', async t => {
  const pg = new PGlite();
  const a = randomUUID(), b = randomUUID(), outsider = randomUUID(), list = randomUUID(), otherList = randomUUID();
  await pg.exec(`create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema public,auth to authenticated,anon;
    grant execute on function auth.uid() to authenticated,anon;
    create publication supabase_realtime;`);
  await pg.exec(await readFile(new URL('../supabase/001_schema.sql', import.meta.url), 'utf8'));
  await pg.query('insert into auth.users values ($1),($2),($3)', [a,b,outsider]);
  await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)', [a,b,outsider,list,otherList,'Вова','Оля','Другой']);
  async function asUser(uid, sql, args=[]) {
    await pg.exec('begin; set local role authenticated;');
    try {
      await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
      const result = await pg.query(sql,args);
      await pg.exec('commit'); return result.rows;
    } catch (error) { await pg.exec('rollback'); throw error; }
  }
  const add = (uid, titles, req=randomUUID()) => asUser(uid,'select public.add_shopping_items($1,$2)',[req,titles]);
  const done = (uid, rows, value, req=randomUUID()) => asUser(uid,'select public.set_shopping_done($1,$2,$3)',[req,JSON.stringify(rows.map(i=>({id:i.id,version:i.version}))),value]);
  const read = uid => asUser(uid,'select * from public.shopping_items order by title');
  try {
    await t.test('both users see additions; quantity and authors are preserved', async () => {
      await add(a,['Молоко 2 л','Хлеб']);
      const rows = await read(b);
      assert.equal(rows.length,2); assert.equal(rows[0].created_by,a);
      assert.equal(rows[0].title,'Молоко 2 л');
      const roster = await asUser(a,'select * from public.shopping_members');
      assert.equal(roster.length,2);
    });
    await t.test('anonymous, outsider and direct writes cannot access the list', async () => {
      assert.equal((await read(outsider)).length,0);
      await assert.rejects(asUser(outsider,'select public.set_shopping_done($1,$2,true)',[randomUUID(),JSON.stringify([{id:(await read(a))[0].id,version:1}])]),/STALE_ITEMS/);
      await assert.rejects(asUser(a,'update public.shopping_items set done=true'),/permission denied/);
      await assert.rejects(asUser(a,'insert into public.shopping_members values ($1,$2,$3)',[randomUUID(),list,'Чужой']),/permission denied/);
      await assert.rejects(asUser(a,'select * from public.shopping_requests'),/permission denied/);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from public.shopping_items'),/permission denied/);
      await assert.rejects(pg.query('select public.add_shopping_items($1,$2)',[randomUUID(),['X']]),/permission denied/);
      await pg.exec('reset role');
    });
    await t.test('retrying a batch does not duplicate', async () => {
      const req = randomUUID();
      await add(a,['Яблоки'],req); await add(a,['Яблоки'],req);
      assert.equal((await read(a)).filter(i=>i.title==='Яблоки').length,1);
      await assert.rejects(add(a,['Груши'],req),/REQUEST_MISMATCH/);
    });
    await t.test('stale status update fails instead of undoing another user', async () => {
      const rows = await read(a), req=randomUUID();
      await done(a,[rows[0]],true,req);
      await done(a,[rows[0]],true,req); // acknowledged retry, despite old version
      await assert.rejects(done(b,[rows[0]],false),/STALE_ITEMS/);
      const after = await read(b);
      assert.equal(after[0].done,true); assert.equal(after[0].done_by,a); assert.equal(after[0].version,2);
    });
    await t.test('batch conflict rolls back every row', async () => {
      const rows = await read(a);
      const before = rows[1];
      await assert.rejects(done(b,[{...rows[0],version:1},before],true),/STALE_ITEMS/);
      const after = (await read(a)).find(i=>i.id===before.id);
      assert.equal(after.version,before.version); assert.equal(after.done,false);
      await done(b,[after],true);
      const fresh=(await read(a)).find(i=>i.id===after.id);
      await done(a,[fresh],false);
      assert.equal((await read(b)).find(i=>i.id===after.id).done,false);
    });
    await t.test('invalid batches, duplicate IDs and missing membership are rejected', async () => {
      await assert.rejects(add(a,[]),/INVALID_ITEMS/);
      await assert.rejects(add(a,[' ']),/INVALID_ITEMS/);
      await assert.rejects(add(a,Array(51).fill('X')),/INVALID_ITEMS/);
      const row=(await read(a))[0];
      await assert.rejects(done(a,[row,row],true),/INVALID_CHANGES/);
      await pg.query('delete from public.shopping_members where user_id=$1',[b]);
      assert.equal((await read(b)).length,0);
      await assert.rejects(add(b,['No']),/NO_ACCESS/);
    });
  } finally { await pg.close(); }
});
