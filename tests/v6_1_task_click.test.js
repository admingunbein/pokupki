import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const queue = await readFile(new URL('../src/task-status-queue.js', import.meta.url), 'utf8');

test('active tasks page explicitly re-enables taps instead of inheriting pointer-events none', () => {
  assert.match(css, /\.tasks-page\{[^}]*pointer-events:none/);
  assert.match(app, /\$\('tasks-page'\)\.style\.pointerEvents = page === 'tasks' \? 'auto' : 'none';/);
  assert.match(app, /\$\('buy-page'\)\.inert = page !== 'buy';/);
  assert.match(app, /\$\('tasks-page'\)\.inert = page !== 'tasks';/);
});
test('task tap handler still calls setTaskDone and completion remains backed by RPC', () => {
  assert.match(app, /\['vova-tasks','olya-tasks','done-tasks'\]/);
  assert.match(app, /if \(task\) setTaskDone\(task\)/);
  assert.match(app, /db\.rpc\('set_shopping_task_done', args\)/);
  assert.match(queue, /rpc:'set_shopping_task_done'/);
});
