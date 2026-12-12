import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskQueue } from '../src/task-status-queue.js';
import { applyTaskStatus } from '../src/task-optimistic.js';

const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const base = [
  { id:'call', title:'Позвонить в сервис', assigned_to:'vova', created_by:'olya', version:2, done:false, done_by:null },
  { id:'ticket', title:'Забрать билеты', assigned_to:'olya', created_by:'vova', version:4, done:false, done_by:null },
  { id:'clean', title:'Уборка', assigned_to:'vova', created_by:'vova', version:8, done:true, done_by:'vova' },
];
const request = (task, done) => ({ p_request_id:randomUUID(), p_task_id:task.id, p_version:task.version, p_done:done });
const deferred = () => { let resolve,reject; const promise=new Promise((ok,no)=>{resolve=ok;reject=no;}); return {promise,resolve,reject}; };
const microtasks = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function harness({stored = '[]', send, canSend=()=>true}={}) {
  let storage=stored, canonical=base.map(row=>({...row}));
  const events=[], later=[], sends=[];
  const queue=createTaskQueue({
    read:()=>storage, write:value=>{storage=value;},
    send:send || (args=>{sends.push(args);return Promise.resolve({error:null});}),
    canSend,
    actor:()=>'vova',
    onChange:(entry,phase)=>events.push(phase),
    onCommit:args=>{ canonical=applyTaskStatus(canonical,args,'vova',true); },
    onProblem:msg=>events.push(msg), onDrain:()=>events.push('drained'),
    schedule:callback=>later.push(callback),
  });
  return {queue, events, sends, later, storage:()=>storage, canonical:()=>canonical,
    run:async()=>{ const callback=later.shift(); if(callback) callback(); await microtasks(); }};
}

test('one tap instantly moves task into Done before ANY network call', async () => {
  const slow=deferred(); let sends=0;
  const h=harness({send:()=>{sends++;return slow.promise;}});
  assert.equal(h.queue.enqueue(request(base[0],true)),true);
  assert.equal(sends,0);
  assert.deepEqual(h.queue.project(base).map(t=>t.done),[true,false,true]);
  assert.equal(h.queue.project(base)[0].done_by,'vova');
  assert.equal(base[0].done,false);
  await h.run(); assert.equal(sends,1);
  slow.resolve({error:null}); await microtasks();
  assert.equal(h.queue.size(),0);
  assert.equal(h.canonical()[0].done,true);
  h.queue.stop();
});

test('multiple DIFFERENT tasks work while first RPC is in flight, same task is locked', async () => {
  const first=deferred(), second=deferred(); let requests=0;
  const h=harness({send:()=>++requests===1?first.promise:second.promise});
  assert.equal(h.queue.enqueue(request(base[0],true)),true);
  assert.equal(h.queue.enqueue(request(base[1],true)),true);
  assert.equal(h.queue.enqueue(request(base[0],true)),false);
  assert.equal(h.queue.project(base).filter(t=>t.done).length,3);
  await h.run(); assert.equal(requests,1);
  first.resolve({error:null}); await microtasks();
  await h.run(); assert.equal(requests,2);
  second.resolve({error:null}); await microtasks();
  assert.equal(h.queue.size(),0);
  assert.deepEqual(h.canonical().map(t=>t.done),[true,true,true]);
  h.queue.stop();
});

test('restoring completed task is also instant and preserves original assignment', async () => {
  const h=harness();
  assert.equal(h.queue.enqueue(request(base[2],false)),true);
  const projected=h.queue.project(base);
  assert.equal(projected[2].done,false);
  assert.equal(projected[2].done_by,null);
  assert.equal(projected[2].assigned_to,'vova');
  await h.run();
  assert.equal(h.canonical()[2].version,9);
  h.queue.stop();
});

test('unconfirmed task request persists across restart using SAME idempotency UUID', async () => {
  const first=harness();
  const req=request(base[0],true);
  first.queue.enqueue(req);
  const saved=first.storage(); first.queue.stop();
  const again=harness({stored:saved});
  assert.equal(again.queue.size(),1);
  assert.equal(again.queue.project(base)[0].done,true);
  again.queue.wake(); await again.run();
  assert.equal(again.sends[0].p_request_id,req.p_request_id);
  assert.equal(again.queue.size(),0);
  again.queue.stop();
});

test('stale version rejection rolls back only rejected task', async () => {
  const h=harness({send:async()=>({error:{code:'40001',message:'STALE_TASK'}})});
  h.queue.enqueue(request(base[0],true));
  h.queue.enqueue(request(base[1],true));
  await h.run();
  assert.equal(h.queue.project(base)[0].done,false);
  assert.equal(h.queue.project(base)[1].done,true);
  assert.ok(h.events.includes('rollback'));
  // Still possible to proceed with another queued task.
  await h.run();
  assert.equal(h.queue.size(),0);
  h.queue.stop();
});

test('transient error retains local completion and retries SAME request', async () => {
  let calls=0, ids=[];
  const h=harness({send:async args=>{ids.push(args.p_request_id);return ++calls===1?{error:{message:'Offline'}}:{error:null};}});
  const req=request(base[0],true);
  h.queue.enqueue(req); await h.run();
  assert.equal(h.queue.project(base)[0].done,true);
  assert.equal(h.queue.size(),1);
  h.queue.retry(); await h.run();
  assert.deepEqual(ids,[req.p_request_id,req.p_request_id]);
  assert.equal(h.queue.size(),0);
  h.queue.stop();
});

test('new code does not perform server work in task tap path', () => {
  const start=source.indexOf('function setTaskDone(task)');
  const end=source.indexOf('async function setUser',start);
  assert.ok(start>0 && end>start);
  const handler=source.slice(start,end);
  assert.match(handler,/taskQueue.enqueue/);
  assert.doesNotMatch(handler,/await\s+sendPending|await\s+refresh|db\.rpc/);
  assert.match(source,/function paintTaskImmediately\(id\)/);
  assert.match(source,/function refreshTasksFast\(\)/);
  assert.match(source,/onChange:\(entry, phase\) => \{[\s\S]*?rowExitAnimator\.play/);
  assert.match(source,/commit:\(\) => paintTaskImmediately\(id\)/);
  assert.match(source,/taskQueue\?\.retry\(\)/);
  assert.match(source,/taskQueue\?\.stop\(\)/);
  assert.match(source,/set_shopping_task_done/);
});

test('confirmed status never rewrites a newer task snapshot from the other phone', () => {
  const args=request(base[0],true);
  const fromOtherPhone={...base[0],version:5,done:false,done_by:null};
  const projected=applyTaskStatus([fromOtherPhone],args,'vova',true);
  assert.deepEqual(projected,[fromOtherPhone]);
});

test('unrelated task IDs and assignees are untouched', () => {
  const args=request(base[0],true);
  const result=applyTaskStatus(base,args,'vova');
  assert.strictEqual(result[1],base[1]);
  assert.strictEqual(result[2],base[2]);
  assert.equal(result[0].assigned_to,'vova');
  assert.equal(result[0].created_by,'olya');
});
