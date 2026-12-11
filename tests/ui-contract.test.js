import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
const html = await readFile(new URL('../index.html', import.meta.url),'utf8');
const source = await readFile(new URL('../src/app.js', import.meta.url),'utf8');
const originalSw = await readFile(new URL('../public/sw.js', import.meta.url),'utf8');

test('three pages with distinct titles are swipeable', () => {
  for (const id of ['pages-viewport','pages-track','buy-page','tasks-page','count','task-count']) assert.match(html,new RegExp(`id="${id}"`));
  assert.match(source,/touchstart/); assert.match(source,/touchmove/); assert.match(source,/pageAfterSwipe\(activePage/); assert.match(html,/id="pickup-page"/);
});
test('refresh button and always-on success status are removed', () => {
  assert.doesNotMatch(html,/id="refresh"/);
  assert.doesNotMatch(source,/синхронизация подключена|проверяем каждые 30 секунд/);
  assert.match(source,/status'\)\.hidden = !message/);
  assert.match(source,/pull\.distance>=92/);
});
test('account greeting removed; notification panel moved to setup/help near installation', () => {
  assert.doesNotMatch(html,/id="greeting"|Вы вошли как/);
  assert.ok(html.indexOf('id="help-area"') < html.indexOf('<summary>Уведомления</summary>'));
  assert.ok(html.indexOf('id="help-area"') > html.indexOf('id="category-dialog"')); 
  assert.match(originalSw,/importScripts\('\.\/push-sw-events\.js'\)/);
});
test('task assignment and separate lists for Vova and Olya', () => {
  for(const id of ['vova-tasks','olya-tasks','task-assignee','add-task','done-tasks']) assert.match(html,new RegExp(`id="${id}"`));
  assert.match(source,/add_shopping_tasks/); assert.match(source,/set_shopping_task_done/);
});
