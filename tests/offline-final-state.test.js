import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCheckboxQueue} from '../src/shopping-status-queue.js';
import {createPickupQueue} from '../src/pickup-queue.js';
import {createTaskQueue} from '../src/task-status-queue.js';
import {createShoppingDeleteQueue} from '../src/shopping-delete-queue.js';

const tick=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
const deferred=()=>{let resolve;const promise=new Promise(ok=>resolve=ok);return{promise,resolve};};
const rows=()=>[{id:'milk',title:'Молоко',version:7,done:false,done_by:null}];
const taskRows=()=>[{id:'task1',version:3,done:false,done_by:null}];
function fixture(factory,extra={}){
  let storage=extra.storage||'[]',online=extra.online??false;
  let server=extra.server||rows();const callbacks=[],requests=[];
  const opts={read:()=>storage,write:v=>{storage=v;},canSend:()=>online,
    send:args=>{requests.push(args);return Promise.resolve({error:null});},
    actor:()=>'vova',onCommit:args=>{
      if(factory!==createCheckboxQueue)return;
      for(const row of server)if(args.p_changes.some(c=>c.id===row.id)){
        row.done=args.p_done;row.version++;
      }
    },onChange:(...a)=>callbacks.push(a),onProblem:()=>{},onDrain:()=>{},schedule:fn=>callbacks.push(fn)};
  const q=factory({...opts,...extra.options});
  return{q,requests,callbacks,server,get storage(){return storage;},setOnline:v=>online=v,
    run:async()=>{for(let j=0;j<20;j++){const pos=callbacks.findIndex(c=>typeof c==='function');if(pos<0)break;
      callbacks.splice(pos,1)[0]();await tick();}}};
}
const purchase=(version,done)=>({p_request_id:randomUUID(),p_changes:[{id:'milk',version}],p_done:done});
const pickup=done=>({p_request_id:randomUUID(),p_item_id:'milk',p_pickup:done});
const task=(version,done)=>({p_request_id:randomUUID(),p_task_id:'task1',p_version:version,p_done:done});

test('shopping: nine offline taps send exactly ONE final state and base version',async()=>{
  const h=fixture(createCheckboxQueue);let current=rows()[0];
  for(let i=0;i<9;i++){
    const want=!current.done;
    assert.equal(h.q.enqueue(purchase(current.version,want),rows()),true);
    current=h.q.project(rows())[0];
  }
  assert.equal(h.q.project(rows())[0].done,true);
  assert.equal(h.q.size(),1);
  assert.equal(JSON.parse(h.storage)[0].args.p_changes[0].version,7);
  h.setOnline(true);h.q.wake();await h.run();
  assert.equal(h.requests.length,1);
  assert.equal(h.requests[0].p_done,true);
  assert.equal(h.q.size(),0);h.q.stop();
});
test('shopping: even number of offline toggles cancels all unsent network actions',async()=>{
  const h=fixture(createCheckboxQueue);let projected=rows()[0];
  for(let i=0;i<20;i++){
    assert.equal(h.q.enqueue(purchase(projected.version,!projected.done),rows()),true);
    projected=h.q.project(rows())[0];
  }
  assert.equal(projected.done,false);assert.equal(h.q.size(),0);
  h.setOnline(true);h.q.wake();await h.run();assert.equal(h.requests.length,0);
  const restored=fixture(createCheckboxQueue,{storage:h.storage,online:true});
  assert.equal(restored.q.size(),0);restored.q.stop();h.q.stop();
});
test('shopping: already-attempted request remains immutable while later taps collapse',async()=>{
  const slow=deferred(),calls=[];let online=true,storage='[]',scheduled=[];
  const q=createCheckboxQueue({read:()=>storage,write:x=>{storage=x;},
    send:args=>{calls.push(JSON.stringify(args));return calls.length===1?slow.promise:Promise.resolve({error:null});},
    canSend:()=>online,actor:()=>'vova',onChange:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  assert.ok(q.enqueue(purchase(7,true),rows()));scheduled.shift()();await tick();
  assert.equal(calls.length,1);const frozen=JSON.parse(calls[0]);
  let projected=q.project(rows())[0];
  for(let i=0;i<6;i++){
    const want=!projected.done;
    assert.ok(q.enqueue(purchase(projected.version,want),rows()));
    projected=q.project(rows())[0];
  }
  assert.equal(q.size(),1); // Last state is first attempted target; no subsequent RPC.
  assert.deepEqual(JSON.parse(storage)[0].args,frozen);
  slow.resolve({error:null});await tick();
  assert.equal(q.size(),0);assert.equal(calls.length,1);q.stop();
});
test('pickup: redundant offline add/remove collapses to no request; odd sequence sends one',async()=>{
  const h=fixture(createPickupQueue);const base=new Set();
  for(let i=0;i<10;i++)assert.equal(h.q.enqueue(pickup(i%2===0),base),true);
  assert.equal(h.q.size(),0);assert.equal(h.q.project(base).size,0);
  h.q.enqueue(pickup(true),base);
  assert.equal(h.q.size(),1);assert.equal(h.q.project(base).has('milk'),true);
  h.setOnline(true);h.q.wake();await h.run();
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].p_pickup,true);
  h.q.stop();
});
test('tasks: repeated offline complete/restore keeps only final state',async()=>{
  const h=fixture(createTaskQueue);let projected=taskRows()[0];
  for(let i=0;i<13;i++){
    assert.ok(h.q.enqueue(task(projected.version,!projected.done),taskRows()));
    projected=h.q.project(taskRows())[0];
  }
  assert.equal(h.q.size(),1);assert.equal(projected.done,true);
  assert.equal(JSON.parse(h.storage)[0].args.p_version,3);
  h.setOnline(true);h.q.wake();await h.run();
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].p_done,true);
  h.q.stop();
});
test('delete: tombstone survives offline restart, remains until server ACK',async()=>{
  let storage='[]',online=false,server=[{id:'milk',version:8,done:true}],requests=[];
  const factory=()=>createShoppingDeleteQueue({read:()=>storage,write:x=>{storage=x;},
    send:args=>{requests.push(args);return Promise.resolve({error:null});},canSend:()=>online,
    resolve:id=>server.find(r=>r.id===id),onChange:()=>{},onCommit:ids=>{server=server.filter(r=>!ids.includes(r.id));},
    onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  let scheduled=[];let q=factory();q.enqueue(server);
  assert.equal(q.hidden().has('milk'),true);assert.equal(requests.length,0);
  q.stop();q=factory();assert.equal(q.hidden().has('milk'),true);
  online=true;q.wake();while(scheduled.length){scheduled.shift()();await tick();}
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].p_changes,[{id:'milk',version:8}]);
  assert.equal(q.hidden().has('milk'),false);assert.equal(server.length,0);q.stop();
});
test('delete: server version is resolved at sending, AFTER status and creation queue drain',async()=>{
  let storage='[]',blocked=true,server={id:'milk',done:false,version:7},scheduled=[],requests=[];
  const q=createShoppingDeleteQueue({read:()=>storage,write:v=>{storage=v;},
    send:args=>{requests.push(args);return Promise.resolve({error:null});},
    canSend:()=>!blocked,resolve:()=>server,
    onChange:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  q.enqueue([server]);scheduled.shift()();await tick();assert.equal(requests.length,0);
  server={...server,done:true,version:8};blocked=false;q.wake();scheduled.shift()();await tick();
  assert.equal(requests.length,1);assert.equal(requests[0].p_changes[0].version,8);q.stop();
});
test('UI enables previously disabled delete, pickup and task controls when offline',async()=>{
  const source=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  assert.match(source,/delete-done-item'\)\.forEach\(el => \{ el\.disabled = buyLocked;/);
  assert.match(source,/pickup-remove'\)\.forEach\(el => \{ el\.disabled = buyLocked;/);
  assert.match(source,/task-item'\)\.forEach\(el => \{ el\.disabled = taskLocked;/);
  assert.match(source,/deleteQueue\?\.retry\(\)/);
  assert.match(source,/createShoppingDeleteQueue/);
});

test('shopping: stale server version rebases the LAST offline intent instead of dropping it', async()=>{
  let storage='[]',remote={id:'milk',version:9,done:false},requests=[],scheduled=[];
  const canonical=rows();
  const q=createCheckboxQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    actor:()=>'vova',send:async args=>{requests.push(args);return {error:requests.length===1?{code:'40001',message:'STALE_ITEMS'}:null};},
    rebase:async ids=>new Map([[ids[0],remote]]),onChange:()=>{},onCommit:()=>{},onDrain:()=>{},onProblem:()=>{},schedule:fn=>scheduled.push(fn)});
  q.enqueue(purchase(7,true),canonical);
  scheduled.shift()();await tick();
  assert.equal(q.size(),1);
  assert.equal(JSON.parse(storage)[0].args.p_changes[0].version,9);
  while(scheduled.length){scheduled.shift()();await tick();}
  assert.equal(requests.length,2);
  assert.equal(requests[0].p_changes[0].version,7);
  assert.equal(requests[1].p_changes[0].version,9);
  assert.equal(requests[1].p_done,true);
  assert.notEqual(requests[0].p_request_id,requests[1].p_request_id);
  assert.equal(q.size(),0);q.stop();
});
test('tasks: stale completion rebases latest target without replaying intermediate toggles',async()=>{
  let storage='[]',requests=[],scheduled=[];
  const q=createTaskQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    actor:()=>'vova',send:async args=>{requests.push(args);return{error:requests.length===1?{code:'40001',message:'STALE_TASK'}:null};},
    rebase:async()=>({id:'task1',version:10,done:false}),onChange:()=>{},onCommit:()=>{},onDrain:()=>{},onProblem:()=>{},schedule:fn=>scheduled.push(fn)});
  let projected=taskRows()[0];
  for(let i=0;i<5;i++){
    q.enqueue(task(projected.version,!projected.done),taskRows());
    projected=q.project(taskRows())[0];
  }
  assert.equal(q.size(),1);
  while(scheduled.length){scheduled.shift()();await tick();}
  assert.equal(requests.length,2);
  assert.deepEqual(requests.map(r=>r.p_version),[3,10]);
  assert.equal(requests.at(-1).p_done,true);
  assert.equal(q.size(),0);q.stop();
});
test('bulk deletion: multiple completed rows use ONE atomic RPC and no intermediate requests',async()=>{
  const original=Array.from({length:25},(_,i)=>({id:`item${i}`,done:true,version:i+1}));
  let storage='[]',requests=[],scheduled=[];
  const q=createShoppingDeleteQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    resolve:id=>original.find(r=>r.id===id),send:async args=>{requests.push(args);return{error:null};},
    onChange:()=>{},onCommit:()=>{},onDrain:()=>{},onProblem:()=>{},schedule:fn=>scheduled.push(fn)});
  q.enqueue(original);assert.equal(q.hidden().size,25);assert.equal(q.size(),1);
  scheduled.shift()();await tick();
  assert.equal(requests.length,1);
  assert.equal(requests[0].p_changes.length,25);
  assert.equal(q.hidden().size,0);q.stop();
});
test('legacy deletion request keeps original UUID when migrated into persistent outbox',async()=>{
  const legacy={p_request_id:randomUUID(),p_changes:[{id:'one',version:2},{id:'two',version:5}]};
  let storage='[]',scheduled=[],requests=[];
  const q=createShoppingDeleteQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    resolve:()=>null,send:async args=>{requests.push(args);return{error:null};},
    onChange:()=>{},onCommit:()=>{},onDrain:()=>{},onProblem:()=>{},schedule:fn=>scheduled.push(fn)});
  assert.ok(q.importLegacy(legacy));
  assert.equal(q.has('one'),true);assert.equal(q.has('two'),true);
  scheduled.shift()();await tick();
  assert.equal(requests[0].p_request_id,legacy.p_request_id);
  assert.deepEqual(requests[0].p_changes,legacy.p_changes);
  q.stop();
});

test('add + complete + delete entirely offline cancels the unsent creation',async()=>{
  const {createOfflineAddQueue}=await import('../src/offline-add-queue.js');
  let storage='[]',sends=[],scheduled=[];
  const q=createOfflineAddQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>false,
    send:async e=>{sends.push(e);return{error:null};},onEnqueue:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  const args={p_request_id:randomUUID(),p_entries:[{id:'local-milk',title:'Молоко'},{id:'local-bread',title:'Хлеб'}],p_category_id:null};
  assert.ok(q.enqueue('shopping',args));
  assert.ok(q.cancelUnsentRow('shopping','local-milk'));
  assert.equal(q.rows('shopping','user','list').some(row=>row.id==='local-milk'),false);
  assert.equal(q.rows('shopping','user','list').some(row=>row.id==='local-bread'),true);
  assert.equal(sends.length,0);
  assert.notEqual(JSON.parse(storage)[0].args.p_request_id,args.p_request_id);
  assert.ok(q.cancelUnsentRow('shopping','local-bread'));
  assert.equal(q.size(),0);q.stop();
});
test('a previously attempted offline creation cannot be cancelled (ack may be lost)',async()=>{
  const {createOfflineAddQueue}=await import('../src/offline-add-queue.js');
  let storage='[]',scheduled=[];
  const slow=deferred();
  const q=createOfflineAddQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    send:()=>slow.promise,onEnqueue:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  assert.ok(q.enqueue('shopping',{p_request_id:randomUUID(),p_entries:[{id:'local-milk',title:'Молоко'}],p_category_id:null}));
  scheduled.shift()();await tick();
  assert.equal(q.cancelUnsentRow('shopping','local-milk'),false);
  assert.equal(q.size(),1);
  slow.resolve({error:null});await tick();q.stop();
});

test('delete: stale version re-fetches and deletes only the final still-completed item',async()=>{
  const row={id:'milk',done:true,version:3};let storage='[]',scheduled=[],requests=[];
  const q=createShoppingDeleteQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    resolve:()=>row,rebase:async()=>new Map([['milk',{id:'milk',done:true,version:4}]]),
    send:async args=>{requests.push(args);return {error:requests.length===1?{code:'40001',message:'STALE_ITEMS'}:null};},
    onChange:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  q.enqueue([row]);
  while(scheduled.length){scheduled.shift()();await tick();}
  assert.equal(requests.length,2);
  assert.deepEqual(requests.map(r=>r.p_changes[0].version),[3,4]);
  assert.notEqual(requests[0].p_request_id,requests[1].p_request_id);
  assert.equal(q.size(),0);q.stop();
});
test('delete: a remotely restored item is NOT deleted after version conflict',async()=>{
  const row={id:'milk',done:true,version:3};let storage='[]',scheduled=[],requests=[];
  const q=createShoppingDeleteQueue({read:()=>storage,write:v=>{storage=v;},canSend:()=>true,
    resolve:()=>row,rebase:async()=>new Map([['milk',{id:'milk',done:false,version:4}]]),
    send:async args=>{requests.push(args);return {error:{code:'40001',message:'STALE_ITEMS'}};},
    onChange:()=>{},onCommit:()=>{},onProblem:()=>{},onDrain:()=>{},schedule:fn=>scheduled.push(fn)});
  q.enqueue([row]);
  while(scheduled.length){scheduled.shift()();await tick();}
  assert.equal(requests.length,1);
  assert.equal(q.size(),0);assert.equal(q.has('milk'),false);q.stop();
});
