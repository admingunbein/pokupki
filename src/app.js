import { enableShoppingPush, disableShoppingPush, pushSupportStatus } from './shopping-push-client.js';
import { createClient } from '@supabase/supabase-js';
import { parseItems, escapeHtml as esc, makeStatusPayload } from './domain.js';
import { configError } from './config.js';
import './style.css';

const $ = id => document.getElementById(id);
const url = import.meta.env.VITE_SUPABASE_URL || '';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
const configured = !configError(url, key) && !url.includes('YOUR_PROJECT');
const db = configured ? createClient(url, key, {
  auth: { storageKey: `pokupki-auth:${new URL(import.meta.env.BASE_URL, location.origin).pathname}:${new URL(url).hostname}` },
  global: { fetch: async (input, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try { return await fetch(input, { ...init, signal: init.signal || controller.signal }); }
    finally { clearTimeout(timer); }
  } }
}) : null;
let user = null, member = null, members = [], items = [], channel = null;
let busy = false, loading = false, fresh = false, realtime = false, selection = false;
let selected = new Set(), pending = null, generation = 0, refreshQueued = false, lastSync = null;

function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
function status() {
  const offline = !navigator.onLine;
  $('status').dataset.state = offline || (user && !fresh) ? 'offline' : '';
  $('status').textContent = !configured ? 'Нужна первоначальная настройка' : offline ? 'Нет сети. Изменения сейчас недоступны.' : !user ? 'Общий список для вас двоих' : loading ? 'Обновляем список…' : !fresh ? 'Не удалось обновить список. Повторите подключение.' : realtime ? 'Общий список · синхронизация подключена' : `Список обновлён${lastSync ? ' в ' + lastSync : ''} · проверяем каждые 30 секунд`;
  const locked = !user || !member || busy || !fresh || offline;
  $('add').disabled = locked;
  $('add').textContent = busy ? 'Сохраняем…' : pending ? 'Повторить отправку' : '＋ Добавить';
  $('new-items').readOnly = busy || !!pending;
  $('new-items').required = !pending;
  $('refresh').disabled = loading || busy || offline;
  $('logout').disabled = busy;
  $('batch-done').disabled = locked || !selected.size || selected.size > 50 || !!pending;
  $('select-mode').disabled = locked || !!pending;
  document.querySelectorAll('.item').forEach(el => { el.disabled = locked || !!pending; });
}
function author(id) { return members.find(m => m.user_id === id)?.display_name || 'Участник'; }
function itemMarkup(item) {
  return `<button type="button" class="item ${item.done ? 'done' : ''} ${selected.has(item.id) ? 'selected' : ''}" data-id="${esc(item.id)}" aria-label="${esc((selection && !item.done ? 'Выбрать: ' : item.done ? 'Вернуть: ' : 'Куплено: ') + item.title)}" aria-pressed="${selection && !item.done ? selected.has(item.id) : item.done}"><span class="check" aria-hidden="true">${item.done || selected.has(item.id) ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(item.title)}</span><span class="item-author">Добавил${author(item.created_by) === 'Оля' ? 'а' : ''}: ${esc(author(item.created_by))}${item.done ? ' · куплено: ' + esc(author(item.done_by)) : ''}</span></span></button>`;
}
function render() {
  const active = items.filter(i => !i.done), done = items.filter(i => i.done);
  selected = new Set([...selected].filter(id => active.some(i => i.id === id)));
  $('count').textContent = active.length;
  $('done-count').textContent = done.length;
  $('greeting').textContent = member ? `Вы вошли как ${member.display_name}` : 'Подключаем ваш список…';
  $('items').innerHTML = !member ? '<div class="loading">Проверяем доступ…</div>' : active.length ? active.map(itemMarkup).join('') : '<div class="empty"><strong>Всё под рукой</strong><p>Добавьте то, за чем нужно зайти в магазин.</p></div>';
  $('done-items').innerHTML = done.map(itemMarkup).join('');
  $('completed').hidden = !done.length;
  $('batch-bar').hidden = !selection;
  $('select-mode').textContent = selection ? 'Отменить выбор' : 'Вычеркнуть несколько';
  $('selected-count').textContent = selected.size ? `Выбрано: ${selected.size} из 50` : 'Выберите товары';
  status();
}
const pendingKey = () => `pokupki-pending:${url}:${user?.id}`;
function savePending(value) {
  pending = value;
  try { if (value) sessionStorage.setItem(pendingKey(), JSON.stringify(value)); else sessionStorage.removeItem(pendingKey()); } catch { /* Retry still works in current session. */ }
}
function restorePending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey()) || 'null');
    if (value && ['add_shopping_items','set_shopping_done'].includes(value.rpc) && value.args?.p_request_id) {
      pending = value;
      if (value.rpc === 'add_shopping_items') $('new-items').value = value.args.p_titles.join('\n');
      notice('Предыдущая отправка не подтверждена. Нажмите «Повторить отправку»: повтор не создаст дубликаты.');
    }
  } catch { /* Ignore invalid local state. */ }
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
    if (!own) { member = null; items = []; throw new Error('NO_ACCESS'); }
    // Explicit pagination; do not silently truncate at Supabase's default row limit.
    let rows = [], offset = 0;
    while (true) {
      const { data, error } = await db.from('shopping_items').select('*').eq('list_id', own.list_id)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 499);
      if (error) throw error;
      rows.push(...data); if (data.length < 500) break; offset += 500;
    }
    if (epoch !== generation) return;
    members = roster; member = own; items = rows; fresh = true;
    lastSync = new Date().toLocaleTimeString('ru', { hour:'2-digit', minute:'2-digit' });
    if (!pending) notice();
    if (!channel) subscribe(own.list_id);
  } catch (error) {
    if (epoch !== generation) return;
    fresh = false;
    notice(error.message === 'NO_ACCESS' ? 'Аккаунт ещё не подключён к списку. Попросите владельца добавить его по инструкции README.' : 'Не удалось получить свежий список. Проверьте интернет и нажмите ↻. Если база приостановлена, возобновите её в Supabase.');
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
      realtime = state === 'SUBSCRIBED'; status();
      if (realtime) refresh(); // closes initial-fetch/subscription and reconnect gaps
    });
}
async function sendPending() {
  if (!pending || busy || !fresh || !navigator.onLine) return;
  busy = true; status(); notice();
  const request = pending;
  try {
    const { error } = await db.rpc(request.rpc, request.args);
    if (error) throw error;
    savePending(null);
    if (request.rpc === 'add_shopping_items') $('new-items').value = '';
    selection = false; selected.clear();
    await refresh();
    if (fresh) notice('Сохранено в общем списке.');
  } catch (error) {
    if (error.message?.includes('STALE_ITEMS') || error.code === '40001') {
      savePending(null); selected.clear(); selection = false;
      await refresh();
      notice('Этот товар уже изменён на другом устройстве. Список обновлён — проверьте его и повторите выбор.');
    } else if (['22023','42501','22P02'].includes(error.code)) {
      savePending(null); fresh = false;
      notice('Изменение отклонено сервером. Обновите список и проверьте доступ аккаунта.');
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
async function setUser(nextUser) {
  if (user?.id === nextUser?.id) return;
  generation++; loading = false; refreshQueued = false;
  if (channel) { db.removeChannel(channel); channel = null; }
  user = nextUser; member = null; members = []; items = []; pending = null; fresh = false; realtime = false;
  selected.clear(); selection = false; $('new-items').value = ''; notice();
  $('auth').hidden = !!user; $('shopping').hidden = !user;
  render();
  if (user) { restorePending(); await refresh(); }
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!db) return;
  $('login').disabled = true; $('login').textContent = 'Входим…'; notice();
  try {
    const { data, error } = await db.auth.signInWithPassword({ email:$('email').value.trim(), password:$('password').value });
    if (error) throw error;
    $('password').value = ''; await setUser(data.user);
  } catch { notice('Не удалось войти. Проверьте email, пароль и подключение к интернету.'); }
  finally { $('login').disabled = false; $('login').textContent = 'Войти в общий список'; }
});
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
    finally { $('push-enable').disabled = $('push-disable').disabled = false; }
  });
}
if (!pushSupportStatus().available) {
  $('push-enable').disabled = $('push-disable').disabled = true;
  pushStatus.textContent = pushSupportStatus().reason;
}
$('logout').addEventListener('click', async () => {
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      // Unsubscribe locally before sign-out so the next account on this device cannot receive old pushes.
      await sub.unsubscribe();
      await db.functions.invoke('shopping-push-register', { body: { action: 'unsubscribe', endpoint: sub.endpoint } });
    }
  } catch { /* sign-out still works offline */ }
  await db.auth.signOut({ scope:'local' }); await setUser(null);
});
$('refresh').addEventListener('click', refresh);
$('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !fresh || !navigator.onLine || !member) return;
  if (pending) { await sendPending(); return; }
  try { savePending({ rpc:'add_shopping_items', args:{ p_request_id:crypto.randomUUID(), p_titles:parseItems($('new-items').value) } }); }
  catch (error) { notice(error.message); return; }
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
window.addEventListener('online', refresh);
window.addEventListener('offline', () => { realtime = false; status(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden && user && navigator.onLine) refresh(); }, 30000);
if (db) {
  $('auth').hidden = false;
  // Keep the auth callback synchronous: no Supabase calls while auth lock is held.
  db.auth.onAuthStateChange((_event, session) => { setTimeout(() => setUser(session?.user || null), 0); });
  db.auth.getSession().then(({ data, error }) => {
    if (error) notice('Не удалось восстановить вход. Войдите заново.');
    else setUser(data.session?.user || null);
    status();
  });
} else { $('setup').hidden = false; status(); }
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
    notice('Не удалось подготовить приложение для открытия без сети. Онлайн-версия доступна.');
  });
}
