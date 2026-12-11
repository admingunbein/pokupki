import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_CATEGORY, GENERAL_CATEGORY, categoryTheme, categoryCss, categoryName,
  visibleShoppingItems, targetCategoryForAdd, mayDeleteCategory,
} from '../src/category-view.js';
import { parseCategoryName } from '../src/domain.js';
import { applyShoppingStatus } from '../src/shopping-optimistic.js';

const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const sql = await readFile(new URL('../supabase/005_category_colors.sql', import.meta.url), 'utf8');
const categories = [
  { id:'oly', name:'Олины', color_slot:1 },
  { id:'trip', name:'Поездка', color_slot:2 },
  { id:'garden', name:'Дача', color_slot:3 },
];
const items = [
  { id:'a',title:'Хлеб',category_id:null,done:false,version:1 },
  { id:'b',title:'Плед',category_id:'oly',done:false,version:2 },
  { id:'c',title:'Зонт',category_id:'trip',done:true,version:3 },
  { id:'d',title:'Шланг',category_id:'garden',done:false,version:1 },
];

test('aggregate Все contains each item once across active and completed states', () => {
  assert.equal(ALL_CATEGORY,'all');
  assert.equal(GENERAL_CATEGORY,'general');
  assert.deepEqual(visibleShoppingItems(items,ALL_CATEGORY).map(x=>x.id),['a','b','c','d']);
  assert.deepEqual(visibleShoppingItems(items,GENERAL_CATEGORY).map(x=>x.id),['a']);
  assert.deepEqual(visibleShoppingItems(items,'trip').map(x=>x.id),['c']);
  assert.equal(visibleShoppingItems(items,ALL_CATEGORY).filter(x=>x.done).length,1);
});
test('marking done from Все preserves the source category and supports immediate visual feedback', () => {
  const projected = applyShoppingStatus(visibleShoppingItems(items,'all'), [{id:'b',version:2}], true, 'vova');
  assert.equal(projected.find(x=>x.id==='b').done,true);
  assert.equal(projected.find(x=>x.id==='b').category_id,'oly');
  assert.equal(projected.find(x=>x.id==='a').done,false);
});
test('palette matches a category chip and list row; named categories are distinct', () => {
  const base = categoryTheme('general',categories);
  const first = categoryTheme('oly',categories);
  const second = categoryTheme('trip',categories);
  const third = categoryTheme('garden',categories);
  assert.equal(categoryTheme(null,categories),base);
  assert.notEqual(first.bg,second.bg);
  assert.notEqual(first.bg,third.bg);
  assert.notEqual(second.bg,third.bg);
  assert.notEqual(first.bg,base.bg);
  assert.deepEqual(categoryTheme('oly',[...categories].reverse()),first);
  assert.match(categoryCss(first), new RegExp(first.bg, 'i'));
  assert.equal(categoryTheme('all',categories).bg,'#eff2f7');
  assert.equal(categoryName('oly',categories),'Олины');
  assert.equal(categoryName(null,categories),'Общие');
});
test('colors continue for more categories with no finite palette limit', () => {
  const beyond = categoryTheme('special',[{id:'special',color_slot:50}]);
  assert.match(beyond.bg,/^hsl\(/);
  assert.deepEqual(categoryTheme('special',[{id:'special',color_slot:50}]),beyond);
  const fallback = categoryTheme('old',[{id:'old'}]);
  assert.ok(fallback.bg);
});
test('Все is read-only as a category but adding still explicitly targets Общие', () => {
  assert.equal(targetCategoryForAdd('all'),'general');
  assert.equal(targetCategoryForAdd('general'),'general');
  assert.equal(targetCategoryForAdd('oly'),'oly');
  assert.equal(mayDeleteCategory('all'),false);
  assert.equal(mayDeleteCategory('general'),false);
  assert.equal(mayDeleteCategory('oly'),true);
  for(const name of ['Все','ВСЕ','Общие']) assert.throws(()=>parseCategoryName(name));
});
test('aggregate chip comes first; category + is fixed outside scrolling rail', () => {
  assert.ok(html.indexOf('data-category="all"') < html.indexOf('data-category="general"'));
  assert.match(app,/\{ id: ALL_CATEGORY, name: 'Все' \}/);
  assert.match(app,/categoryTheme\(category.id, categories\)/);
  assert.match(app,/categoryCss\(theme\)/);
  assert.match(app,/categoryTheme\(item.category_id, categories\)/);
  assert.match(app,/item-category-label/);
  assert.match(css,/#shopping \.category-chip.active\{[^}]*--category-bg/s);
  assert.match(css,/#shopping \.buy-page \.item,/);
  assert.match(app,/\$\('delete-done-all'\)\.hidden = selectedCategory === ALL_CATEGORY/);
});
test('SQL adds only category color metadata and retains existing request contract', () => {
  assert.match(sql,/add column if not exists color_slot integer/);
  assert.match(sql,/where c\.color_slot is null/);
  assert.match(sql,/create unique index if not exists shopping_categories_list_color_slot_idx/);
  assert.match(sql,/pg_advisory_xact_lock/);
  assert.match(sql,/create or replace function public\.create_shopping_category\(/);
  assert.match(sql,/lower\(v_name\) in \('общие', 'все'\)/);
  assert.doesNotMatch(sql,/(drop|truncate)\s+table|delete\s+from\s+public\.shopping_items/i);
  assert.doesNotMatch(sql,/create or replace function public\.add_shopping_items\(/);
  assert.doesNotMatch(sql,/shopping_push|push_subscriptions|shopping_tasks/i);
});
