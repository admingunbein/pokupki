import test from 'node:test';
import assert from 'node:assert/strict';
import { getSwipeProgress, getPageOpacities, getPageOffsets, swipeShouldSwitch, pageAfterSwipe, preferredTaskOwner } from '../src/swipe-pages.js';
import { readFile } from 'node:fs/promises';

test('swipe opacity and horizontal translation follow the finger without hard page seam', () => {
  assert.equal(getSwipeProgress('buy', 0, 360), 0);
  assert.equal(getSwipeProgress('buy', -180, 360), 0.5);
  assert.equal(getSwipeProgress('buy', -360, 360), 1);
  assert.equal(getSwipeProgress('tasks', 0, 360), 1);
  assert.equal(getSwipeProgress('tasks', 180, 360), 0.5);
  assert.equal(getSwipeProgress('tasks', 360, 360), 0);
  assert.equal(getSwipeProgress('buy', 100, 360), 0);
  assert.equal(getSwipeProgress('tasks', -100, 360), 1 + 100 / 360);
  assert.equal(getSwipeProgress('pickup', 0, 360), 2);
  assert.equal(getSwipeProgress('pickup', 180, 360), 1.5);
});
test('fade-through has no hard seam and avoids full-strength doubled headings', () => {
  assert.deepEqual(getPageOpacities(0),{buy:1,tasks:0,pickup:0});
  assert.deepEqual(getPageOpacities(1),{buy:0,tasks:1,pickup:0});
  const midway = getPageOpacities(.5);
  assert.ok(midway.buy > 0 && midway.buy < .3);
  assert.ok(midway.tasks > 0 && midway.tasks < .3);
});
test('swipe selection follows direction and original thresholds', () => {
  assert.equal(swipeShouldSwitch('buy',-75,360,600),true);
  assert.equal(swipeShouldSwitch('buy',75,360,100),false);
  assert.equal(swipeShouldSwitch('tasks',75,360,600),true);
  assert.equal(swipeShouldSwitch('tasks',-75,360,100),true);
  assert.equal(swipeShouldSwitch('pickup',-75,360,100),false);
  assert.equal(pageAfterSwipe('tasks',-75,360,100),'pickup');
  assert.equal(pageAfterSwipe('pickup',75,360,100),'tasks');
  assert.equal(swipeShouldSwitch('buy',-20,360,800),false);
  assert.equal(swipeShouldSwitch('buy',-52,360,150),true);
});
test('task ordering is derived from the signed-in member, not the author', () => {
  assert.equal(preferredTaskOwner('Оля'), 'Оля');
  assert.equal(preferredTaskOwner('Вова'), 'Вова');
  assert.equal(preferredTaskOwner(' оЛя '), 'Оля');
  assert.equal(preferredTaskOwner('Ирина'), null);
  assert.equal(preferredTaskOwner(undefined), null);
});
test('interface crossfades overlapping pages and orders the actual person blocks', async () => {
  const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(css, /\.swipe-page\{position:absolute/);
  assert.match(css, /transition:opacity/);
  assert.match(app, /moveAndFadePages\(getSwipeProgress\(/);
  assert.deepEqual(getPageOffsets(.5,400), { buy:-96, tasks:96, pickup:288 });
  assert.match(app, /first\.nextElementSibling !== second/);
  assert.match(app, /first\.parentElement\.insertBefore\(first, second\)/);
  assert.match(app, /showOwnTasksFirst\(\)/);
  assert.match(app, /translate3d\(/);
});
