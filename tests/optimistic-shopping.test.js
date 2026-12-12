import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyShoppingStatus } from '../src/shopping-optimistic.js';

const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const queueSource = await readFile(new URL('../src/shopping-status-queue.js', import.meta.url), 'utf8');
const original = [
  { id:'one', title:'Хлеб', category_id:null, done:false, done_by:null, version:3 },
  { id:'two', title:'Молоко', category_id:'trip', done:false, done_by:null, version:7 },
];

test('optimistic completion moves only the selected product without mutating server data', () => {
  const projected = applyShoppingStatus(original, [{id:'one',version:3}], true, 'vova');
  assert.equal(projected[0].done, true);
  assert.equal(projected[0].done_by, 'vova');
  assert.equal(projected[0].version, 3);
  assert.strictEqual(projected[1], original[1]);
  assert.equal(original[0].done, false);
});

test('optimistic restore returns a completed product to active purchases', () => {
  const already = [{...original[0], done:true, done_by:'olya'}];
  const projected = applyShoppingStatus(already, [{id:'one',version:3}], false, 'vova');
  assert.equal(projected[0].done, false);
  assert.equal(projected[0].done_by, null);
});

test('confirmed RPC advances version at most once and respects newer realtime snapshot', () => {
  const changes = [{id:'one',version:3}];
  assert.equal(applyShoppingStatus(original, changes, true, 'vova', true)[0].version, 4);
  const newer = [{...original[0],version:5}];
  assert.equal(applyShoppingStatus(newer, changes, true, 'vova', true)[0].version, 5);
});

test('unrelated category rows remain identical', () => {
  const projected = applyShoppingStatus(original, [{id:'one',version:3}], true, 'vova');
  assert.deepEqual(projected[1], original[1]);
});

test('app queues checkbox changes before network, and moves just one row immediately', () => {
  const start = source.indexOf('function setDone(rows, done)');
  const end = source.indexOf('function setTaskDone', start);
  const handler = source.slice(start,end);
  assert.match(handler,/checkboxQueue.enqueue\(args, items\)/);
  assert.doesNotMatch(handler,/await\s+sendPending/);
  assert.match(source,/function paintCheckboxImmediately\(id\)/);
  assert.match(source,/onChange:\(entry, phase\) =>/);
});

test('server acknowledgement and failed requests are managed by persistent UUID queue', () => {
  const moduleSource = queueSource;
  assert.match(moduleSource,/onCommit\(entry.args\)/);
  assert.match(moduleSource,/entries.shift\(\)/);
  assert.match(moduleSource,/persist\(\)/);
  assert.match(moduleSource,/onChange\(entry,'rollback'\)/);
  assert.match(moduleSource,/onProblem\('Изменение сохранено на iPhone/);
});

test('authorization, categories and push code are still present', () => {
  for (const identifier of ['createSessionRecovery', 'enableShoppingPush', 'disableShoppingPush', 'category-strip', 'shopping_categories']) {
    assert.ok(source.includes(identifier), identifier);
  }
});
