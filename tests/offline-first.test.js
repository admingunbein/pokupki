import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineAddQueue } from '../src/offline-add-queue.js';
import { readOfflineSnapshot, mergeLocalRows, offlineSessionId } from '../src/offline-state.js';

const person = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const list = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const request = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const args = {p_request_id:request,p_entries:[{id,title:'Молоко 2 л'}],p_category_id:null};
function fixture(opts={}) {
  let value=opts.value ?? '[]', connected=opts.connected??false;
  let sends=[], commits=[], enqueued=[], errors=[], callbacks=[];
  const queue=createOfflineAddQueue({
    read:()=>value, write:next=>{if(opts.storageError) throw Error('QuotaExceeded');value=next;},
    send:entry=>{sends.push(entry); return opts.send ? opts.send(entry) : Promise.resolve({error:null});},
    canSend:()=>connected,
    onEnqueue:entry=>enqueued.push(entry), onCommit:entry=>commits.push(entry),
    onProblem:msg=>errors.push(msg), onDrain:()=>{}, schedule:cb=>callbacks.push(cb),
  });
  return {queue, sends, commits, enqueued, errors,
    get value(){return value}, connect(){connected=true;queue.retry()},
    async run(){const cb=callbacks.shift();if(cb)cb();for(let i=0;i<8;i++)await Promise.resolve();}
  };
}

test('offline adds persist with their exact client row UUIDs and never call server offline',async()=>{
  const f=fixture();
  assert.equal(f.queue.enqueue('shopping',args),true);
  assert.equal(f.queue.size(),1);
  assert.equal(f.queue.rows('shopping',person,list)[0].id,id);
  assert.equal(f.queue.rows('shopping',person,list)[0].created_by,person);
  assert.equal(f.queue.hasRow('shopping',id),true);
  await f.run();assert.equal(f.sends.length,0);
  assert.equal(f.enqueued.length,1);
  f.queue.stop();
});

test('after restart two offline writes replay in order and with the original idempotency UUID',async()=>{
  const first=fixture();
  first.queue.enqueue('shopping',args);
  first.queue.enqueue('task',{...args,p_request_id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',p_entries:[{id:'ffffffff-ffff-4fff-8fff-ffffffffffff',title:'Позвонить'}],p_assignee:person});
  const serialized=first.value;first.queue.stop();
  const next=fixture({value:serialized});
  assert.equal(next.queue.size(),2);
  assert.equal(next.queue.rows('task',person,list)[0].assigned_to,person);
  next.connect(); await next.run();await next.run();
  assert.deepEqual(next.sends.map(entry=>entry.kind),['shopping','task']);
  assert.equal(next.sends[0].args.p_request_id,request);
  assert.equal(next.queue.size(),0);
  next.queue.stop();
});

test('a lost network reply can retry without mutating UUID or locally saved item',async()=>{
  let count=0;
  const f=fixture({connected:true,send:async()=>++count===1?{error:{message:'timed out'}}:{error:null}});
  f.queue.enqueue('shopping',args);
  await f.run();
  assert.equal(f.queue.size(),1); assert.equal(f.queue.rows('shopping',person,list)[0].id,id);
  f.queue.retry();await f.run();
  assert.equal(f.queue.size(),0);
  assert.equal(f.sends[0].args.p_request_id,f.sends[1].args.p_request_id);
  f.queue.stop();
});

test('storage quota error prevents falsely acknowledging an offline add',()=>{
  const f=fixture({storageError:true});
  assert.equal(f.queue.enqueue('shopping',args),false);
  assert.equal(f.queue.size(),0);
  assert.equal(f.enqueued.length,0);f.queue.stop();
});

test('cache is isolated by exact authorized user and list id, with no access tokens',()=>{
  const data={schema:1,userId:person,member:{user_id:person,list_id:list},
    members:[],items:[{id,list_id:list}],tasks:[],categories:[],fresh:true};
  assert.ok(readOfflineSnapshot(JSON.stringify(data),person));
  assert.equal(readOfflineSnapshot(JSON.stringify(data),'other'),null);
  assert.equal(readOfflineSnapshot(JSON.stringify({...data,items:[{id,list_id:'wrong'}]}),person),null);
  assert.equal(readOfflineSnapshot('{',person),null);
});

test('queued offline additions survive empty server reads and do not duplicate confirmed IDs',()=>{
  const pending={id,created_at:'2026-12-11T00:00:00.000Z'};
  assert.deepEqual(mergeLocalRows([], [pending]),[pending]);
  const server={...pending,title:'Saved'};
  assert.deepEqual(mergeLocalRows([server],[pending]),[server]);
});

test('offline identity can only come from the persisted Supabase session',()=>{
  assert.equal(offlineSessionId(JSON.stringify({user:{id:person}})),person);
  assert.equal(offlineSessionId(JSON.stringify({user:{id:'invalid'}})),null);
  assert.equal(offlineSessionId('{}'),null);
});
