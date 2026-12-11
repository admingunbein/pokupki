import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { advanceCompletedPurchaseCount, readCompletedPurchaseCount, CELEBRATION_INTERVAL } from '../src/celebration-progress.js';

const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const style = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

test('fifth, tenth and later checked products trigger a celebration exactly once per crossed threshold', () => {
  assert.equal(CELEBRATION_INTERVAL, 5);
  for (let n = 0; n < 20; n++) {
    const result = advanceCompletedPurchaseCount(n, 1);
    assert.equal(result.total, n + 1);
    assert.equal(result.celebrate, (n + 1) % 5 === 0, `completed ${n + 1}`);
  }
});
test('a batch can cross a fifth-item boundary once, without several simultaneous overlays', () => {
  assert.deepEqual(advanceCompletedPurchaseCount(3, 3), { total:6, celebrate:true });
  assert.deepEqual(advanceCompletedPurchaseCount(1, 2), { total:3, celebrate:false });
  assert.deepEqual(advanceCompletedPurchaseCount(4, 11), { total:15, celebrate:true });
  assert.deepEqual(advanceCompletedPurchaseCount(14, 0), { total:14, celebrate:false });
});
test('storage counter is robust to missing, malformed or negative data', () => {
  for (const raw of [null,undefined,'','NaN','-1','1.2','Infinity','9007199254740992']) {
    assert.equal(readCompletedPurchaseCount(raw), 0);
  }
  assert.equal(readCompletedPurchaseCount('24'),24);
  assert.deepEqual(advanceCompletedPurchaseCount(4,-1),{total:4,celebrate:false});
});
test('celebration is triggered only after successfully enqueuing a local checked purchase', () => {
  const start = app.indexOf('function setDone(rows, done)');
  const end = app.indexOf('function setTaskDone', start);
  const handler = app.slice(start,end);
  assert.match(handler,/checkboxQueue\.enqueue\(args\)/);
  assert.match(handler,/else if \(done\)\s*\{[^}]*noteCheckedPurchases\(rows\.filter\(row => !row\.done\)\.length\)/s);
  assert.doesNotMatch(handler,/await\s+db\.rpc/);
  const queueChange = app.slice(app.indexOf('onChange:(entry, phase)'),app.indexOf('onCommit:args'));
  assert.doesNotMatch(queueChange,/noteCheckedPurchases/);
});
test('counter is isolated per account and list, persistent after restart', () => {
  assert.match(app,/pokupki-celebration-v1:\$\{url\}:\$\{member\.list_id\}:\$\{user\.id\}/);
  assert.match(app,/localStorage\.getItem\(storageKey\)/);
  assert.match(app,/localStorage\.setItem\(storageKey, String\(result\.total\)\)/);
  assert.match(app,/stopPurchaseCelebration\(\);\s*celebrationFallbackCount = 0;\s*clearPrivateSticker\(user\?\.id\);\s*generation\+\+/);
});
test('decorative overlay does not block iPhone gestures or shopping UI', () => {
  assert.match(html,/id="purchase-celebration"[^>]*hidden aria-hidden="true"/);
  assert.match(html,/id="celebration-hearts"/);
  assert.match(style,/\.purchase-celebration\s*\{[^}]*pointer-events:none/);
  assert.match(style,/\.purchase-celebration,\.purchase-celebration \*\{pointer-events:none!important\}/);
  assert.match(style,/olya-celebrate 4\.8s/);
  assert.match(app,/setTimeout\(stopPurchaseCelebration, 4900\)/);
  assert.match(app,/for \(let i = 0; i < 50; i\+\+\)/);
});
test('private sticker is fetched after sign-in and never preloaded in the public shell', () => {
  assert.match(app,/db\.storage\.from\('shopping-stickers'\)\.download\('olya-sticker\.webp'/);
  assert.match(app,/restorePrivateSticker\(\)/);
  assert.match(app,/clearPrivateSticker\(user\.id\)/);
  assert.doesNotMatch(html,/olya-sticker\.webp/);
  assert.doesNotMatch(sw,/olya-sticker\.webp/);
});
