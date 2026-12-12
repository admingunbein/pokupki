import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadIndependentSections } from '../src/startup-data.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => {resolve = ok; reject = fail;});
  return { promise, resolve, reject };
};

test('all independent reads start concurrently and shopping paints before slow optional tables', async () => {
  const shopping = deferred(), categories = deferred(), pickup = deferred(), tasks = deferred();
  const started = [], painted = [];
  const pending = loadIndependentSections([
    ...[
      ['shopping', shopping], ['categories', categories], ['pickup', pickup], ['tasks', tasks],
    ].map(([name, promise]) => ({
      load: () => { started.push(name); return promise.promise; },
      onSuccess: value => painted.push([name, value]),
      onFailure: error => { throw error; },
    })),
  ]);
  assert.deepEqual(started, ['shopping','categories','pickup','tasks']);
  shopping.resolve(['milk']);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(painted, [['shopping',['milk']]], 'shopping must display without awaiting tasks or categories');
  tasks.resolve(['call']); pickup.resolve(['pickup']); categories.resolve(['food']);
  await pending;
  assert.equal(painted.length, 4);
});

test('one optional read failing does not block the rest and leaves caller in control of fallback', async () => {
  const seen = [];
  await loadIndependentSections([
    {load: async()=>{ throw Object.assign(new Error('Unavailable'),{code:'PGRST205'}); },
      onSuccess:()=>assert.fail('wrong success'),onFailure:err=>seen.push(['optional-error',err.code])},
    {load: async()=>['bread'],onSuccess:rows=>seen.push(['shopping',rows]),onFailure:()=>assert.fail('wrong failure')},
  ]);
  assert.deepEqual(seen,[['optional-error','PGRST205'],['shopping',['bread']]]);
});

test('main startup verifies member roster before starting parallel item reads', async () => {
  const source = await readFile(new URL('../src/app.js',import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('async function refresh() {'), source.indexOf('// Unlike refresh(),'));
  const roster = refresh.indexOf("from('shopping_members')");
  const parallel = refresh.indexOf('await loadIndependentSections(');
  assert.ok(roster > 0 && parallel > roster);
  assert.match(refresh,/accountId = user\.id/);
  assert.match(refresh,/shoppingReadRevision === shoppingRevision/);
  assert.match(refresh,/taskReadRevision === taskRevision/);
  assert.match(refresh,/pickupReadRevision === pickupRevision/);
  assert.match(refresh,/renderShopping\(\);[\s\S]*renderPickup\(\);/);
  assert.doesNotMatch(refresh.slice(refresh.indexOf('finally {')), /render\(\);/, 'no all-page repaint at the end');
});

test('offline cache-first shell and session protection remain present after fast-start change', async () => {
  const source = await readFile(new URL('../src/app.js',import.meta.url), 'utf8');
  const sw = await readFile(new URL('../public/sw.js',import.meta.url),'utf8');
  assert.match(source, /const cached = user \? loadSnapshot\(user\.id\) : null/);
  assert.match(source, /authRecovery\.restore\(\)/);
  assert.match(source, /cachedSignedInUser\(\)/);
  assert.match(sw, /Cache FIRST/);
  assert.match(sw, /const cached = await cache\.match\(HOME\)/);
});

test('visual row comparison ignores server-only version increments', async () => {
  const { sameVisibleRows, sameIdSet } = await import('../src/startup-data.js');
  const keys=['id','title','done'];
  const older=[{id:'one',title:'Bread',done:false,version:1}];
  assert.ok(sameVisibleRows(older,[{...older[0],version:5}],keys));
  assert.ok(!sameVisibleRows(older,[{...older[0],done:true}],keys));
  assert.ok(!sameVisibleRows(older,[...older,{id:'two',title:'Milk',done:false}],keys));
  assert.ok(sameIdSet(new Set(['a','b']),new Set(['b','a'])));
  assert.ok(!sameIdSet(new Set(['a','b']),new Set(['a','c'])));
});
