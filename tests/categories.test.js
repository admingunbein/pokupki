import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCategoryName, escapeHtml } from '../src/domain.js';
import { visibleShoppingItems } from '../src/category-view.js';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const sql = await readFile(new URL('../supabase/003_categories.sql', import.meta.url), 'utf8');
const baseSql = await readFile(new URL('../supabase/001_schema.sql', import.meta.url), 'utf8');
const push = await readFile(new URL('../src/shopping-push-client.js', import.meta.url), 'utf8');

 test('category name normalization, reserved default and malformed names', () => {
  assert.equal(parseCategoryName('  В дорогу  2027  '),'В дорогу 2027');
  for(const item of ['', ' \n ', 'Общие', 'ОБЩИЕ', 'Все', 'ВСЕ', 'x'.repeat(37)]) assert.throws(() => parseCategoryName(item));
  assert.equal(escapeHtml('<svg>'), '&lt;svg&gt;');
});
test('approved layout has a single-row horizontal scroll rail with add button', () => {
  for(const id of ['category-strip','category-add','category-label','category-dialog','category-form','category-name','categories-error']) assert.match(html,new RegExp(`id="${id}"`));
  assert.match(css,/\.category-strip\{[^}]*flex-wrap:nowrap/);
  assert.match(css,/\.category-strip\{[^}]*overflow-x:auto/);
  assert.match(css,/\.category-chip,\.category-add\{[^}]*flex:0 0 auto/);
  assert.ok(html.indexOf('id="category-add"') > html.indexOf('</div><button id="category-add"')); // + is a sibling, not inside rail
  assert.match(css,/\.category-strip\{flex:1 1 0;min-width:0/);
  assert.match(css,/\.category-strip\{[^}]*touch-action:pan-x/);
  assert.match(app,/event\.target\.closest\('\.category-controls'\)/);
  assert.match(app,/event\.target\.closest\('input,textarea,select,summary,\.category-controls'\)/);
});
test('category filter applies to both done and active purchases, not tasks', () => {
  assert.match(app,/const visibleItems = selectedCategoryItems\(\)/);
  const rows = [
    {id:'a',category_id:null,done:false},
    {id:'b',category_id:'trip',done:true},
  ];
  assert.deepEqual(visibleShoppingItems(rows,'general'),[rows[0]]);
  assert.deepEqual(visibleShoppingItems(rows,'trip'),[rows[1]]);
  assert.deepEqual(visibleShoppingItems(rows,'all'),rows);
  assert.match(app,/set_shopping_task_done/);
  assert.match(app,/add_shopping_items_to_category/);
});
test('v4 migration preserves old original RPC, original categories and existing push', () => {
  assert.match(sql,/alter table public\.shopping_items add column if not exists category_id uuid/);
  assert.match(sql,/create table if not exists public\.shopping_categories/);
  assert.match(sql,/create policy categories_read/);
  assert.match(sql,/p_category_id uuid/);
  assert.match(sql,/list_id=v_list/);
  assert.match(sql,/values \('Олины', 10\), \('Поездка', 20\)/);
  assert.doesNotMatch(sql,/create or replace function public\.add_shopping_items\(/);
  assert.match(baseSql,/create function public\.add_shopping_items\(/);
  assert.match(push,/enableShoppingPush/);
});
