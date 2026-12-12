import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getPageOffsets, getPageOpacities, getSwipeProgress, swipeShouldSwitch } from '../src/swipe-pages.js';
const html = await readFile(new URL('../index.html', import.meta.url),'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url),'utf8');
const app = await readFile(new URL('../src/app.js', import.meta.url),'utf8');
const sql = await readFile(new URL('../supabase/004_delete.sql', import.meta.url),'utf8');

test('visual dots are 7 px, while interactive button remains larger and transparent even when active', () => {
  assert.match(css,/#shopping \.page-dot,#shopping \.page-dot\.active\{[^}]*background:transparent/);
  assert.match(css,/#shopping \.page-dot::after\{width:7px;height:7px/);
});
test('category strip scrolls independently; plus button lives outside and cannot scroll away', () => {
  const railStart = html.indexOf('<div id="category-strip"');
  const railEnd = html.indexOf('</div>', railStart);
  const plus = html.indexOf('id="category-add"');
  assert.ok(railStart >= 0 && railEnd > railStart && plus > railEnd);
  assert.match(css,/\.category-strip\{flex:1 1 0;min-width:0/);
  assert.match(app,/event\.target\.closest\('\.category-controls'\)/);
});
test('crossfaded pages move horizontally with the finger', () => {
  assert.deepEqual(getPageOffsets(0,400), { buy:0, tasks:192, pickup:384 });
  assert.deepEqual(getPageOffsets(1,400), { buy:-192, tasks:0, pickup:192 });
  assert.deepEqual(getPageOffsets(.5,400), { buy:-96, tasks:96, pickup:288 });
  assert.deepEqual(getPageOpacities(0), {buy:1,tasks:0,pickup:0});
  assert.deepEqual(getPageOpacities(1), {buy:0,tasks:1,pickup:0});
  assert.ok(getPageOpacities(.5).buy < 1 && getPageOpacities(.5).tasks > 0);
  assert.equal(getSwipeProgress('buy',-200,400),.5);
  assert.ok(swipeShouldSwitch('buy', -110,400,700));
  assert.match(app,/el\.style\.transform = `translate3d\(\$\{offsets\[page\]\}px,0,0\)`/);
});
test('selected named category may be removed; general is protected and products are preserved', () => {
  assert.match(app,/!mayDeleteCategory\(selectedCategory\)/);
  assert.match(html,/id="category-delete"/);
  assert.match(sql,/delete from public\.shopping_categories where id=p_category_id and list_id=v_list/);
  assert.match(sql,/ON DELETE SET NULL/);
  assert.doesNotMatch(sql,/truncate\s+table/i);
});
test('completed items may be deleted one-by-one or together with confirmation', () => {
  for (const id of ['delete-done-all','delete-done-dialog','confirm-delete-done','cancel-delete-done']) {
    assert.match(html,new RegExp(`id="${id}"`));
  }
  assert.match(app,/class=\\?"delete-done-item/);
  assert.match(app,/createShoppingDeleteQueue/);
  assert.match(app,/deleteQueue\?\.enqueue\(remote\)/);
  assert.match(sql,/i\.done = true/);
  assert.match(sql,/i\.version=c\.version/);
});
test('existing auth, tasks and push handlers are retained', () => {
  assert.match(app,/persistSession: true, autoRefreshToken: true/);
  assert.match(app,/push-enable/);
  assert.match(app,/shopping_tasks/);
  assert.match(app,/add_shopping_items_to_category/);
});
