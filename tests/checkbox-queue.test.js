import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCheckboxQueue } from '../src/shopping-status-queue.js';

const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const base = [
  { id:'bread', title:'Хлеб', category_id:null, done:false, done_by:null, version:1 },
  { id:'milk', title:'Молоко', category_id:'trip', done:false, done_by:null, version:5 },
];
const req = (id, version, done) => ({ p_request_id:randomUUID(), p_changes:[{id,version}], p_done:done });
const deferred = () => { let resolve,reject; const promise = new Promise((ok,no)=>{resolve=ok;reject=no;}); return {promise,resolve,reject}; };
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

function harness({ storageSeed = '[]', send, canSend = () => true } = {}) {
  let storage = storageSeed;
  let server = base.map(x=>({...x}));
  const scheduled = [];
  const events = [];
  const changes = [];
  let made = [];
  const queue = createCheckboxQueue({
    read:()=>storage,
    write:v=>{storage=v;},
    send:send || (args=>{ made.push(args); return Promise.resolve({error:null}); }),
    canSend,
    actor:()=>'vova',
    onChange:(entry,phase)=>{events.push(phase);},
    onCommit:args=>{ changes.push(args); server = server.map(row => {
      const match = args.p_changes.find(change=>change.id===row.id);
      return match ? {...row,done:args.p_done,version:row.version+1}:row;
    }); },
    onProblem:msg=>events.push(msg),
    onDrain:()=>events.push('drained'),
    schedule:callback=>scheduled.push(callback),
  });
  return {queue, events, changes, scheduled, getStorage:()=>storage, getServer:()=>server,
    run:async()=>{const fn=scheduled.shift(); if(fn) fn(); await settle();},
    made};
}

test('tap paints local state immediately without waiting for any network call', async () => {
  const slow = deferred(); let calls=0;
  const h=harness({ send:()=>{calls++;return slow.promise;} });
  const first=req('bread',1,true);
  assert.equal(h.queue.enqueue(first),true);
  assert.equal(calls,0); // Strict: nothing network-related happened in the tap.
  assert.equal(h.queue.project(base)[0].done,true);
  assert.equal(h.events[0],'enqueue');
  assert.equal(h.queue.has('bread'),true);
  await h.run();
  assert.equal(calls,1);
  assert.equal(h.queue.project(base)[0].done,true);
  slow.resolve({error:null}); await settle();
  assert.equal(h.queue.size(),0);
  assert.equal(h.getServer()[0].done,true);
  h.queue.stop();
});

test('multiple DIFFERENT products can be marked before first network response', async () => {
  const first=deferred(), second=deferred(); let n=0;
  const h=harness({send:()=>++n===1?first.promise:second.promise});
  assert.equal(h.queue.enqueue(req('bread',1,true)),true);
  assert.equal(h.queue.enqueue(req('milk',5,true)),true);
  assert.equal(h.queue.enqueue(req('bread',1,true)),false); // Prevent conflicting repeat on same product.
  assert.equal(h.queue.project(base).filter(x=>x.done).length,2);
  assert.equal(h.queue.size(),2);
  await h.run();
  assert.equal(n,1); // Serialized, no stale write race.
  first.resolve({error:null}); await settle();
  await h.run(); assert.equal(n,2);
  second.resolve({error:null}); await settle();
  assert.equal(h.queue.size(),0);
  assert.deepEqual(h.getServer().map(x=>x.done),[true,true]);
  h.queue.stop();
});

test('same purchase can be completed and immediately returned while the first RPC is pending', async () => {
  const first = deferred(), second = deferred();
  const calls = [];
  const h = harness({send:args => {
    calls.push(args);
    return calls.length === 1 ? first.promise : second.promise;
  }});
  assert.equal(h.queue.enqueue(req('bread',1,true)),true);
  assert.equal(h.queue.project(base)[0].done,true);
  const undo = req('bread',2,false); // predicted version after first commit
  assert.equal(h.queue.enqueue(undo),true);
  assert.equal(h.queue.project(base)[0].done,false);
  assert.equal(h.queue.project(base)[0].version,3);
  assert.equal(h.queue.size(),2);
  await h.run();
  assert.equal(calls.length,1);
  assert.equal(calls[0].p_done,true);
  assert.equal(h.queue.project(base)[0].done,false); // never flashes back to 'done'
  first.resolve({error:null}); await settle();
  await h.run();
  assert.equal(calls.length,2);
  assert.equal(calls[1].p_done,false);
  assert.equal(calls[1].p_changes[0].version,2);
  second.resolve({error:null}); await settle();
  assert.equal(h.queue.size(),0);
  assert.equal(h.getServer()[0].done,false);
  assert.equal(h.getServer()[0].version,3);
  h.queue.stop();
});

test('back-to-back changes to one purchase survive restart with versions and UUIDs intact', async () => {
  const h=harness({canSend:()=>false});
  const complete=req('bread',1,true),undo=req('bread',2,false);
  assert.equal(h.queue.enqueue(complete),true);
  assert.equal(h.queue.enqueue(undo),true);
  const disk=h.getStorage();
  assert.equal(h.queue.project(base)[0].done,false);
  h.queue.stop();
  const restored=harness({storageSeed:disk,canSend:()=>false});
  assert.equal(restored.queue.size(),2);
  assert.equal(restored.queue.project(base)[0].done,false);
  assert.equal(JSON.parse(restored.getStorage())[0].args.p_request_id,complete.p_request_id);
  assert.equal(JSON.parse(restored.getStorage())[1].args.p_request_id,undo.p_request_id);
  restored.queue.stop();
});

test('stale first status removes only its dependent undo, not another pending product', async () => {
  const h=harness({send:async()=>({error:{code:'40001',message:'STALE_ITEMS'}})});
  assert.equal(h.queue.enqueue(req('bread',1,true)),true);
  assert.equal(h.queue.enqueue(req('bread',2,false)),true);
  assert.equal(h.queue.enqueue(req('milk',5,true)),true);
  assert.equal(h.queue.size(),3);
  await h.run();
  assert.equal(h.queue.size(),1);
  assert.equal(h.queue.project(base)[0].done,false);
  assert.equal(h.queue.project(base)[1].done,true);
  h.queue.stop();
});

test('the UI never disables a checked row simply because its checkbox request is waiting', () => {
  assert.match(source,/\.buy-item,\.pickup-item'\)\.forEach\(el => \{ el\.disabled = buyLocked \|\| Boolean\(pending\)/);
  assert.doesNotMatch(source,/\.buy-item,\.pickup-item'\)\.forEach\(el => \{ el\.disabled =[^\n]*checkboxQueue\?\.has/);
});

test('queued request survives app restart with the SAME request ID', async () => {
  const first = harness();
  const args=req('bread',1,true);
  first.queue.enqueue(args);
  const disk=first.getStorage();
  first.queue.stop();
  const second=harness({storageSeed:disk});
  assert.equal(second.queue.size(),1);
  assert.equal(second.queue.project(base)[0].done,true);
  second.queue.wake(); await second.run();
  assert.equal(second.made[0].p_request_id,args.p_request_id);
  assert.equal(second.queue.size(),0);
  second.queue.stop();
});

test('fatal stale-version rejection rolls back only rejected product', async () => {
  const h=harness({send:async()=>({error:{code:'40001',message:'STALE_ITEMS'}})});
  h.queue.enqueue(req('bread',1,true));
  assert.equal(h.queue.project(base)[0].done,true);
  await h.run();
  assert.equal(h.queue.project(base)[0].done,false);
  assert.equal(h.queue.size(),0);
  assert.ok(h.events.some(x=>x.includes('другом телефоне')));
  h.queue.stop();
});

test('unconfirmed network failures retain local checkmark and safely retry', async () => {
  let sends=0; const h=harness({send:async()=>++sends===1?{error:{message:'Offline'}}:{error:null}});
  const args=req('milk',5,true);
  h.queue.enqueue(args);
  await h.run();
  assert.equal(h.queue.project(base)[1].done,true);
  assert.equal(h.queue.size(),1);
  assert.equal(h.queue.has('milk'),true);
  h.queue.retry(); await h.run();
  assert.equal(sends,2);
  assert.equal(h.queue.size(),0);
  h.queue.stop();
});

test('UI updates only a product during tap and never triggers refresh before paint', () => {
  assert.match(source,/function paintCheckboxImmediately\(id\)/);
  assert.match(source,/onChange:\(entry, phase\) => \{[\s\S]*?paintCheckboxImmediately/);
  assert.match(source,/schedule:callback => requestAnimationFrame\(\(\) => setTimeout\(callback, 0\)\)/);
  assert.match(source,/\(\) => scheduleShoppingReconcile\(\)/);
  assert.doesNotMatch(source,/optimisticShopping\s*=/);
});
