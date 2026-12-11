// Real PostgreSQL security and shared-item semantics, run in GitHub CI.
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
const sql=name=>readFile(new URL(`../supabase/${name}`,import.meta.url),'utf8');
test('v8 PVZ references share one purchase and have secure, idempotent membership updates',async t=>{
  const pg=new PGlite();
  const vova=randomUUID(),olya=randomUUID(),outsider=randomUUID(),nonmember=randomUUID();
  const list=randomUUID(),other=randomUUID(),itemId=randomUUID();
  try{
    await pg.exec(`create role anon;create role authenticated;create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema public,auth to authenticated,anon;
      grant execute on function auth.uid() to authenticated,anon;
      create publication supabase_realtime;`);
    for(const migration of ['001_schema.sql','002_tasks.sql','003_categories.sql','004_delete.sql','005_category_colors.sql','006_offline.sql','007_pickups.sql'])
      await pg.exec(await sql(migration));
    await pg.query('insert into auth.users values ($1),($2),($3),($4)',[vova,olya,outsider,nonmember]);
    await pg.query('insert into public.shopping_members values ($1,$4,$6),($2,$4,$7),($3,$5,$8)',
      [vova,olya,outsider,list,other,'Вова','Оля','Чужой']);
    async function asUser(uid,query,args=[]){
      await pg.exec('begin;set local role authenticated;');
      try{await pg.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
        const result=await pg.query(query,args);await pg.exec('commit');return result.rows;
      }catch(e){await pg.exec('rollback');throw e;}
    }
    await asUser(vova,'select public.add_shopping_items_offline($1,$2,$3)',
      [randomUUID(),JSON.stringify([{id:itemId,title:'Заказ из ПВЗ'}]),null]);
    const request=randomUUID();
    const set=(uid,req,pickup,id=itemId)=>asUser(uid,'select public.set_shopping_pickup($1,$2,$3)',[req,id,pickup]);
    const read=uid=>asUser(uid,'select p.item_id,i.title,i.done,i.version from public.shopping_pickups p join public.shopping_items i on p.item_id=i.id');
    await t.test('both users see same original item and retry does not duplicate PVZ',async()=>{
      await set(vova,request,true);await set(vova,request,true);
      const rows=await read(olya);assert.equal(rows.length,1);
      assert.equal(rows[0].item_id,itemId);assert.equal(rows[0].title,'Заказ из ПВЗ');
      await assert.rejects(set(vova,request,false),/REQUEST_MISMATCH/);
    });
    await t.test('completion from shopping is visible in PVZ and vice versa',async()=>{
      await asUser(olya,'select public.set_shopping_done($1,$2,$3)',
        [randomUUID(),JSON.stringify([{id:itemId,version:1}]),true]);
      const rows=await read(vova);assert.equal(rows[0].done,true);
      await asUser(vova,'select public.set_shopping_done($1,$2,$3)',
        [randomUUID(),JSON.stringify([{id:itemId,version:2}]),false]);
      assert.equal((await read(olya))[0].done,false);
    });
    await t.test('outsider cannot see or modify PVZ or forge cross-list reference',async()=>{
      assert.equal((await read(outsider)).length,0);
      await assert.rejects(set(outsider,randomUUID(),true),/INVALID_PICKUP/);
      await assert.rejects(set(nonmember,randomUUID(),true),/NO_ACCESS/);
      await assert.rejects(set(vova,randomUUID(),true,randomUUID()),/INVALID_PICKUP/);
      await assert.rejects(asUser(vova,
        'insert into public.shopping_pickups(item_id,list_id,added_by) values ($1,$2,$3)',
        [itemId,list,vova]),/permission denied/);
    });
    await t.test('removing PVZ link leaves original purchase untouched',async()=>{
      await set(olya,randomUUID(),false);
      assert.equal((await read(vova)).length,0);
      assert.equal((await asUser(vova,'select title from public.shopping_items where id=$1',[itemId]))[0].title,'Заказ из ПВЗ');
      await set(olya,randomUUID(),true);
    });
    await t.test('permanent deletion cascades PVZ reference and migration can be retried',async()=>{
      await pg.exec(await sql('007_pickups.sql'));
      const original=(await asUser(vova,'select version from public.shopping_items where id=$1',[itemId]))[0];
      await asUser(vova,'select public.set_shopping_done($1,$2,$3)',
        [randomUUID(),JSON.stringify([{id:itemId,version:original.version}]),true]);
      const checked=(await asUser(olya,'select version from public.shopping_items where id=$1',[itemId]))[0];
      await asUser(olya,'select public.delete_completed_shopping_items($1,$2)',
        [randomUUID(),JSON.stringify([{id:itemId,version:checked.version}])]);
      assert.equal((await read(vova)).length,0);
    });
  }finally{await pg.close();}
});
