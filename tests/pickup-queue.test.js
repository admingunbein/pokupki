import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPickupQueue} from '../src/pickup-queue.js';
import {pickupItems,projectPickupIds,pickupThrowEligible} from '../src/pickup-state.js';
import {PAGE_ORDER, pageAfterSwipe, getPageOpacities} from '../src/swipe-pages.js';
const item='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const args={p_request_id:id,p_item_id:item,p_pickup:true};
function fixture(opts={}) {
  let value=opts.value??'[]',online=opts.online??false;
  const sends=[],events=[],commits=[],problems=[],scheduled=[];
  const q=createPickupQueue({
    read:()=>value,write:v=>{if(opts.storageError)throw Error('quota');value=v;},
    send:async v=>{sends.push({...v});return opts.send?opts.send(v):{error:null};},
    canSend:()=>online, onChange:(v,phase)=>events.push(phase),
    onCommit:v=>commits.push(v),onProblem:msg=>problems.push(msg),onDrain:()=>events.push('drain'),
    schedule:callback=>scheduled.push(callback),
  });
  return {q,sends,events,commits,problems,get value(){return value},
    connect(){online=true;q.retry();},async pump(){for(let i=0;i<10&&scheduled.length;i++){
      scheduled.shift()();for(let j=0;j<12;j++)await Promise.resolve();
    }}};
}
test('PVZ membership projects original rows without duplicating shopping rows',()=>{
  const rows=[{id:item,title:'Кроссовки',done:false,category_id:'clothes'},
    {id:'other',title:'Хлеб',done:true}];
  const pvz=pickupItems(rows,new Set([item]));
  assert.equal(pvz.length,1);assert.strictEqual(pvz[0],rows[0]);
  rows[0].done=true;
  assert.equal(pickupItems(rows,new Set([item]))[0].done,true);
  assert.deepEqual([...projectPickupIds(new Set(),[{args}])],[item]);
  assert.deepEqual([...projectPickupIds(new Set([item]),[{args:{...args,p_pickup:false}}])],[]);
});
test('offline PVZ throw is stored before paint and survives restart',async()=>{
  const a=fixture();assert.equal(a.q.enqueue(args),true);
  assert.ok(a.value.includes(id));assert.equal(a.q.project(new Set()).has(item),true);
  await a.pump();assert.equal(a.sends.length,0);
  a.q.stop();
  const b=fixture({value:a.value});assert.equal(b.q.size(),1);
  b.connect();await b.pump();
  assert.equal(b.q.size(),0);assert.equal(b.sends[0].p_request_id,id);
  b.q.stop();
});
test('same item is locked while unconfirmed; other items are allowed',()=>{
  const f=fixture();assert.equal(f.q.enqueue(args),true);
  assert.equal(f.q.enqueue({...args,p_request_id:'new',p_pickup:false}),false);
  assert.equal(f.q.enqueue({...args,p_request_id:'different',p_item_id:'other'}),true);
  assert.equal(f.q.size(),2);f.q.stop();
});
test('storage error blocks fake optimistic success',()=>{
  const f=fixture({storageError:true});assert.equal(f.q.enqueue(args),false);
  assert.equal(f.q.size(),0);f.q.stop();
});
test('server rejects invalid or foreign PVZ and local projection rolls back',async()=>{
  const f=fixture({online:true,send:()=>({error:{code:'42501'}})});
  assert.equal(f.q.enqueue(args),true);await f.pump();
  assert.equal(f.q.size(),0);assert.deepEqual(f.events.slice(0,2),['enqueue','rollback']);
  assert.ok(f.problems.length);f.q.stop();
});
test('missing acknowledgment leaves original request intact for retry',async()=>{
  let count=0;
  const f=fixture({online:true,send:()=>++count===1?{error:{message:'timed out'}}:{error:null}});
  f.q.enqueue(args);await f.pump();assert.equal(f.q.size(),1);
  f.q.retry();await f.pump();assert.equal(f.q.size(),0);
  assert.equal(f.sends[0].p_request_id,f.sends[1].p_request_id);
  f.q.stop();
});
test('third page supports two-direction swipes without changing tasks and buys',()=>{
  assert.deepEqual(PAGE_ORDER,['buy','tasks','pickup']);
  assert.equal(pageAfterSwipe('tasks',-120,390,400),'pickup');
  assert.equal(pageAfterSwipe('pickup',120,390,400),'tasks');
  assert.equal(pageAfterSwipe('buy',-120,390,400),'tasks');
  assert.equal(getPageOpacities(2).pickup,1);
});
test('short, quick upward flick triggers before finger reaches the top box',()=>{
  assert.equal(pickupThrowEligible(-16,-.45,0),true); // only 16px upward
  assert.equal(pickupThrowEligible(-20,-.9,8),true); // slightly diagonal flick is fine
  assert.equal(pickupThrowEligible(-16,-.33,0),false); // velocity gate remains
  assert.equal(pickupThrowEligible(-16,-.6,14),false); // horizontal drift stays blocked
  assert.equal(pickupThrowEligible(-140,-.8,0),true); // larger flick still works
});
test('slow scroll, tap, horizontal gesture and downwards motion never send to PVZ',()=>{
  assert.equal(pickupThrowEligible(-15,-2,0),false); // fast but too little motion
  assert.equal(pickupThrowEligible(-60,-.12,0),false); // slow upward drag
  assert.equal(pickupThrowEligible(-35,-.8,45),false); // horizontal swipe
  assert.equal(pickupThrowEligible(30,-3,0),false); // wrong direction
  assert.equal(pickupThrowEligible(0,0,0),false); // ordinary tap
});
test('page markup has accessible drop fallback, close control, and shared item tap',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
  for(const id of ['pickup-page','dot-pickup','pickup-drop','pickup-gesture','pickup-cancel','pickup-items','pickup-done-items'])
    assert.match(html,new RegExp(`id="${id}"`));
  assert.match(css,/backdrop-filter:blur\(8px\)/);
  assert.match(app,/if\(item\)setDone\(\[item\],!item\.done\)/);
  assert.match(app,/setPickup\(remove\.dataset\.pickupRemove,false\)/);
  assert.match(app,/pickupThrowEligible\(dy,velocityY,dx\)/);
  assert.doesNotMatch(app,/pickupThrowEligible\(dy,dy\/elapsed,targetHit\)/);
  assert.match(app,/confirmPickupGesture\(\); \/\/ Take over the flight without waiting for touchend/);
  assert.match(app,/if\(pickupHold\.thrown\)return/);
});

test('PVZ long press starts sooner and enlarged drop zone works on narrow phones', async()=>{
  const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
  assert.match(app,/const PICKUP_HOLD_MS = 350/);
  assert.match(app,/pickupHold\.timer=setTimeout\(showPickupGesture,PICKUP_HOLD_MS\)/);
  assert.match(css,/\.pickup-drop\{[^}]*width:min\(480px,calc\(100vw - 20px\)\);height:148px/);
  assert.match(css,/\.pickup-gesture-glass\{[^}]*backdrop-filter:blur\(8px\)/);
});

test('PVZ box has an accessible label without swipe help and preserves the short-flick gesture',async()=>{
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  assert.match(html,/id="pickup-drop"[^>]*aria-label="Отправить покупку в ПВЗ"/);
  assert.match(html,/pvz-box-caption"><b>ПВЗ<\/b>/);
  assert.doesNotMatch(html,/Чуть смахни вверх/);
  assert.doesNotMatch(html,/коротко смахните пальцем вверх/); // Removed redundant page-level help in v8.11.
  assert.match(app,/PICKUP_BOX_V2_FLIGHT_MS = 480/);
  assert.match(app,/duration:PICKUP_BOX_V2_FLIGHT_MS/);
  assert.match(app,/lastMoveAt=0;pickupHold.flickStartAt=0;/);
  assert.match(app,/overallVelocityY=pickupHold.flickStartAt/);
  assert.match(app,/Math.min\(segmentVelocityY,overallVelocityY\)/);
  assert.match(app,/firstMoveIsLate/);
  assert.match(app,/!pickupHold.lastMoveWasUnreliable && pickupThrowEligible/);
});

test('PVZ persists before flight and keeps the landed card until the box closes',async()=>{
  const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
  const css=await readFile(new URL('../src/style.css',import.meta.url),'utf8');
  const confirm=app.slice(app.indexOf('function confirmPickupGesture()'),app.indexOf('const containerId of',app.indexOf('function confirmPickupGesture()')));
  assert.ok(confirm.indexOf('setPickup(id,true)')>=0);
  assert.ok(confirm.indexOf('setPickup(id,true)')<confirm.indexOf('floating.animate(['));
  assert.match(confirm,/opacity:\.86/);
  const finish=app.slice(app.indexOf('function finishPickupFlight('),app.indexOf('function confirmPickupGesture()'));
  assert.ok(finish.indexOf("classList.add('landed')")<finish.indexOf("style.opacity='0'"));
  assert.match(finish,/landed[\s\S]*closing[\s\S]*departing/);
  assert.match(css,/pvz-v2-inside-hide\{0%,53%\{opacity:\.87\}/);
  assert.match(css,/\.status-exit-shell>\.status-exit-visual\{\s*background:/);
});
