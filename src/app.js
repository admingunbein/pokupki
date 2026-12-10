import { enableShoppingPush, disableShoppingPush, pushSupportStatus } from './shopping-push-client.js';
import { createClient } from '@supabase/supabase-js';
import { parseItems, escapeHtml as esc, makeStatusPayload } from './domain.js';
import { configError } from './config.js';
import { createSessionRecovery } from './session-recovery.js';
import './style.css';

const $ = id => document.getElementById(id);
const url = import.meta.env.VITE_SUPABASE_URL || '';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
const configured = !configError(url, key) && !url.includes('YOUR_PROJECT');
// NEVER change this key: previously signed-in iPhones use it.
const authStorageKey = configured ? `pokupki-auth:${new URL(import.meta.env.BASE_URL, location.origin).pathname}:${new URL(url).hostname}` : '';
const db = configured ? createClient(url, key, {
  auth: { storageKey: authStorageKey, persistSession: true, autoRefreshToken: true },
  global: { fetch: async (input, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try { return await fetch(input, { ...init, signal: init.signal || controller.signal }); }
    finally { clearTimeout(timer); }
  } }
}) : null;

let user = null, member = null, members = [], items = [], tasks = [];
let channel = null, taskChannel = null;
let busy = false, loading = false, fresh = false, tasksFresh = false, realtime = false, selection = false;
let tasksError = '', selected = new Set(), pending = null, generation = 0, refreshQueued = false;
let authPhase = 'restoring', authRecovery = null;
let activePage = 'buy';

function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
function isTaskPending() { return Boolean(pending && ['add_shopping_tasks','set_shopping_task_done'].includes(pending.rpc)); }
function isBuyPending() { return Boolean(pending && !isTaskPending()); }
function memberId(name) { return members.find(m => m.display_name?.toLowerCase() === name.toLowerCase())?.user_id || ''; }
function author(id) { return members.find(m => m.user_id === id)?.display_name || 'Участник'; }

function status() {
  const offline = !navigator.onLine;
  // Healthy connectivity, background polling, and ordinary loading NEVER show a banner.
  const message = !configured ? 'Нужна первоначальная настройка.'
    : offline && user ? 'Нет сети. Изменения сейчас недоступны.'
    : !user ? ''
    : !fresh && !loading ? 'Не удалось подключиться к списку покупок. Потяните экран вниз для повтора.'
    : '';
  $('status').textContent = message;
  $('status').hidden = !message;
  $('status').dataset.state = message ? 'offline' : '';
  const buyLocked = !user || !member || busy || !fresh || offline;
  const taskLocked = !user || !member || busy || !tasksFresh || offline;
  $('add').disabled = buyLocked || (Boolean(pending) && isTaskPending());
  $('add').textContent = busy ? 'Сохраняем…' : isBuyPending() ? 'Повторить отправку' : '＋ Добавить';
  $('new-items').readOnly = busy || Boolean(pending);
  $('new-items').required = !isBuyPending();
  $('add-task').disabled = taskLocked || (Boolean(pending) && isBuyPending());
  $('add-task').textContent = busy ? 'Сохраняем…' : isTaskPending() ? 'Повторить отправку' : '＋ Добавить';
  $('new-tasks').readOnly = busy || Boolean(pending);
  $('new-tasks').required = !isTaskPending();
  $('task-assignee').disabled = taskLocked || Boolean(pending);
  $('logout').disabled = busy;
  $('batch-done').disabled = buyLocked || !selected.size || selected.size > 50 || Boolean(pending);
  $('select-mode').disabled = buyLocked || Boolean(pending);
  document.querySelectorAll('.buy-item').forEach(el => { el.disabled = buyLocked || Boolean(pending); });
  document.querySelectorAll('.task-item').forEach(el => { el.disabled = taskLocked || Boolean(pending); });
  $('push-enable').disabled = !user || busy || !pushSupportStatus().available;
  $('push-disable').disabled = !user || busy || !pushSupportStatus().available;
}
function itemMarkup(item) {
  return `<button type="button" class="item buy-item ${item.done ? 'done' : ''} ${selected.has(item.id) ? 'selected' : ''}" data-id="${esc(item.id)}" aria-label="${esc((selection && !item.done ? 'Выбрать: ' : item.done ? 'Вернуть: ' : 'Куплено: ') + item.title)}" aria-pressed="${selection && !item.done ? selected.has(item.id) : item.done}"><span class="check" aria-hidden="true">${item.done || selected.has(item.id) ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(item.title)}</span><span class="item-author">Добавил${author(item.created_by) === 'Оля' ? 'а' : ''}: ${esc(author(item.created_by))}${item.done ? ' · куплено: ' + esc(author(item.done_by)) : ''}</span></span></button>`;
}
function taskMarkup(task) {
  return `<button type="button" class="item task-item ${task.done ? 'done' : ''}" data-task-id="${esc(task.id)}" aria-label="${esc((task.done ? 'Вернуть задачу: ' : 'Выполнено: ') + task.title)}" aria-pressed="${task.done}"><span class="check" aria-hidden="true">${task.done ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(task.title)}</span><span class="item-author">Добавил${author(task.created_by) === 'Оля' ? 'а' : ''}: ${esc(author(task.created_by))}${task.done ? ' · выполнил' + (author(task.done_by) === 'Оля' ? 'а' : '') + ': ' + esc(author(task.done_by)) : ''}</span></span></button>`;
}
function fillAssignees() {
  const control = $('task-assignee');
  const old = control.value;
  const choices = members.filter(m => ['вова','оля'].includes(m.display_name?.toLowerCase()));
  control.innerHTML = choices.map(m => `<option value="${esc(m.user_id)}">${esc(m.display_name)}</option>`).join('');
  control.value = choices.some(m => m.user_id === old) ? old : member?.user_id || choices[0]?.user_id || '';
}
function render() {
  const active = items.filter(i => !i.done), done = items.filter(i => i.done);
  selected = new Set([...selected].filter(id => active.some(i => i.id === id)));
  $('count').textContent = active.length;
  $('done-count').textContent = done.length;
  $('items').innerHTML = !member ? '<div class="loading">Проверяем доступ…</div>' : active.length
    ? active.map(itemMarkup).join('')
    : '<div class="empty"><strong>Всё под рукой</strong><p>Добавьте то, что нужно купить.</p></div>';
  $('done-items').innerHTML = done.map(itemMarkup).join('');
  $('completed').hidden = !done.length;
  $('batch-bar').hidden = !selection;
  $('select-mode').textContent = selection ? 'Отменить выбор' : 'Вычеркнуть несколько';
  $('selected-count').textContent = selected.size ? `Выбрано: ${selected.size} из 50` : 'Выберите товары';

  const remaining = tasks.filter(t => !t.done), finished = tasks.filter(t => t.done);
  $('task-count').textContent = remaining.length;
  $('task-done-count').textContent = finished.length;
  for (const [name, id] of [['Вова','vova'],['Оля','olya']]) {
    const assigned = remaining.filter(t => t.assigned_to === memberId(name));
    $(`${id}-task-count`).textContent = assigned.length;
    $(`${id}-tasks`).innerHTML = assigned.length ? assigned.map(taskMarkup).join('')
      : `<div class="empty task-empty">Для ${name === 'Вова' ? 'Вовы' : 'Оли'} задач пока нет.</div>`;
  }
  $('done-tasks').innerHTML = finished.map(taskMarkup).join('');
  $('tasks-completed').hidden = !finished.length;
  $('tasks-error').textContent = tasksError;
  $('tasks-error').hidden = !tasksError;
  status();
  schedulePageHeight();
}

const pendingKey = () => `pokupki-pending:${url}:${user?.id}`;
const acceptedRpcs = new Set(['add_shopping_items','set_shopping_done','add_shopping_tasks','set_shopping_task_done']);
function savePending(value) {
  pending = value;
  try { if (value) sessionStorage.setItem(pendingKey(), JSON.stringify(value)); else sessionStorage.removeItem(pendingKey()); }
  catch { /* Retry remains available while this window is open. */ }
}
function restorePending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey()) || 'null');
    if (value && acceptedRpcs.has(value.rpc) && value.args?.p_request_id) {
      pending = value;
      if (value.rpc === 'add_shopping_items') $('new-items').value = value.args.p_titles.join('\n');
      if (value.rpc === 'add_shopping_tasks') {
        $('new-tasks').value = value.args.p_titles.join('\n');
        activatePage('tasks');
      }
      notice('Предыдущая отправка не подтверждена. Нажмите «Повторить отправку»: второй запрос не создаст дубликаты.');
    }
  } catch { /* Ignore invalid local state. */ }
}
async function pagedRead(table, listId) {
  let rows = [], offset = 0;
  while (true) {
    const { data, error } = await db.from(table).select('*').eq('list_id', listId)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 499);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) break;
    offset += 500;
  }
  return rows;
}
async function refresh() {
  if (!user || !navigator.onLine) { status(); return; }
  if (loading) { refreshQueued = true; return; }
  loading = true; const epoch = generation; status();
  try {
    const { data: roster, error: rosterError } = await db.from('shopping_members').select('*');
    if (rosterError) throw rosterError;
    if (epoch !== generation) return;
    const own = roster.find(m => m.user_id === user.id);
    if (!own) { member = null; items = []; tasks = []; throw new Error('NO_ACCESS'); }
    const rows = await pagedRead('shopping_items', own.list_id);
    if (epoch !== generation) return;
    const wasDifferent = member?.list_id !== own.list_id;
    members = roster; member = own; items = rows; fresh = true;
    if (wasDifferent) fillAssignees();
    if (pending?.rpc === 'add_shopping_tasks') $('task-assignee').value = pending.args.p_assignee;
    if (!pending) notice();
    if (!channel) subscribe(own.list_id);

    // New tasks live in a SEPARATE table. A missing migration or task-only error
    // must not break shopping list, existing pushes, or auth.
    try {
      const taskRows = await pagedRead('shopping_tasks', own.list_id);
      if (epoch !== generation) return;
      tasks = taskRows; tasksFresh = true; tasksError = '';
      if (!taskChannel) subscribeTasks(own.list_id);
    } catch (error) {
      if (epoch !== generation) return;
      tasksFresh = false;
      tasksError = error.code === '42P01' || error.code === 'PGRST205' || /shopping_tasks/.test(error.message || '')
        ? 'Для списка дел ещё нужно применить supabase/002_tasks.sql в SQL Editor. Покупки продолжают работать.'
        : 'Не удалось загрузить дела. Проверьте подключение и потяните вниз для повторной попытки.';
    }
  } catch (error) {
    if (epoch !== generation) return;
    fresh = false; tasksFresh = false;
    notice(error.message === 'NO_ACCESS'
      ? 'Этот аккаунт ещё не подключён к общему списку.'
      : 'Не удалось получить свежий список. Проверьте интернет или состояние базы в Supabase, затем потяните экран вниз.');
  } finally {
    if (epoch === generation) {
      loading = false; render();
      if (refreshQueued) { refreshQueued = false; setTimeout(refresh, 300); }
    }
  }
}
function subscribe(listId) {
  const epoch = generation;
  channel = db.channel(`shopping:${listId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_items', filter:`list_id=eq.${listId}` }, () => refresh())
    .subscribe(state => {
      if (epoch !== generation) return;
      realtime = state === 'SUBSCRIBED';
      if (realtime) refresh();
    });
}
function subscribeTasks(listId) {
  const epoch = generation;
  taskChannel = db.channel(`tasks:${listId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_tasks', filter:`list_id=eq.${listId}` }, () => refresh())
    .subscribe(state => { if (epoch === generation && state === 'SUBSCRIBED') refresh(); });
}
async function sendPending() {
  if (!pending || busy || !fresh || !navigator.onLine || (isTaskPending() && !tasksFresh)) return;
  busy = true; status(); notice();
  const request = pending, isTask = isTaskPending();
  try {
    const { error } = await db.rpc(request.rpc, request.args);
    if (error) throw error;
    savePending(null);
    if (request.rpc === 'add_shopping_items') $('new-items').value = '';
    if (request.rpc === 'add_shopping_tasks') $('new-tasks').value = '';
    if (!isTask) { selection = false; selected.clear(); }
    await refresh();
    // No noisy success banner on every change.
  } catch (error) {
    if (error.message?.includes('STALE_ITEMS') || error.message?.includes('STALE_TASK') || error.code === '40001') {
      savePending(null);
      if (!isTask) { selected.clear(); selection = false; }
      await refresh();
      notice('Пункт уже изменился на другом устройстве. Проверьте обновлённый список и повторите действие.');
    } else if (['22023','42501','22P02'].includes(error.code)) {
      savePending(null);
      await refresh();
      notice('Изменение отклонено сервером. Проверьте доступ и актуальность списка.');
    } else if (isTask && (error.code === '42883' || error.code === 'PGRST202')) {
      savePending(null); tasksFresh = false;
      tasksError = 'Нужно применить supabase/002_tasks.sql в Supabase SQL Editor.';
    } else {
      notice('Сервер не подтвердил отправку. Нажмите «Повторить отправку». Если запрос уже дошёл, второй раз он не выполнится.');
    }
  } finally { busy = false; render(); }
}
async function setDone(rows, done) {
  if (busy || pending || !fresh || !navigator.onLine) return;
  if (!rows.length || rows.length > 50) { notice('Выберите от 1 до 50 товаров.'); return; }
  savePending({ rpc:'set_shopping_done', args:makeStatusPayload(rows, done, crypto.randomUUID()) });
  await sendPending();
}
async function setTaskDone(task) {
  if (busy || pending || !tasksFresh || !navigator.onLine) return;
  savePending({ rpc:'set_shopping_task_done', args:{ p_request_id:crypto.randomUUID(), p_task_id:task.id, p_version:task.version, p_done:!task.done } });
  await sendPending();
}
async function setUser(nextUser) {
  if (user?.id === nextUser?.id) return;
  generation++; loading = false; refreshQueued = false;
  if (channel) { db.removeChannel(channel); channel = null; }
  if (taskChannel) { db.removeChannel(taskChannel); taskChannel = null; }
  user = nextUser; member = null; members = []; items = []; tasks = []; pending = null;
  fresh = false; tasksFresh = false; tasksError = ''; realtime = false;
  selected.clear(); selection = false;
  $('new-items').value = ''; $('new-tasks').value = ''; $('task-assignee').innerHTML = '';
  notice(); $('shopping').hidden = !user;
  activatePage('buy'); render();
  if (user) { restorePending(); await refresh(); }
}

// Move the entire page (title + list + composer) with touch, not just the items.
let pageDrag = null;
function adjustPageHeight() {
  if ($('shopping').hidden) return;
  const page = $(activePage === 'buy' ? 'buy-page' : 'tasks-page');
  $('pages-viewport').style.height = `${Math.ceil(page.scrollHeight) + 2}px`;
}
let heightQueued = false;
function schedulePageHeight() {
  if (heightQueued) return;
  heightQueued = true;
  requestAnimationFrame(() => { heightQueued = false; adjustPageHeight(); });
}
function movePages(offset = 0, animate = true) {
  const track = $('pages-track');
  const width = $('pages-viewport').clientWidth;
  track.style.transition = animate ? '' : 'none';
  track.style.transform = `translate3d(${-(activePage === 'tasks' ? width : 0) + offset}px,0,0)`;
}
function activatePage(page) {
  if (!['buy','tasks'].includes(page)) return;
  activePage = page;
  $('buy-page').inert = page !== 'buy';
  $('tasks-page').inert = page !== 'tasks';
  for (const [name, key] of [['buy','buy'],['tasks','tasks']]) {
    const dot = $(`dot-${key}`);
    dot.classList.toggle('active', page === name);
    if (page === name) dot.setAttribute('aria-current', 'page');
    else dot.removeAttribute('aria-current');
  }
  document.querySelector('.swipe-hint').textContent = page === 'buy'
    ? 'Смахните влево, чтобы открыть дела' : 'Смахните вправо, чтобы открыть покупки';
  movePages(); schedulePageHeight(); status();
}
$('dot-buy').addEventListener('click', () => activatePage('buy'));
$('dot-tasks').addEventListener('click', () => activatePage('tasks'));
$('pages-viewport').addEventListener('touchstart', event => {
  if (event.touches.length !== 1) return;
  const t = event.touches[0];
  pageDrag = { x:t.clientX, y:t.clientY, dx:0, started:Date.now(), horizontal:false };
}, { passive:true });
$('pages-viewport').addEventListener('touchmove', event => {
  if (!pageDrag || event.touches.length !== 1) return;
  const t = event.touches[0], dx = t.clientX-pageDrag.x, dy = t.clientY-pageDrag.y;
  if (!pageDrag.horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)*1.25) pageDrag.horizontal = true;
  if (!pageDrag.horizontal) return;
  event.preventDefault();
  const atEdge = (activePage === 'buy' && dx>0) || (activePage === 'tasks' && dx<0);
  const drag = atEdge ? dx*0.18 : dx;
  pageDrag.dx = dx;
  movePages(drag, false);
}, { passive:false });
function finishPageDrag() {
  if (!pageDrag) return;
  const { horizontal, dx, started } = pageDrag;
  pageDrag = null;
  if (horizontal && (Math.abs(dx) > $('pages-viewport').clientWidth*0.19 || (Math.abs(dx)>50 && Date.now()-started<350))) {
    if (dx<0 && activePage==='buy') activatePage('tasks');
    else if (dx>0 && activePage==='tasks') activatePage('buy');
    else movePages();
  } else movePages();
}
$('pages-viewport').addEventListener('touchend', finishPageDrag, { passive:true });
$('pages-viewport').addEventListener('touchcancel', finishPageDrag, { passive:true });
window.addEventListener('resize', () => { movePages(); schedulePageHeight(); });
if ('ResizeObserver' in window) {
  new ResizeObserver(schedulePageHeight).observe($('buy-page'));
  new ResizeObserver(schedulePageHeight).observe($('tasks-page'));
}

// Pull-to-refresh on iPhone replaces the old round refresh button.
let pull = null, pulling = false;
function resetPull() {
  pulling = false;
  $('shopping').style.transform = '';
  $('shopping').style.transition = '';
  $('pull-indicator').hidden = true;
}
document.addEventListener('touchstart', event => {
  if (event.touches.length!==1 || !user || $('shopping').hidden || loading || busy || window.scrollY>5) { pull=null; return; }
  if (event.target.closest('input,textarea,select,summary') || event.target.closest('button:not(.item)')) { pull=null; return; }
  const t=event.touches[0]; pull={ x:t.clientX, y:t.clientY, distance:0 };
}, { passive:true });
document.addEventListener('touchmove', event => {
  if (!pull || event.touches.length!==1 || pageDrag?.horizontal) return;
  const t=event.touches[0], dy=t.clientY-pull.y, dx=t.clientX-pull.x;
  if (dy<14 || dy<Math.abs(dx)*1.3) return;
  event.preventDefault();
  pull.distance=dy;
  pulling=true;
  const shift=Math.min(76,dy*.36);
  $('shopping').style.transition='none';
  $('shopping').style.transform=`translateY(${shift}px)`;
  $('pull-indicator').hidden=false;
  $('pull-indicator').textContent = dy>=92 ? 'Отпустите, чтобы обновить' : 'Потяните вниз, чтобы обновить';
}, { passive:false });
document.addEventListener('touchend', async () => {
  if (!pull) return;
  const shouldRefresh=pulling && pull.distance>=92;
  pull=null;
  if (shouldRefresh) {
    $('pull-indicator').textContent='Обновляем…';
    $('shopping').style.transition='transform .18s ease-out';
    $('shopping').style.transform='translateY(38px)';
    try { await refresh(); } finally { resetPull(); }
  } else resetPull();
}, { passive:true });
document.addEventListener('touchcancel', () => { pull=null; resetPull(); }, { passive:true });

$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!db) return;
  $('login').disabled = true; $('login').textContent = 'Входим…'; notice();
  try {
    const { data, error } = await db.auth.signInWithPassword({ email:$('email').value.trim(), password:$('password').value });
    if (error) throw error;
    $('password').value = ''; authRecovery.acceptUser(data.user);
  } catch { notice('Не удалось войти. Проверьте email, пароль и подключение к интернету.'); }
  finally { $('login').disabled = false; $('login').textContent = 'Войти в общий список'; }
});
// Keep the published push implementation unchanged; only the UI moved to the help area.
const pushStatus = $('push-status');
for (const [id, change, success] of [
  ['push-enable', enableShoppingPush, 'Уведомления включены на этом устройстве.'],
  ['push-disable', disableShoppingPush, 'Уведомления отключены на этом устройстве.'],
]) {
  $(id).addEventListener('click', async () => {
    if (!user || !db) return;
    $('push-enable').disabled = $('push-disable').disabled = true;
    try {
      await change({ supabase: db, workerUrl: `${import.meta.env.BASE_URL}sw.js` });
      pushStatus.textContent = success;
    } catch (error) { pushStatus.textContent = error.message; }
    finally { status(); }
  });
}
if (!pushSupportStatus().available) pushStatus.textContent = pushSupportStatus().reason;
$('logout').addEventListener('click', async () => {
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      await sub.unsubscribe();
      await db.functions.invoke('shopping-push-register', { body: { action: 'unsubscribe', endpoint: sub.endpoint } });
    }
  } catch { /* Sign-out still works offline. */ }
  await db.auth.signOut({ scope:'local' }); await setUser(null);
});
$('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !fresh || !navigator.onLine || !member || isTaskPending()) return;
  if (pending) { await sendPending(); return; }
  try { savePending({ rpc:'add_shopping_items', args:{ p_request_id:crypto.randomUUID(), p_titles:parseItems($('new-items').value) } }); }
  catch (error) { notice(error.message); return; }
  await sendPending();
});
$('task-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !tasksFresh || !navigator.onLine || !member || isBuyPending()) return;
  if (pending) { await sendPending(); return; }
  try {
    savePending({ rpc:'add_shopping_tasks', args:{ p_request_id:crypto.randomUUID(), p_titles:parseItems($('new-tasks').value), p_assignee:$('task-assignee').value } });
  } catch (error) { notice(error.message); return; }
  await sendPending();
});
$('select-mode').addEventListener('click', () => { selection = !selection; selected.clear(); render(); });
$('batch-done').addEventListener('click', () => setDone(items.filter(i => selected.has(i.id) && !i.done), true));
for (const id of ['items','done-items']) $(id).addEventListener('click', event => {
  const button = event.target.closest('[data-id]'); if (!button || button.disabled) return;
  const item = items.find(i => i.id === button.dataset.id); if (!item) return;
  if (selection && !item.done) {
    if (selected.has(item.id)) selected.delete(item.id);
    else if (selected.size < 50) selected.add(item.id);
    else notice('За один раз можно вычеркнуть до 50 товаров.');
    render();
  } else setDone([item], !item.done);
});
for (const id of ['vova-tasks','olya-tasks','done-tasks']) $(id).addEventListener('click', event => {
  const button = event.target.closest('[data-task-id]'); if (!button || button.disabled) return;
  const task = tasks.find(t => t.id === button.dataset.taskId);
  if (task) setTaskDone(task);
});
window.addEventListener('online', () => { if (authRecovery?.mode === 'retry') authRecovery.retry(); else refresh(); });
window.addEventListener('offline', () => { realtime = false; status(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { if (authRecovery?.mode === 'retry') authRecovery.retry(); else refresh(); }
});
setInterval(() => { if (!document.hidden && user && navigator.onLine) refresh(); }, 30000);
if (db) {
  authRecovery = createSessionRecovery({
    auth: db.auth,
    hasStoredSession: () => { try { return localStorage.getItem(authStorageKey) !== null; } catch { return false; } },
    onUser: nextUser => { void setUser(nextUser); },
    onMode: mode => {
      authPhase = mode;
      $('auth').hidden = mode !== 'login';
      $('auth-loading').hidden = mode !== 'restoring' && mode !== 'retry';
      $('auth-loading-text').textContent = mode === 'retry'
        ? 'Пока не удалось проверить сохранённый вход. Возможно, пропал интернет. Повторим попытку автоматически — пароль заново вводить не нужно.'
        : 'Проверяем сохранённый вход. Если вы уже входили, список откроется автоматически.';
      $('auth-retry').hidden = mode !== 'retry';
      $('auth-use-login').hidden = mode !== 'retry';
      status();
    },
  });
  $('auth-retry').addEventListener('click', () => authRecovery.retry());
  $('auth-use-login').addEventListener('click', () => authRecovery.requestLogin());
  db.auth.onAuthStateChange((event, session) => { setTimeout(() => authRecovery.handleAuthEvent(event, session), 0); });
  void authRecovery.restore();
} else { $('setup').hidden = false; status(); }
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
    notice('Не удалось подготовить приложение для открытия без сети. Онлайн-версия доступна.');
  });
}
