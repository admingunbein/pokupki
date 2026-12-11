import { chooseCelebrationSticker, availableCelebrationVariants, particleCharacter, stickerCacheKey, readCachedPrivateSticker, writeCachedPrivateSticker, deleteCachedPrivateSticker, fetchPrivateSticker } from './sticker-pack.js';
import { readCompletedPurchaseCount, advanceCompletedPurchaseCount } from './celebration-progress.js';
import { enableShoppingPush, disableShoppingPush, pushSupportStatus } from './shopping-push-client.js';
import { createClient } from '@supabase/supabase-js';
import { parseItems, parseCategoryName, escapeHtml as esc, makeStatusPayload } from './domain.js';
import { configError } from './config.js';
import { createSessionRecovery } from './session-recovery.js';
import { PAGE_ORDER, pageIndex, pageAfterSwipe, getSwipeProgress, getPageOpacities, getPageOffsets, preferredTaskOwner } from './swipe-pages.js';
import { applyShoppingStatus } from './shopping-optimistic.js';
import { createPickupQueue } from './pickup-queue.js';
import { pickupItems, pickupThrowEligible } from './pickup-state.js';
import { createCheckboxQueue } from './shopping-status-queue.js';
import { createTaskQueue } from './task-status-queue.js';
import { applyTaskStatus } from './task-optimistic.js';
import { createOfflineAddQueue } from './offline-add-queue.js';
import { readOfflineSnapshot, mergeLocalRows, offlineSessionId } from './offline-state.js';
import { ALL_CATEGORY, GENERAL_CATEGORY, categoryTheme, categoryCss, categoryName, visibleShoppingItems, targetCategoryForAdd, mayDeleteCategory } from './category-view.js';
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

let user = null, member = null, members = [], items = [], tasks = [], categories = [];
let channel = null, taskChannel = null, categoryChannel = null, pickupChannel = null;
let busy = false, loading = false, fresh = false, tasksFresh = false, categoriesFresh = false, realtime = false, selection = false;
let tasksError = '', categoriesError = '', selected = new Set(), pending = null, generation = 0, refreshQueued = false;
let authPhase = 'restoring', authRecovery = null;
let activePage = 'buy', selectedCategory = 'general', categoryCreatePending = null, categoryDeletePending = null;
// An in-flight status change is displayed immediately, without waiting for the network.
let checkboxQueue = null, shoppingRevision = 0;
let taskQueue = null, taskRevision = 0, taskReconcileTimer = null;
let offlineAddQueue = null, offlineSnapshotAvailable = false;
let pickupQueue = null, pickupIds = new Set(), pickupRevision = 0, pickupFresh = false, pickupError = '', pickupReconcileTimer = null;

let celebrationTimer = null, celebrationFallbackCount = 0;

// These VITE_* values are public object IDENTIFIERS, never service-role keys or
// a substitute for private Supabase Storage RLS. Images are not in GitHub.
const privateStickerBucket = import.meta.env.VITE_PRIVATE_STICKER_BUCKET || 'shopping-stickers';
const privateStickerObjects = {
  olya: import.meta.env.VITE_PRIVATE_OLYA_OBJECT || 'olya-sticker.webp',
  vova: import.meta.env.VITE_PRIVATE_VOVA_OBJECT || 'vova.webp',
  couple: import.meta.env.VITE_PRIVATE_COUPLE_OBJECT || 'couple.webp',
  'olya-gabi': import.meta.env.VITE_PRIVATE_OLYA_GABI_OBJECT || 'olya-gabi.webp',
  'vova-green': import.meta.env.VITE_PRIVATE_VOVA_GREEN_OBJECT || 'vova-green.webp',
};
let stickerLoadGeneration = 0, stickerWarming = null;
const loadedStickers = new Set();
const stickerObjectUrls = new Map();
function clearPrivateStickers() {
  const accountId = user?.id;
  stickerWarming = null;
  if (accountId) {
    for (const path of Object.values(privateStickerObjects)) void deleteCachedPrivateSticker(stickerCacheKey(url, accountId, privateStickerBucket, path));
    try { localStorage.removeItem(`pokupki-private-sticker-v1:${url}:${accountId}`); } catch {}
  }
  stickerLoadGeneration++;
  loadedStickers.clear();
  for (const [variant, objectUrl] of stickerObjectUrls) {
    const img = document.querySelector(`.celebration-${variant}`);
    if (img) img.removeAttribute('src');
    URL.revokeObjectURL(objectUrl);
  }
  stickerObjectUrls.clear();
}
function acceptPrivateSticker(variant, blob, generation, accountId) {
  if (generation !== stickerLoadGeneration || accountId !== user?.id || !member) return;
  const img = document.querySelector(`.celebration-${variant}`);
  if (!img) return;
  const objectUrl = URL.createObjectURL(blob);
  const old = stickerObjectUrls.get(variant);
  img.src = objectUrl;
  stickerObjectUrls.set(variant, objectUrl);
  loadedStickers.add(variant);
  if (old) URL.revokeObjectURL(old);
}
function warmPrivateStickerImages(accountId) {
  if (!db || !member || !accountId || !privateStickerBucket || stickerWarming) return;
  const generation = stickerLoadGeneration;
  const projectId = url;
  const warming = Promise.all(['olya','vova','couple','olya-gabi','vova-green'].map(async variant => {
    const objectPath = privateStickerObjects[variant];
    if (!objectPath) return;
    const cacheKey = stickerCacheKey(projectId, accountId, privateStickerBucket, objectPath);
    const localCopy = await readCachedPrivateSticker(cacheKey);
    if (localCopy) acceptPrivateSticker(variant, localCopy, generation, accountId);
    if (!localCopy && variant === 'olya') {
      try {
        const previous = localStorage.getItem(`pokupki-private-sticker-v1:${url}:${accountId}`);
        if (previous?.startsWith('data:image/webp;base64,')) {
          const bytes = Uint8Array.from(atob(previous.split(',')[1]), c => c.charCodeAt(0));
          acceptPrivateSticker(variant, new Blob([bytes], {type:'image/webp'}), generation, accountId);
        }
      } catch {}
    }
    if (!navigator.onLine || generation !== stickerLoadGeneration) return;
    const downloaded = await fetchPrivateSticker(db, privateStickerBucket, objectPath);
    if (!downloaded || generation !== stickerLoadGeneration) return;
    acceptPrivateSticker(variant, downloaded, generation, accountId);
    await writeCachedPrivateSticker(cacheKey, downloaded);
  })).catch(() => {});
  stickerWarming = warming;
  void warming.finally(() => { if (stickerWarming === warming) stickerWarming = null; });
}
function stopPurchaseCelebration() {
  if (celebrationTimer !== null) { clearTimeout(celebrationTimer); celebrationTimer = null; }
  const layer = $('purchase-celebration');
  if (!layer) return;
  layer.classList.remove('playing');
  layer.hidden = true;
  delete layer.dataset.variant;
  $('celebration-hearts').replaceChildren();
}
function showPurchaseCelebration() {
  const variant = chooseCelebrationSticker(availableCelebrationVariants(loadedStickers));
  if (!variant) return; // A missing private image should never break a purchase.
  stopPurchaseCelebration();
  const layer = $('purchase-celebration');
  const confetti = $('celebration-hearts');
  if (!layer || !confetti) return;
  layer.dataset.variant = variant;
  const fragment = document.createDocumentFragment();
  const colors = variant === 'family' ? ['#ffce48','#ff6b95','#56c7e9','#9b7af7','#6bd6aa','#ff9958','#f37ab2']
    : variant === 'couple' ? ['#ffcc42','#ffe27a','#f7a82b','#fff0ad','#eab332','#ffd967']
    : ['#fa5175','#e83d65','#ff7e9f','#ffb1c0','#f26a86','#d8549f'];
  const amount = variant === 'family' ? 62 : variant === 'vova' ? 42 : variant === 'couple' ? 48 : 50;
  for (let i = 0; i < amount; i++) {
    const particle = document.createElement('span');
    particle.className = variant === 'family' ? 'celebration-heart celebration-confetti'
      : variant === 'vova' ? 'celebration-heart celebration-emoji'
      : variant === 'couple' ? 'celebration-heart celebration-star' : 'celebration-heart';
    particle.textContent = particleCharacter(variant);
    particle.style.setProperty('--left', `${((i + Math.random()) / amount) * 100}%`);
    particle.style.setProperty('--delay', `${(Math.random() * 1.65).toFixed(2)}s`);
    particle.style.setProperty('--duration', `${(2.4 + Math.random() * 0.6).toFixed(2)}s`);
    particle.style.setProperty('--size', `${Math.round(variant === 'family' ? 7 + Math.random() * 8 : 13 + Math.random() * 19)}px`);
    particle.style.setProperty('--drift', `${Math.round((Math.random() - .5) * 115)}px`);
    particle.style.setProperty('--spin', `${Math.round((Math.random() - .5) * 550)}deg`);
    particle.style.setProperty('--heart-color', colors[i % colors.length]);
    fragment.append(particle);
  }
  confetti.append(fragment);
  layer.hidden = false;
  // Replaying on the tenth purchase must restart the selected animation.
  void layer.offsetWidth;
  layer.classList.add('playing');
  celebrationTimer = setTimeout(stopPurchaseCelebration, 4900);
}
function noteCheckedPurchases(count) {
  if (!user || !member || count <= 0) return;
  const storageKey = `pokupki-celebration-v1:${url}:${member.list_id}:${user.id}`;
  let previous = celebrationFallbackCount;
  try { previous = readCompletedPurchaseCount(localStorage.getItem(storageKey)); }
  catch { /* Continue without storage; do not interrupt a purchase. */ }
  const result = advanceCompletedPurchaseCount(previous, count);
  celebrationFallbackCount = result.total;
  try { localStorage.setItem(storageKey, String(result.total)); }
  catch { /* Animation is optional; the shopping request was saved separately. */ }
  if (result.celebrate) showPurchaseCelebration();
}

function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
const offlineKey = id => `pokupki-offline-v1:${url}:${id}`;
function saveSnapshot() {
  if (!user || !member || !member.list_id) return;
  try {
    localStorage.setItem(offlineKey(user.id), JSON.stringify({
      schema:1, userId:user.id, member, members, items, tasks, categories, pickupIds:[...pickupIds], pickupFresh,
      savedAt:Date.now(), fresh, tasksFresh, categoriesFresh
    }));
    offlineSnapshotAvailable = true;
  } catch { notice('Память iPhone переполнена: изменения могут не сохраниться после закрытия приложения. Освободите место.'); }
}
function loadSnapshot(userId) {
  try { return readOfflineSnapshot(localStorage.getItem(offlineKey(userId)), userId); }
  catch { return null; }
}
function cachedSignedInUser() {
  if (!configured) return null;
  try {
    const id = offlineSessionId(localStorage.getItem(authStorageKey));
    return id && loadSnapshot(id) ? {id} : null;
  } catch { return null; }
}
function mergeQueuedAdditions() {
  if (!user || !member || !offlineAddQueue) return;
  items = mergeLocalRows(items, offlineAddQueue.rows('shopping',user.id,member.list_id));
  tasks = mergeLocalRows(tasks, offlineAddQueue.rows('task',user.id,member.list_id));
}
function persistQueueValue(key, value) { localStorage.setItem(key, value); }

function isTaskPending() { return Boolean(pending && ['add_shopping_tasks','set_shopping_task_done'].includes(pending.rpc)); }
function isBuyPending() { return Boolean(pending && !isTaskPending()); }
function memberId(name) { return members.find(m => m.display_name?.toLowerCase() === name.toLowerCase())?.user_id || ''; }
function author(id) { return members.find(m => m.user_id === id)?.display_name || 'Участник'; }
function displayedTasks() { return taskQueue ? taskQueue.project(tasks) : tasks; }
function displayedPickups() {
  const projected = checkboxQueue ? checkboxQueue.project(items) : items;
  const ids = pickupQueue ? pickupQueue.project(pickupIds) : pickupIds;
  return pickupItems(projected, ids);
}
function selectedCategoryItems() {
  const visible = visibleShoppingItems(items, selectedCategory);
  return checkboxQueue ? checkboxQueue.project(visible) : visible;
}
function categoryStorageKey() { return `pokupki-category:${url}:${user?.id}`; }
function restoreCategorySelection() {
  try { return localStorage.getItem(categoryStorageKey()) || 'general'; }
  catch { return 'general'; }
}
function saveCategorySelection() {
  try { localStorage.setItem(categoryStorageKey(), selectedCategory); }
  catch { /* Optional local preference. */ }
}
function renderCategories() {
  const rail = $('category-strip');
  const previousScroll = rail.scrollLeft;
  const sortedCategories = [...categories].sort((a,b) => (a.sort_order ?? 100) - (b.sort_order ?? 100) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const allCategories = [
    { id: ALL_CATEGORY, name: 'Все' },
    { id: GENERAL_CATEGORY, name: 'Общие' },
    ...sortedCategories,
  ];
  rail.innerHTML = allCategories.map(category => {
    const theme = categoryTheme(category.id, categories);
    return `<button type="button" class="category-chip ${category.id === selectedCategory ? 'active' : ''}" style="${categoryCss(theme)}" data-category="${esc(category.id)}" role="tab" aria-selected="${category.id === selectedCategory}" aria-label="Список ${esc(category.name)}">${esc(category.name)}</button>`;
  }).join('');
  $('category-delete').hidden = !mayDeleteCategory(selectedCategory);
  rail.scrollLeft = previousScroll;
  $('categories-error').textContent = categoriesError;
  $('categories-error').hidden = !categoriesError;
}
function selectCategory(id) {
  if (![GENERAL_CATEGORY, ALL_CATEGORY].includes(id) && !categories.some(c => c.id === id)) return;
  selectedCategory = id;
  saveCategorySelection();
  selection = false;
  selected.clear();
  render();
  requestAnimationFrame(() => {
    const rail = $('category-strip');
    const chip = rail.querySelector('.category-chip.active');
    if (!chip) return;
    if (chip.offsetLeft < rail.scrollLeft) rail.scrollTo({ left:chip.offsetLeft, behavior:'smooth' });
    else if (chip.offsetLeft + chip.offsetWidth > rail.scrollLeft + rail.clientWidth)
      rail.scrollTo({ left:chip.offsetLeft + chip.offsetWidth - rail.clientWidth + 8, behavior:'smooth' });
  });
}


function status() {
  const offline = !navigator.onLine;
  // Healthy connectivity, background polling, and ordinary loading NEVER show a banner.
  const message = !configured ? 'Нужна первоначальная настройка.'
    : offline && user && offlineSnapshotAvailable ? `Без интернета: всё сохраняется на этом iPhone. Ожидают отправки: ${(checkboxQueue?.size() || 0) + (taskQueue?.size() || 0) + (offlineAddQueue?.size() || 0) + (pickupQueue?.size() || 0)}.`
    : offline && user ? 'Нет сети и сохранённой копии списка. Подключитесь один раз к интернету.'
    : !user ? ''
    : !fresh && !loading ? 'Не удалось подключиться к списку покупок. Потяните экран вниз для повтора.'
    : '';
  $('status').textContent = message;
  $('status').hidden = !message;
  $('status').dataset.state = message ? 'offline' : '';
  const buyLocked = !user || !member || busy || !fresh || (mayDeleteCategory(selectedCategory) && !categoriesFresh);
  const taskLocked = !user || !member || busy || !tasksFresh;
  $('add').disabled = buyLocked || (Boolean(pending) && isTaskPending());
  $('add').textContent = busy ? 'Сохраняем…' : pending?.rpc === 'delete_completed_shopping_items' ? 'Повторить удаление' : isBuyPending() ? 'Повторить отправку' : '＋ Добавить';
  $('new-items').readOnly = busy || Boolean(pending);
  $('new-items').required = !isBuyPending();
  $('add-task').disabled = taskLocked || (Boolean(pending) && isBuyPending());
  $('add-task').textContent = busy ? 'Сохраняем…' : isTaskPending() ? 'Повторить отправку' : '＋ Добавить';
  $('new-tasks').readOnly = busy || Boolean(pending);
  $('new-tasks').required = !isTaskPending();
  $('task-assignee').disabled = taskLocked || Boolean(pending);
  $('logout').disabled = busy;
  const addCategory = $('category-add');
  if (addCategory) addCategory.disabled = !user || busy || Boolean(pending) || offline || !categoriesFresh;
  $('category-delete').disabled = !user || busy || Boolean(pending) || (Boolean(checkboxQueue?.size()) || Boolean(offlineAddQueue?.size())) || offline || !categoriesFresh || !mayDeleteCategory(selectedCategory);
  $('delete-done-all').disabled = buyLocked || offline || Boolean(pending) || Boolean(checkboxQueue?.size()) || Boolean(offlineAddQueue?.size());
  $('confirm-delete-category').disabled = busy || offline;
  $('confirm-delete-done').disabled = busy || offline;
  document.querySelectorAll('.delete-done-item').forEach(el => { el.disabled = buyLocked || offline || Boolean(pending) || checkboxQueue?.has(el.dataset.deleteDone) || Boolean(offlineAddQueue?.size()); });
  document.querySelectorAll('.category-chip').forEach(el => { el.disabled = busy || Boolean(pending); });
  $('batch-done').disabled = buyLocked || !selected.size || selected.size > 50 || Boolean(pending);
  $('select-mode').disabled = buyLocked || Boolean(pending);
  // Status changes are reversible even while the previous RPC is in flight.
  // Never disable a checkbox merely because its item has a queued change.
  document.querySelectorAll('.buy-item,.pickup-item').forEach(el => { el.disabled = buyLocked || Boolean(pending); });
  document.querySelectorAll('.pickup-remove').forEach(el => { el.disabled = !user || busy || pickupQueue?.has(el.dataset.pickupRemove); });
  // Only an outstanding task is locked; another task remains immediately tappable.
  document.querySelectorAll('.task-item').forEach(el => { el.disabled = taskLocked || Boolean(pending) || Boolean(taskQueue?.has(el.dataset.taskId)); });
  $('push-enable').disabled = !user || busy || offline || !pushSupportStatus().available;
  $('push-disable').disabled = !user || busy || offline || !pushSupportStatus().available;
}
function itemMarkup(item) {
  const theme = categoryTheme(item.category_id, categories);
  const label = selectedCategory === ALL_CATEGORY
    ? `<span class="item-category-label">${esc(categoryName(item.category_id, categories))}</span>` : '';
  const inPickup = (pickupQueue ? pickupQueue.project(pickupIds) : pickupIds).has(item.id)
    ? '<span class="pvz-label">📦 ПВЗ</span>' : '';
  return `<button type="button" class="item buy-item ${item.done ? 'done' : ''} ${selected.has(item.id) ? 'selected' : ''}" style="${categoryCss(theme)}" data-id="${esc(item.id)}" aria-label="${esc((selection && !item.done ? 'Выбрать: ' : item.done ? 'Вернуть: ' : 'Куплено: ') + item.title)}" aria-pressed="${selection && !item.done ? selected.has(item.id) : item.done}"><span class="check" aria-hidden="true">${item.done || selected.has(item.id) ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(item.title)}</span><span class="item-author">${label}${inPickup}Добавил${author(item.created_by) === 'Оля' ? 'а' : ''}: ${esc(author(item.created_by))}${item.done ? ' · куплено: ' + esc(author(item.done_by)) : ''}</span></span></button>`;
}
function taskMarkup(task) {
  return `<button type="button" class="item task-item ${task.done ? 'done' : ''}" data-task-id="${esc(task.id)}" aria-label="${esc((task.done ? 'Вернуть задачу: ' : 'Выполнено: ') + task.title)}" aria-pressed="${task.done}"><span class="check" aria-hidden="true">${task.done ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(task.title)}</span><span class="item-author">Добавил${author(task.created_by) === 'Оля' ? 'а' : ''}: ${esc(author(task.created_by))}${task.done ? ' · выполнил' + (author(task.done_by) === 'Оля' ? 'а' : '') + ': ' + esc(author(task.done_by)) : ''}</span></span></button>`;
}
// Only change presentation order. The assignee, list, database rows and permissions stay intact.
function showOwnTasksFirst() {
  const owner = preferredTaskOwner(member?.display_name);
  if (!owner) return;
  const first = $('tasks-page').querySelector(`[data-person="${owner}"]`);
  const second = $('tasks-page').querySelector(`[data-person="${owner === 'Оля' ? 'Вова' : 'Оля'}"]`);
  if (first && second && first.parentElement === second.parentElement && first.nextElementSibling !== second) {
    first.parentElement.insertBefore(first, second);
  }
}
function fillAssignees() {
  const control = $('task-assignee');
  const old = control.value;
  const choices = members.filter(m => ['вова','оля'].includes(m.display_name?.toLowerCase()));
  control.innerHTML = choices.map(m => `<option value="${esc(m.user_id)}">${esc(m.display_name)}</option>`).join('');
  control.value = choices.some(m => m.user_id === old) ? old : member?.user_id || choices[0]?.user_id || '';
}
function renderShopping() {
  const visibleItems = selectedCategoryItems();
  const active = visibleItems.filter(i => !i.done), done = visibleItems.filter(i => i.done);
  const activeTheme = categoryTheme(selectedCategory, categories);
  for (const id of ['items', 'done-items']) {
    const el = $(id);
    el.style.setProperty('--category-bg', activeTheme.bg);
    el.style.setProperty('--category-border', activeTheme.border);
  }
  $('add-form').querySelector('label[for="new-items"]').textContent = selectedCategory === ALL_CATEGORY
    ? 'Добавить в «Общие»' : 'Добавить в список';
  // In the aggregate view, mass deletion across all categories is too risky.
  // Single completed items can still be removed via their dedicated ✕ buttons.
  $('delete-done-all').hidden = selectedCategory === ALL_CATEGORY;
  selected = new Set([...selected].filter(id => active.some(i => i.id === id)));
  $('count').textContent = active.length;
  $('done-count').textContent = done.length;
  $('items').innerHTML = !member ? '<div class="loading">Проверяем доступ…</div>' : active.length
    ? active.map(itemMarkup).join('')
    : '<div class="empty"><strong>Всё под рукой</strong><p>Добавьте то, что нужно купить.</p></div>';
  $('done-items').innerHTML = done.map(item => `<div class="done-item-row" style="${categoryCss(categoryTheme(item.category_id, categories))}">${itemMarkup(item)}<button class="delete-done-item" type="button" data-delete-done="${esc(item.id)}" aria-label="Удалить навсегда: ${esc(item.title)}" title="Удалить навсегда">✕</button></div>`).join('');
  $('completed').hidden = !done.length;
  $('batch-bar').hidden = !selection;
  $('select-mode').textContent = selection ? 'Отменить выбор' : 'Вычеркнуть несколько';
  $('selected-count').textContent = selected.size ? `Выбрано: ${selected.size} из 50` : 'Выберите товары';
  status();
  schedulePageHeight();
}
function pickupMarkup(item) {
  const theme = categoryTheme(item.category_id, categories);
  return `<div class="pickup-row" style="${categoryCss(theme)}"><button type="button" class="item pickup-item ${item.done ? 'done' : ''}" data-id="${esc(item.id)}" aria-label="${esc((item.done ? 'Вернуть в покупки: ' : 'Отметить купленным: ')+item.title)}" aria-pressed="${item.done}"><span class="check" aria-hidden="true">${item.done ? '✓' : ''}</span><span class="item-text"><span class="item-name">${esc(item.title)}</span><span class="item-author">${esc(categoryName(item.category_id,categories))} · ${esc(author(item.created_by))}</span></span></button><button type="button" class="pickup-remove" data-pickup-remove="${esc(item.id)}" aria-label="Убрать «${esc(item.title)}» из ПВЗ, сохранить в покупках" title="Убрать из ПВЗ">✕</button></div>`;
}
function renderPickup() {
  const visible = displayedPickups();
  const active = visible.filter(row => !row.done), done = visible.filter(row => row.done);
  $('pickup-count').textContent = String(active.length);
  $('pickup-done-count').textContent = String(done.length);
  $('pickup-items').innerHTML = active.length ? active.map(pickupMarkup).join('')
    : '<div class="pickup-empty"><strong>ПВЗ пока пуст</strong>Зажмите покупку и коротко смахните вверх — она сама улетит в ПВЗ.</div>';
  $('pickup-done-items').innerHTML = done.map(pickupMarkup).join('');
  $('pickup-completed').hidden = !done.length;
  $('pickup-error').textContent = pickupError;
  $('pickup-error').hidden = !pickupError;
  status(); schedulePageHeight();
}
function renderTasks() {
  const visibleTasks = displayedTasks();
  const remaining = visibleTasks.filter(t => !t.done), finished = visibleTasks.filter(t => t.done);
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
// On a task tap, move ONLY that task between its assignee list and Done.
// This executes synchronously, before any Supabase call or full redraw.
function paintTaskImmediately(id) {
  const row = displayedTasks().find(task => task.id === id);
  const old = [...document.querySelectorAll('#vova-tasks .task-item,#olya-tasks .task-item,#done-tasks .task-item')]
    .find(button => button.dataset.taskId === id);
  if (!row || !old) { renderTasks(); return; }
  old.remove();
  const ownerName = author(row.assigned_to);
  const ownerList = ownerName === 'Оля' ? $('olya-tasks') : $('vova-tasks');
  const destination = row.done ? $('done-tasks') : ownerList;
  if (destination.querySelector('.task-empty')) destination.innerHTML = '';
  // Place by canonical creation order, matching renderTasks() and server sorting.
  const projected = displayedTasks().filter(task => task.done === row.done &&
    (row.done || task.assigned_to === row.assigned_to));
  const index = projected.findIndex(task => task.id === id);
  const followingIds = new Set(projected.slice(index + 1).map(task => task.id));
  const next = [...destination.querySelectorAll('.task-item')]
    .find(button => followingIds.has(button.dataset.taskId));
  if (next) next.insertAdjacentHTML('beforebegin', taskMarkup(row));
  else destination.insertAdjacentHTML('beforeend', taskMarkup(row));

  const remaining = displayedTasks().filter(task => !task.done);
  const finished = displayedTasks().filter(task => task.done);
  $('task-count').textContent = remaining.length;
  $('task-done-count').textContent = finished.length;
  for (const [name, elementId] of [['Вова','vova'],['Оля','olya']]) {
    const count = remaining.filter(task => task.assigned_to === memberId(name)).length;
    $(`${elementId}-task-count`).textContent = count;
    if (!count) $(`${elementId}-tasks`).innerHTML =
      `<div class="empty task-empty">Для ${name === 'Вова' ? 'Вовы' : 'Оли'} задач пока нет.</div>`;
  }
  $('tasks-completed').hidden = !finished.length;
  status();
  schedulePageHeight();
}
function render() {
  renderCategories();
  renderShopping();
  renderTasks();
  renderPickup();
}

// Move ONE affected product between the existing DOM lists without rebuilding
// category tabs, tasks, or dozens of unrelated rows. This runs synchronously
// on tap; painting/network delivery happen independently afterward.
function paintCheckboxImmediately(id) {
  const item = selectedCategoryItems().find(row => row.id === id);
  const old = [...document.querySelectorAll('#items .buy-item,#done-items .buy-item')]
    .find(button => button.dataset.id === id);
  if (!item || !old) { renderShopping(); renderPickup(); return; }
  const wrapper = old.closest('.done-item-row') || old;
  wrapper.remove();
  const destination = item.done ? $('done-items') : $('items');
  if (destination.id === 'items' && destination.querySelector('.empty')) destination.innerHTML = '';
  const html = item.done
    ? `<div class="done-item-row" style="${categoryCss(categoryTheme(item.category_id, categories))}">${itemMarkup(item)}<button class="delete-done-item" type="button" data-delete-done="${esc(item.id)}" aria-label="Удалить навсегда: ${esc(item.title)}" title="Удалить навсегда">✕</button></div>`
    : itemMarkup(item);
  destination.insertAdjacentHTML('beforeend', html);
  const active = selectedCategoryItems().filter(row => !row.done);
  const completed = selectedCategoryItems().filter(row => row.done);
  $('count').textContent = active.length;
  $('done-count').textContent = completed.length;
  $('completed').hidden = completed.length === 0;
  if (!active.length) $('items').innerHTML = '<div class="empty"><strong>Всё под рукой</strong><p>Добавьте то, что нужно купить.</p></div>';
  renderPickup();
  status();
  schedulePageHeight();
}

const pendingKey = () => `pokupki-pending:${url}:${user?.id}`;
const acceptedRpcs = new Set(['add_shopping_items','add_shopping_items_to_category','set_shopping_done','delete_completed_shopping_items','add_shopping_tasks','set_shopping_task_done']);
function savePending(value) {
  pending = value;
  try { if (value) sessionStorage.setItem(pendingKey(), JSON.stringify(value)); else sessionStorage.removeItem(pendingKey()); }
  catch { /* Retry remains available while this window is open. */ }
}
function restorePending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey()) || 'null');
    if (value && acceptedRpcs.has(value.rpc) && value.args?.p_request_id) {
      if (value.rpc === 'set_shopping_done') {
        checkboxQueue?.importLegacy(value.args);
        sessionStorage.removeItem(pendingKey());
        return;
      }
      if (value.rpc === 'set_shopping_task_done') {
        // Preserve the request UUID from old versions with pending task changes.
        taskQueue?.importLegacy(value.args);
        sessionStorage.removeItem(pendingKey());
        return;
      }
      pending = value;
      if (value.rpc === 'add_shopping_items' || value.rpc === 'add_shopping_items_to_category') {
        $('new-items').value = value.args.p_titles.join('\n');
        selectedCategory = value.rpc === 'add_shopping_items_to_category' ? value.args.p_category_id : 'general';
      }
      if (value.rpc === 'add_shopping_tasks') {
        $('new-tasks').value = value.args.p_titles.join('\n');
        activatePage('tasks');
      }
      notice(value.rpc === 'delete_completed_shopping_items'
        ? 'Удаление ещё не подтверждено сервером. Нажмите «Повторить удаление» в форме добавления: повтор безопасен.'
        : 'Предыдущая отправка не подтверждена. Нажмите «Повторить отправку»: второй запрос не создаст дубликаты.');
    }
  } catch { /* Ignore invalid local state. */ }
}
async function pagedRead(table, listId) {
  let rows = [], offset = 0;
  while (true) {
    const { data, error } = await db.from(table).select('*').eq('list_id', listId)
      .order('created_at', { ascending: true }).order(table === 'shopping_pickups' ? 'item_id' : 'id', { ascending: true }).range(offset, offset + 499);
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
    if (!own) {
      member = null; members = []; items = []; tasks = []; categories = [];
      pickupIds = new Set(); pickupFresh = false;
      stopPurchaseCelebration(); clearPrivateStickers();
      offlineSnapshotAvailable = false;
      try { localStorage.removeItem(offlineKey(user.id)); } catch {}
      throw new Error('NO_ACCESS');
    }
    const readRevision = shoppingRevision;
    const rows = await pagedRead('shopping_items', own.list_id);
    if (epoch !== generation) return;
    const wasDifferent = member?.list_id !== own.list_id;
    members = roster; member = own;
    // Do not overwrite a newer local mutation with a read started before it.
    if (readRevision === shoppingRevision) { items = mergeLocalRows(rows, offlineAddQueue?.rows('shopping',user.id,own.list_id) || []); fresh = true; }
    showOwnTasksFirst();
    try {
      const categoryRows = await pagedRead('shopping_categories', own.list_id);
      if (epoch !== generation) return;
      categories = categoryRows; categoriesFresh = true; categoriesError = '';
      if (![GENERAL_CATEGORY, ALL_CATEGORY].includes(selectedCategory) && !categories.some(c => c.id === selectedCategory)) {
        selectedCategory = GENERAL_CATEGORY; saveCategorySelection();
      }
      if (!categoryChannel) subscribeCategories(own.list_id);
    } catch (error) {
      if (epoch !== generation) return;
      if (!offlineSnapshotAvailable) categoriesFresh = false;
      categoriesError = error.code === '42P01' || error.code === 'PGRST205' || /shopping_categories/.test(error.message || '')
        ? 'Для категорий сначала нужно применить supabase/003_categories.sql. Общие покупки продолжают работать.'
        : 'Категории сейчас недоступны. Потяните экран вниз, чтобы повторить.';
      // Preserve the last successfully loaded categories; no destructive fallback.
    }
    // PVZ is a reference table, never duplicate shopping items.
    try {
      const atRevision = pickupRevision;
      const pvzRows = await pagedRead('shopping_pickups', own.list_id);
      if (epoch !== generation) return;
      if (atRevision === pickupRevision) pickupIds = new Set(pvzRows.map(row => row.item_id));
      else schedulePickupReconcile();
      pickupFresh = true; pickupError = '';
      if (!pickupChannel) subscribePickups(own.list_id);
    } catch (error) {
      if (epoch !== generation) return;
      pickupError = ['42P01','PGRST205'].includes(error.code)
        ? 'Для страницы ПВЗ нужно выполнить supabase/007_pickups.sql.'
        : 'Не удалось обновить ПВЗ, показываем сохранённый список.';
    }
    if (wasDifferent) fillAssignees();
    if (wasDifferent || loadedStickers.size < 5) warmPrivateStickerImages(user?.id);
    if (pending?.rpc === 'add_shopping_tasks') $('task-assignee').value = pending.args.p_assignee;
    if (!pending && !checkboxQueue?.size() && !taskQueue?.size() && !pickupQueue?.size()) notice();
    if (!channel) subscribe(own.list_id);

    // New tasks live in a SEPARATE table. A missing migration or task-only error
    // must not break shopping list, existing pushes, or auth.
    try {
      const taskReadRevision = taskRevision;
      const taskRows = await pagedRead('shopping_tasks', own.list_id);
      if (epoch !== generation) return;
      if (taskReadRevision === taskRevision) tasks = mergeLocalRows(taskRows, offlineAddQueue?.rows('task',user.id,own.list_id) || []);
      else scheduleTaskReconcile(); // Old server snapshot cannot undo a new local tap.
      tasksFresh = true; tasksError = '';
      if (!taskChannel) subscribeTasks(own.list_id);
    } catch (error) {
      if (epoch !== generation) return;
      if (!offlineSnapshotAvailable) tasksFresh = false;
      tasksError = error.code === '42P01' || error.code === 'PGRST205' || /shopping_tasks/.test(error.message || '')
        ? 'Для списка дел ещё нужно применить supabase/002_tasks.sql в SQL Editor. Покупки продолжают работать.'
        : 'Не удалось загрузить дела. Проверьте подключение и потяните вниз для повторной попытки.';
    }
  } catch (error) {
    if (epoch !== generation) return;
    // A temporary connection failure must not discard a previously verified offline snapshot.
    if (!offlineSnapshotAvailable || error.message === 'NO_ACCESS') { fresh = false; tasksFresh = false; }
    notice(error.message === 'NO_ACCESS'
      ? 'Этот аккаунт ещё не подключён к общему списку.'
      : offlineSnapshotAvailable ? 'Связи с сервером пока нет. Показываем сохранённую копию; изменения отправятся при подключении.' : 'Не удалось получить свежий список. Проверьте интернет или состояние базы в Supabase, затем потяните экран вниз.');
  } finally {
    if (epoch === generation) {
      loading = false; saveSnapshot(); render();
      offlineAddQueue?.wake();
      checkboxQueue?.wake();
      taskQueue?.wake();
      pickupQueue?.wake();
      if (refreshQueued) { refreshQueued = false; setTimeout(refresh, 300); }
    }
  }
}
// Unlike refresh(), this reloads ONLY the shopping items. It does not wait for
// members, categories and tasks to be queried again after every checkbox tap.
async function refreshShoppingFast() {
  if (!user || !member || !navigator.onLine) return;
  const epoch = generation, revision = shoppingRevision, listId = member.list_id;
  const rows = await pagedRead('shopping_items', listId);
  if (epoch !== generation || revision !== shoppingRevision || member?.list_id !== listId) return;
  // Typical self-acknowledgement changes only row version. In that case the
  // correct state is already painted; avoid a second full DOM reconstruction.
  const visuallyChanged = rows.length !== items.length || rows.some((row, i) => {
    const old = items[i];
    return !old || row.id !== old.id || row.title !== old.title ||
      row.category_id !== old.category_id || row.done !== old.done || row.done_by !== old.done_by;
  });
  items = mergeLocalRows(rows, offlineAddQueue?.rows('shopping',user.id,listId) || []);
  fresh = true;
  saveSnapshot();
  if (visuallyChanged) { renderShopping(); renderPickup(); }
  else status();
}
let shoppingReconcileTimer = null;
function scheduleShoppingReconcile() {
  if (shoppingReconcileTimer !== null) return;
  shoppingReconcileTimer = setTimeout(() => {
    shoppingReconcileTimer = null;
    void refreshShoppingFast().catch(() => { /* Periodic refresh remains a fallback. */ });
  }, 130);
}
// On task writes/realtime, reload ONLY tasks. Do not fetch categories or purchases.
async function refreshTasksFast() {
  if (!user || !member || !navigator.onLine) return;
  const epoch = generation, revision = taskRevision, listId = member.list_id;
  const rows = await pagedRead('shopping_tasks', listId);
  if (epoch !== generation || member?.list_id !== listId) return;
  if (revision !== taskRevision) { scheduleTaskReconcile(); return; }
  const visuallyChanged = rows.length !== tasks.length || rows.some((row, i) => {
    const old = tasks[i];
    return !old || row.id !== old.id || row.title !== old.title ||
      row.assigned_to !== old.assigned_to || row.created_by !== old.created_by ||
      row.done !== old.done || row.done_by !== old.done_by;
  });
  tasks = mergeLocalRows(rows, offlineAddQueue?.rows('task',user.id,listId) || []);
  tasksFresh = true;
  saveSnapshot();
  tasksError = '';
  if (visuallyChanged) renderTasks();
  else status();
}
function scheduleTaskReconcile() {
  if (taskReconcileTimer !== null) return;
  taskReconcileTimer = setTimeout(() => {
    taskReconcileTimer = null;
    void refreshTasksFast().catch(() => { /* Periodic refresh remains a fallback. */ });
  }, 130);
}
async function refreshPickupsFast() {
  if (!user || !member || !navigator.onLine) return;
  const epoch=generation, revision=pickupRevision, listId=member.list_id;
  const rows=await pagedRead('shopping_pickups',listId);
  if (epoch!==generation || member?.list_id!==listId) return;
  if (revision!==pickupRevision) {schedulePickupReconcile();return;}
  pickupIds = new Set(rows.map(row=>row.item_id));
  pickupFresh=true;pickupError='';saveSnapshot();renderPickup();pickupQueue?.wake();
}
function schedulePickupReconcile() {
  if (pickupReconcileTimer!==null) return;
  pickupReconcileTimer=setTimeout(()=>{
    pickupReconcileTimer=null;
    void refreshPickupsFast().catch(()=>{});
  },130);
}
function subscribePickups(listId) {
  const epoch=generation;
  pickupChannel=db.channel(`pickup:${listId}`)
    .on('postgres_changes',{event:'*',schema:'public',table:'shopping_pickups',filter:`list_id=eq.${listId}`},()=>schedulePickupReconcile())
    .subscribe(state=>{if(epoch===generation && state==='SUBSCRIBED') schedulePickupReconcile();});
}
function subscribe(listId) {
  const epoch = generation;
  channel = db.channel(`shopping:${listId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_items', filter:`list_id=eq.${listId}` }, () => scheduleShoppingReconcile())
    .subscribe(state => {
      if (epoch !== generation) return;
      realtime = state === 'SUBSCRIBED';
      if (realtime) refresh();
    });
}
function subscribeCategories(listId) {
  const epoch = generation;
  categoryChannel = db.channel(`categories:${listId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_categories', filter:`list_id=eq.${listId}` }, () => refresh())
    .subscribe(state => { if (epoch === generation && state === 'SUBSCRIBED') refresh(); });
}
function subscribeTasks(listId) {
  const epoch = generation;
  taskChannel = db.channel(`tasks:${listId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'shopping_tasks', filter:`list_id=eq.${listId}` }, () => scheduleTaskReconcile())
    .subscribe(state => { if (epoch === generation && state === 'SUBSCRIBED') scheduleTaskReconcile(); });
}
async function sendPending() {
  if (!pending || busy || !fresh || !navigator.onLine || (isTaskPending() && !tasksFresh)) return;
  busy = true; status(); notice();
  const request = pending, isTask = isTaskPending();
  try {
    const { error } = await db.rpc(request.rpc, request.args);
    if (error) throw error;
    savePending(null);
    if (request.rpc === 'add_shopping_items' || request.rpc === 'add_shopping_items_to_category') $('new-items').value = '';
    if (request.rpc === 'add_shopping_tasks') $('new-tasks').value = '';
    if (!isTask) { selection = false; selected.clear(); }
    await refresh();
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
      notice(request.rpc === 'delete_completed_shopping_items'
        ? 'Сервер не подтвердил удаление. Нажмите «Повторить удаление» в форме добавления — повтор безопасен.'
        : 'Сервер не подтвердил отправку. Нажмите «Повторить отправку». Если запрос уже дошёл, второй раз он не выполнится.');
    }
  } finally { busy = false; render(); checkboxQueue?.wake(); }
}
function setDone(rows, done) {
  if (busy || pending || !fresh || !checkboxQueue) return;
  if (!rows.length || rows.length > 50) { notice('Выберите от 1 до 50 товаров.'); return; }
  const args = makeStatusPayload(rows, done, crypto.randomUUID());
  // Save before paint; do not make a network call during the tap event.
  // Batch completion needs one consolidated render, single-item completion
  // takes the faster direct-DOM path.
  const wasSelecting = selection;
  selection = false;
  selected.clear();
  if (!checkboxQueue.enqueue(args)) {
    selection = wasSelecting;
    renderShopping();
  } else if (done) {
    // Only a successful local tap/batch counts; never Realtime, reloads or RPC retries.
    noteCheckedPurchases(rows.filter(row => !row.done).length);
  }
}
function setTaskDone(task) {
  if (busy || pending || !tasksFresh || !taskQueue || taskQueue.has(task.id)) return;
  if (!taskQueue.enqueue({
    p_request_id:crypto.randomUUID(), p_task_id:task.id, p_version:task.version, p_done:!task.done
  })) status();
}
function setPickup(itemId,wantPickup) {
  if (!user || !member || !pickupQueue || busy || pending || !fresh || pickupQueue.has(itemId)) return false;
  if (!items.some(item=>item.id===itemId)) return false;
  return pickupQueue.enqueue({p_request_id:crypto.randomUUID(),p_item_id:itemId,p_pickup:wantPickup});
}
async function setUser(nextUser) {
  if (user?.id === nextUser?.id) return;
  stopPurchaseCelebration();
  clearPrivateStickers();
  celebrationFallbackCount = 0;
  generation++; loading = false; refreshQueued = false;
  checkboxQueue?.stop(); checkboxQueue = null;
  taskQueue?.stop(); taskQueue = null;
  pickupQueue?.stop(); pickupQueue = null;
  offlineAddQueue?.stop(); offlineAddQueue = null;
  if (taskReconcileTimer !== null) { clearTimeout(taskReconcileTimer); taskReconcileTimer = null; }
  if (shoppingReconcileTimer !== null) { clearTimeout(shoppingReconcileTimer); shoppingReconcileTimer = null; }
  if (pickupReconcileTimer !== null) { clearTimeout(pickupReconcileTimer); pickupReconcileTimer = null; }
  if (channel) { db.removeChannel(channel); channel = null; }
  if (taskChannel) { db.removeChannel(taskChannel); taskChannel = null; }
  if (categoryChannel) { db.removeChannel(categoryChannel); categoryChannel = null; }
  if (pickupChannel) { db.removeChannel(pickupChannel); pickupChannel = null; }
  user = nextUser; member = null; members = []; items = []; tasks = []; categories = []; pickupIds = new Set(); pending = null; categoryDeletePending = null;
  const cached = user ? loadSnapshot(user.id) : null;
  offlineSnapshotAvailable = Boolean(cached);
  if (cached) {
    member = cached.member; members = cached.members;
    items = cached.items; tasks = cached.tasks; categories = cached.categories;
    pickupIds = new Set(Array.isArray(cached.pickupIds) ? cached.pickupIds : []);
    warmPrivateStickerImages(user.id);
  }
  shoppingRevision++; taskRevision++; pickupRevision++; pickupFresh = Boolean(cached?.pickupFresh); pickupError='';
  if (user) checkboxQueue = createCheckboxQueue({
    read:() => localStorage.getItem(`pokupki-checkbox-queue:${url}:${user.id}`),
    write:value => localStorage.setItem(`pokupki-checkbox-queue:${url}:${user.id}`, value),
    send:args => db.rpc('set_shopping_done', args),
    canSend:entry => Boolean(user && member && fresh && navigator.onLine && !busy && !pending && !entry.args.p_changes.some(row => offlineAddQueue?.hasRow('shopping', row.id))),
    actor:() => user?.id,
    onChange:(entry, phase) => {
      shoppingRevision++; // The small status request is already durably queued; no whole-list write during a tap.
      if (phase === 'enqueue' && entry.args.p_changes.length === 1 && !selection) {
        paintCheckboxImmediately(entry.args.p_changes[0].id);
      } else if (phase === 'ack') {
        // Only item versions changed. The displayed checkbox is already right.
        status();
      } else { renderShopping(); renderPickup(); }
    },
    onCommit:args => { items = applyShoppingStatus(items,args.p_changes,args.p_done,user.id,true); shoppingRevision++; saveSnapshot(); },
    onProblem:message => { notice(message); if (member && navigator.onLine) scheduleShoppingReconcile(); },
    onDrain:() => {
      if ($('notice').textContent.startsWith('Пока нет подтверждения')) notice();
      if (member && navigator.onLine) scheduleShoppingReconcile();
    },
    schedule:callback => requestAnimationFrame(() => setTimeout(callback, 0)),
  });
  if (user) taskQueue = createTaskQueue({
    read:() => { try { return localStorage.getItem(`pokupki-task-queue:${url}:${user.id}`); } catch { return null; } },
    write:value => localStorage.setItem(`pokupki-task-queue:${url}:${user.id}`, value),
    send:args => db.rpc('set_shopping_task_done', args),
    canSend:entry => Boolean(user && member && tasksFresh && navigator.onLine && !busy && !pending && !offlineAddQueue?.hasRow('task', entry.args.p_task_id)),
    actor:() => user?.id,
    onChange:(entry, phase) => {
      taskRevision++; // Keep taps synchronous and cheap; the queue persists before painting.
      if (phase === 'enqueue') paintTaskImmediately(entry.args.p_task_id);
      else if (phase === 'ack') status();
      else renderTasks();
    },
    onCommit:args => { tasks = applyTaskStatus(tasks,args,user.id,true); taskRevision++; saveSnapshot(); },
    onProblem:message => { notice(message); if (member && navigator.onLine) scheduleTaskReconcile(); },
    onDrain:() => {
      if ($('notice').textContent.startsWith('Пока нет подтверждения выполнения дела')) notice();
      if (member && navigator.onLine) scheduleTaskReconcile();
    },
    schedule:callback => requestAnimationFrame(() => setTimeout(callback, 0)),
  });
  if (user) pickupQueue = createPickupQueue({
    read:()=>localStorage.getItem(`pokupki-pickup-queue:${url}:${user.id}`),
    write:value=>localStorage.setItem(`pokupki-pickup-queue:${url}:${user.id}`,value),
    send:args=>db.rpc('set_shopping_pickup',args),
    canSend:entry=>Boolean(user && member && pickupFresh && fresh && navigator.onLine && !busy && !pending &&
      !offlineAddQueue?.hasRow('shopping',entry.args.p_item_id)),
    onChange:(entry,phase)=>{pickupRevision++; if(phase!=='ack') {renderShopping();renderPickup();} else status();},
    onCommit:args=>{if(args.p_pickup)pickupIds.add(args.p_item_id);else pickupIds.delete(args.p_item_id);pickupRevision++;saveSnapshot();},
    onProblem:message=>{notice(message);if(navigator.onLine)schedulePickupReconcile();},
    onDrain:()=>{if(navigator.onLine)schedulePickupReconcile();},
    schedule:callback=>requestAnimationFrame(()=>setTimeout(callback,0)),
  });
  if (user) offlineAddQueue = createOfflineAddQueue({
    read:() => localStorage.getItem(`pokupki-add-queue:${url}:${user.id}`),
    write:value => persistQueueValue(`pokupki-add-queue:${url}:${user.id}`,value),
    send:entry => db.rpc(entry.kind === 'shopping' ? 'add_shopping_items_offline' : 'add_shopping_tasks_offline', entry.args),
    canSend:() => Boolean(user && member && navigator.onLine && !busy && !pending),
    onEnqueue:entry => {
      mergeQueuedAdditions();
      if (entry.kind === 'shopping') { shoppingRevision++; renderShopping(); renderPickup(); }
      else { taskRevision++; renderTasks(); }
    },
    onCommit:entry => {
      // A removed category is reconciled to General without losing additions.
      if (entry.kind === 'shopping') {
        const ids = new Set(entry.args.p_entries.map(row => row.id));
        items = items.map(row => ids.has(row.id) && row.version === 1
          ? { ...row, category_id: entry.args.p_category_id } : row);
        shoppingRevision++;
        renderShopping(); renderPickup();
      }
      // The local rows retain their server-accepted UUIDs. Checkboxes may now sync.
      saveSnapshot(); status();
      checkboxQueue?.wake(); taskQueue?.wake(); pickupQueue?.wake();
      if (entry.kind === 'shopping') scheduleShoppingReconcile();
      else scheduleTaskReconcile();
    },
    onProblem:message => { notice(message); status(); },
    onDrain:() => { checkboxQueue?.wake(); taskQueue?.wake(); pickupQueue?.wake(); if (navigator.onLine) {scheduleShoppingReconcile(); scheduleTaskReconcile();} },
    schedule:callback => requestAnimationFrame(() => setTimeout(callback,0)),
  });
  mergeQueuedAdditions();
  selectedCategory = user ? restoreCategorySelection() : 'general';
  fresh = Boolean(cached?.fresh); tasksFresh = Boolean(cached?.tasksFresh); categoriesFresh = Boolean(cached?.categoriesFresh); tasksError = ''; categoriesError = ''; realtime = false;
  selected.clear(); selection = false;
  $('new-items').value = ''; $('new-tasks').value = ''; $('task-assignee').innerHTML = '';
  if (cached) fillAssignees();
  notice(); $('shopping').hidden = !user; $('top-header').hidden = Boolean(user);
  activatePage('buy'); render();
  if (user) { restorePending(); offlineAddQueue?.wake(); checkboxQueue?.wake(); taskQueue?.wake(); await refresh(); }
}

// Long-press one active purchase. Native scroll/page-swipe cancels the hold.
// Once held, a short, brisk UP flick launches the item automatically; no dragging to the box.
const PICKUP_HOLD_MS = 350; // Slightly faster than v8 (440 ms), still distinct from an ordinary tap.
let pickupHold = null, suppressBuyClickUntil = 0;
function positionFloating(x,y) {
  const floating=$('pickup-floating');
  if (!pickupHold?.rect)return;
  floating.style.transform=`translate3d(${x-pickupHold.startX}px,${y-pickupHold.startY}px,0)`;
}
function showPickupGesture() {
  if (!pickupHold || pickupHold.active) return;
  const item=items.find(row=>row.id===pickupHold.itemId);
  if (!item || pickupQueue?.has(item.id)) {pickupHold=null;return;}
  if ((pickupQueue ? pickupQueue.project(pickupIds) : pickupIds).has(item.id)) {
    pickupHold=null;notice('Эта покупка уже находится в «Что забрать».');return;
  }
  pickupHold.active=true;pickupHold.activatedAt=Date.now();
  pickupHold.lastMoveAt=0;pickupHold.flickStartAt=0;
  pickupHold.lastVelocityY=0;pickupHold.lastMoveWasUnreliable=false;pickupHold.thrown=false;
  pageDrag=null;pull=null;resetPull();
  const rect=pickupHold.rect, floating=$('pickup-floating');
  floating.textContent=item.title;
  floating.style.left=`${rect.left}px`;
  floating.style.top=`${rect.top}px`;
  floating.style.width=`${rect.width}px`;
  floating.style.transform='translate3d(0,0,0)';
  $('pickup-drop').classList.remove('ready');
  $('pickup-gesture').dataset.itemId=pickupHold.itemId;
  $('pickup-gesture').hidden=false;
}
function closePickupGesture() {
  if(pickupHold?.timer)clearTimeout(pickupHold.timer);
  pickupHold=null;$('pickup-gesture').hidden=true;delete $('pickup-gesture').dataset.itemId;
  $('pickup-drop').classList.remove('ready');
}
function confirmPickupGesture() {
  const id=pickupHold?.itemId;
  if (!id || !setPickup(id,true)) {
    closePickupGesture();
    notice('ПВЗ не изменён: проверьте, сохранён ли список на этом iPhone.');
    return;
  }
  // Auto-launch to PVZ from the finger position, even after only ~16px of travel.
  // Membership is queued durably BEFORE animation; the visual path cannot lose it.
  const floating=$('pickup-floating'), drop=$('pickup-drop');
  const dropRect=drop.getBoundingClientRect();
  const destinationX=dropRect.left+dropRect.width/2-floating.offsetWidth/2-parseFloat(floating.style.left);
  const destinationY=dropRect.top+dropRect.height/2-floating.offsetHeight/2-parseFloat(floating.style.top);
  if (typeof floating.animate === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const animation=floating.animate([
      {transform:floating.style.transform,opacity:1,offset:0},
      {transform:`translate3d(${destinationX * .55}px,${destinationY * .55}px,0) scale(.8) rotate(-4deg)`,opacity:1,offset:.46},
      {transform:`translate3d(${destinationX}px,${destinationY}px,0) scale(.2) rotate(-9deg)`,opacity:0,offset:1}
    ],{duration:340,easing:'cubic-bezier(.12,.75,.22,1)',fill:'forwards'});
    animation.onfinish=()=>{animation.cancel();closePickupGesture();};
  } else closePickupGesture();
}
for (const containerId of ['items','done-items']) $(containerId).addEventListener('touchstart',event=>{
  if(event.touches.length!==1 || selection || !user || !member || !fresh) return;
  const button=event.target.closest('.buy-item');
  if(!button || button.disabled || pickupQueue?.has(button.dataset.id))return;
  const t=event.touches[0];
  const rect=button.getBoundingClientRect();
  closePickupGesture();
  pickupHold={itemId:button.dataset.id,startX:t.clientX,startY:t.clientY,
    lastX:t.clientX,lastY:t.clientY,lastMoveAt:0,flickStartAt:0,lastVelocityY:0,
    rect,active:false,thrown:false,timer:null,activatedAt:0};
  pickupHold.timer=setTimeout(showPickupGesture,PICKUP_HOLD_MS);
},{passive:true});
document.addEventListener('touchmove',event=>{
  if(!pickupHold || event.touches.length!==1)return;
  const t=event.touches[0], dx=t.clientX-pickupHold.startX,dy=t.clientY-pickupHold.startY;
  if(!pickupHold.active){
    if(Math.hypot(dx,dy)>11)closePickupGesture();
    return;
  }
  event.preventDefault();
  if(pickupHold.thrown)return; // Ignore trailing touch events during flight.
  const now=Date.now();
  // A first coalesced touchmove can represent a long, slow drag. Never
  // manufacture a fast flick from that single late event.
  const firstMoveIsLate = !pickupHold.lastMoveAt && (now-pickupHold.activatedAt)>240;
  pickupHold.lastMoveWasUnreliable=firstMoveIsLate;
  // The clock starts on MOVE, not on long-press activation. Waiting after
  // the box appears must not make a subsequent fast flick look "slow".
  if(!pickupHold.flickStartAt && Math.hypot(dx,dy)>3)
    pickupHold.flickStartAt=now-40;
  const dt=pickupHold.lastMoveAt ? Math.max(12,now-pickupHold.lastMoveAt) : 40;
  const segmentVelocityY=(t.clientY-pickupHold.lastY)/dt;
  // iOS may coalesce rapid touch events. Preserve the average over the
  // entire brief swipe as well as an isolated fast final segment.
  const overallVelocityY=pickupHold.flickStartAt
    ? dy/Math.max(28,now-pickupHold.flickStartAt) : 0;
  const velocityY=Math.min(segmentVelocityY,overallVelocityY);
  pickupHold.lastX=t.clientX;pickupHold.lastY=t.clientY;
  pickupHold.lastMoveAt=now;pickupHold.lastVelocityY=velocityY;
  positionFloating(t.clientX,t.clientY);
  if(!firstMoveIsLate && pickupThrowEligible(dy,velocityY,dx)){
    pickupHold.thrown=true;
    suppressBuyClickUntil=now+1000;
    confirmPickupGesture(); // Take over the flight without waiting for touchend.
    return;
  }
  $('pickup-drop').classList.toggle('ready',dy<-10 && Math.abs(dx)<Math.abs(dy));
},{passive:false,capture:true});
document.addEventListener('touchend',event=>{
  if(!pickupHold)return;
  if(!pickupHold.active){closePickupGesture();return;}
  suppressBuyClickUntil=Date.now()+1000;
  if(pickupHold.thrown)return; // Flight already started on touchmove.
  const t=event.changedTouches?.[0];
  if(!t){closePickupGesture();return;}
  const dy=t.clientY-pickupHold.startY,dx=t.clientX-pickupHold.startX;
  // Some iPhone gesture traces deliver the last movement only on touchend.
  // In that case compute speed from the last position, not hold duration.
  const now=Date.now(),dt=pickupHold.lastMoveAt?Math.max(12,now-pickupHold.lastMoveAt):40;
  const endVelocity=(t.clientY-pickupHold.lastY)/dt;
  const velocityY=Math.min(endVelocity,
    now-(pickupHold.lastMoveAt||pickupHold.activatedAt)<110 ? pickupHold.lastVelocityY : 0);
  if(!pickupHold.lastMoveWasUnreliable && pickupThrowEligible(dy,velocityY,dx)){
    pickupHold.thrown=true;
    positionFloating(t.clientX,t.clientY);
    confirmPickupGesture();
  } else {
    // A missed flick does not add anything. Keep the tap-to-send fallback.
    positionFloating(pickupHold.startX,pickupHold.startY);
    $('pickup-drop').classList.remove('ready');
    pickupHold.active=false;
    pickupHold=null;
  }
},{capture:true,passive:true});
document.addEventListener('touchcancel',()=>closePickupGesture(),{capture:true,passive:true});
$('pickup-drop').addEventListener('click',()=>{
  // Even if touchend released without a fling, this remains a fallback button.
  const id=pickupHold?.itemId || $('pickup-gesture').dataset.itemId;
  closePickupGesture();
  delete $('pickup-gesture').dataset.itemId;
  if(id && !setPickup(id,true)) notice('Не удалось отправить в ПВЗ.');
});
$('pickup-cancel').addEventListener('click',()=>{closePickupGesture();delete $('pickup-gesture').dataset.itemId;});
for (const containerId of ['items','done-items']) $(containerId).addEventListener('contextmenu',event=>{
  const button=event.target.closest('.buy-item');
  if(!button || selection || button.disabled)return;
  event.preventDefault();
  pickupHold={itemId:button.dataset.id,rect:button.getBoundingClientRect(),
    startX:button.getBoundingClientRect().left,startY:button.getBoundingClientRect().top,active:false};
  showPickupGesture();
});
// Move the entire page (title + list + composer) with touch, not just the items.
let pageDrag = null;
function adjustPageHeight() {
  if ($('shopping').hidden) return;
  const page = $(`${activePage}-page`);
  $('pages-viewport').style.height = `${Math.ceil(page.scrollHeight) + 2}px`;
}
let heightQueued = false;
function schedulePageHeight() {
  if (heightQueued) return;
  heightQueued = true;
  requestAnimationFrame(() => { heightQueued = false; adjustPageHeight(); });
}
function moveAndFadePages(progress, animate = true) {
  const opacities = getPageOpacities(progress);
  const offsets = getPageOffsets(progress, $('pages-viewport').clientWidth);
  for (const page of PAGE_ORDER) {
    const el = $(`${page}-page`);
    el.style.transition = animate ? '' : 'none';
    el.style.opacity = String(opacities[page]);
    el.style.transform = `translate3d(${offsets[page]}px,0,0)`;
  }
}
function activatePage(page) {
  if (!PAGE_ORDER.includes(page)) return;
  activePage=page;
  for (const name of PAGE_ORDER) {
    const el=$(`${name}-page`), dot=$(`dot-${name}`);
    el.inert=page!==name;
    el.style.pointerEvents=page===name?'auto':'none';
    dot.classList.toggle('active',page===name);
    if(page===name)dot.setAttribute('aria-current','page');
    else dot.removeAttribute('aria-current');
  }
  document.querySelector('.swipe-hint').textContent=page==='buy'
    ? 'Смахните влево, чтобы открыть дела'
    : page==='tasks' ? 'Смахните влево к ПВЗ или вправо к покупкам'
    : 'Смахните вправо, чтобы открыть дела';
  moveAndFadePages(pageIndex(page));schedulePageHeight();status();
}
for(const page of PAGE_ORDER) $(`dot-${page}`).addEventListener('click',()=>activatePage(page));
$('pages-viewport').addEventListener('touchstart', event => {
  if (event.touches.length!==1 || event.target.closest('.category-controls') || !($('pickup-gesture').hidden)) {pageDrag=null;return;}
  const t=event.touches[0];pageDrag={x:t.clientX,y:t.clientY,dx:0,started:Date.now(),horizontal:false};
},{passive:true});
$('pages-viewport').addEventListener('touchmove', event => {
  if (!pageDrag || event.touches.length!==1 || pickupHold?.active) return;
  const t=event.touches[0], dx=t.clientX-pageDrag.x, dy=t.clientY-pageDrag.y;
  if (!pageDrag.horizontal && Math.abs(dx)>12 && Math.abs(dx)>Math.abs(dy)*1.25)pageDrag.horizontal=true;
  if (!pageDrag.horizontal)return;
  event.preventDefault();pageDrag.dx=dx;
  moveAndFadePages(getSwipeProgress(activePage,dx,$('pages-viewport').clientWidth),false);
},{passive:false});
function finishPageDrag(cancel=false) {
  if(!pageDrag)return;
  const {horizontal,dx,started}=pageDrag;pageDrag=null;
  if(!cancel && horizontal)activatePage(pageAfterSwipe(activePage,dx,$('pages-viewport').clientWidth,Date.now()-started));
  else moveAndFadePages(pageIndex(activePage));
}
$('pages-viewport').addEventListener('touchend',()=>finishPageDrag(),{passive:true});
$('pages-viewport').addEventListener('touchcancel',()=>finishPageDrag(true),{passive:true});
window.addEventListener('resize', schedulePageHeight);
if ('ResizeObserver' in window) {
  new ResizeObserver(schedulePageHeight).observe($('buy-page'));
  new ResizeObserver(schedulePageHeight).observe($('tasks-page'));
  new ResizeObserver(schedulePageHeight).observe($('pickup-page'));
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
  if (event.target.closest('input,textarea,select,summary,.category-controls') || event.target.closest('button:not(.item)')) { pull=null; return; }
  const t=event.touches[0]; pull={ x:t.clientX, y:t.clientY, distance:0 };
}, { passive:true });
document.addEventListener('touchmove', event => {
  if (!pull || event.touches.length!==1 || pageDrag?.horizontal || pickupHold?.active) return;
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
  const shouldRefresh=pulling && pull.distance>=92 && !pickupHold?.active && $('pickup-gesture').hidden;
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
  const unsynced = (offlineAddQueue?.size() || 0) + (checkboxQueue?.size() || 0) + (taskQueue?.size() || 0) + (pickupQueue?.size() || 0) + Number(Boolean(pending));
  if (unsynced && !window.confirm(`Есть несинхронизированные изменения (${unsynced}). Выход удалит их с этого iPhone. Всё равно выйти?`)) return;
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      await sub.unsubscribe();
      await db.functions.invoke('shopping-push-register', { body: { action: 'unsubscribe', endpoint: sub.endpoint } });
    }
  } catch { /* Sign-out still works offline. */ }
  const previousId = user?.id;
  try { if (previousId) sessionStorage.removeItem(pendingKey()); } catch {}
  try { await db.auth.signOut({ scope:'local' }); }
  catch { /* Offline sign-out still clears this device's cached list. */ }
  if (previousId) {
    try { localStorage.removeItem(authStorageKey); } catch { /* Offline logout cannot contact Supabase. */ }
    try {
      for (const prefix of ['pokupki-offline-v1','pokupki-add-queue','pokupki-checkbox-queue','pokupki-task-queue','pokupki-pickup-queue','pokupki-pending'])
        localStorage.removeItem(`${prefix}:${url}:${previousId}`);
    } catch { /* Keep signed-out UI hidden if storage is unavailable. */ }
  }
  await setUser(null);
});
$('add-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !fresh || !member || isTaskPending()) return;
  if (pending) { await sendPending(); return; }
  try {
    const titles = parseItems($('new-items').value);
    const target = targetCategoryForAdd(selectedCategory);
    const args = { p_request_id:crypto.randomUUID(), p_entries:titles.map(title => ({id:crypto.randomUUID(),title})),
      p_category_id:target === GENERAL_CATEGORY ? null : target };
    if (!offlineAddQueue?.enqueue('shopping', args)) throw new Error('Не удалось сохранить добавление на iPhone. Проверьте доступную память.');
    $('new-items').value = '';
  } catch (error) { notice(error.message); }
});
// The category rail scrolls independently; + remains FIXED at the right.
$('category-strip').addEventListener('click', event => {
  const chip = event.target.closest('[data-category]');
  if (chip && !busy && !pending) selectCategory(chip.dataset.category);
});
$('category-add').addEventListener('click', () => {
  if (!user || busy || pending || !navigator.onLine || !categoriesFresh) return;
  $('category-name').value = '';
  $('category-dialog-error').textContent = '';
  $('category-dialog-error').hidden = true;
  categoryCreatePending = null;
  $('category-dialog').showModal();
  $('category-name').focus();
});
$('category-cancel').addEventListener('click', () => { if (!busy) $('category-dialog').close(); });
$('category-name').addEventListener('input', () => { categoryCreatePending = null; });
$('category-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !user || !member || !navigator.onLine || !categoriesFresh) return;
  const errorEl = $('category-dialog-error');
  let name;
  try { name = parseCategoryName($('category-name').value); }
  catch (error) { errorEl.textContent = error.message; errorEl.hidden = false; return; }
  const existing = categories.find(c => c.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'));
  if (existing) { $('category-dialog').close(); selectCategory(existing.id); return; }
  if (categoryCreatePending?.name !== name) categoryCreatePending = { id:crypto.randomUUID(), name };
  busy = true;
  $('category-save').disabled = $('category-cancel').disabled = true;
  $('category-save').textContent = 'Создаём…';
  errorEl.hidden = true;
  status();
  try {
    const { error } = await db.rpc('create_shopping_category', {
      p_request_id:categoryCreatePending.id, p_name:name
    });
    if (error) throw error;
    const createdId = categoryCreatePending.id;
    categoryCreatePending = null;
    $('category-dialog').close();
    // Set selected ID before the refresh; it will be validated against server data.
    selectedCategory = createdId; saveCategorySelection();
    await refresh();
    selectCategory(createdId);
  } catch (error) {
    if (error.code === '23505') {
      await refresh();
      const matched = categories.find(c => c.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'));
      if (matched) { categoryCreatePending = null; $('category-dialog').close(); selectCategory(matched.id); }
      else { errorEl.textContent = 'Такая категория уже есть. Потяните вниз для обновления.'; errorEl.hidden = false; }
    } else if (['22023','42501','42883','PGRST202'].includes(error.code)) {
      categoryCreatePending = null;
      errorEl.textContent = ['42883','PGRST202'].includes(error.code)
        ? 'Сначала примените supabase/003_categories.sql в Supabase.'
        : 'Не удалось создать категорию. Проверьте название и доступ.';
      errorEl.hidden = false;
    } else {
      errorEl.textContent = 'Сервер не подтвердил создание. Нажмите «Создать» ещё раз — повтор не создаст дубликат.';
      errorEl.hidden = false;
    }
  } finally {
    busy = false;
    $('category-save').disabled = $('category-cancel').disabled = false;
    $('category-save').textContent = 'Создать';
    status();
  }
});
// Delete a shared category only after confirmation; the existing FK moves its
// shopping items (including completed ones) to the virtual «Общие» category.
$('category-delete').addEventListener('click', () => {
  if (!mayDeleteCategory(selectedCategory) || busy || pending || !navigator.onLine || !categoriesFresh) return;
  const category = categories.find(c => c.id === selectedCategory);
  if (!category) return;
  const count = items.filter(item => item.category_id === category.id).length;
  categoryDeletePending = { categoryId:category.id, name:category.name, requestId:crypto.randomUUID() };
  $('category-delete-name').textContent = category.name;
  $('category-delete-count').textContent = count
    ? `Все товары (${count}) перейдут в «Общие». Они не будут удалены.`
    : 'В этой категории нет товаров.';
  $('category-delete-error').hidden = true;
  $('category-delete-dialog').showModal();
});
$('cancel-delete-category').addEventListener('click', () => {
  if (!busy) { categoryDeletePending = null; $('category-delete-dialog').close(); }
});
$('confirm-delete-category').addEventListener('click', async () => {
  if (!categoryDeletePending || busy || !navigator.onLine || !categoriesFresh || pending) return;
  const target = categoryDeletePending;
  busy = true; status(); $('category-delete-error').hidden = true;
  try {
    const { error } = await db.rpc('delete_shopping_category', {
      p_request_id:target.requestId, p_category_id:target.categoryId
    });
    if (error) throw error;
    categoryDeletePending = null;
    selectedCategory = 'general'; saveCategorySelection();
    $('category-delete-dialog').close();
    await refresh();
  } catch (error) {
    $('category-delete-error').textContent = ['42883','PGRST202'].includes(error.code)
      ? 'Сначала примените supabase/004_delete.sql в Supabase.'
      : ['42501','22023'].includes(error.code)
        ? 'Категория уже удалена или нет доступа. Закройте окно и обновите список.'
        : 'Не удалось подтвердить удаление. Можно повторить: дубликатов не будет.';
    $('category-delete-error').hidden = false;
  } finally { busy = false; status(); }
});

// A checked-off purchase can be deleted individually or all checked-off
// purchases of the currently selected category can be cleared at once.
let doneDeletionTargets = [];
function askDeleteDone(rows) {
  if (!rows.length || busy || pending || !fresh || !navigator.onLine) return;
  doneDeletionTargets = rows.map(row => ({ id:row.id, version:row.version }));
  $('delete-done-message').textContent = rows.length === 1
    ? `Удалить «${rows[0].title}» навсегда?`
    : `Удалить купленные товары (${rows.length}) в этой категории навсегда?`;
  $('delete-done-dialog').showModal();
}
$('delete-done-all').addEventListener('click', () => {
  if (selectedCategory === ALL_CATEGORY) return;
  askDeleteDone(selectedCategoryItems().filter(item => item.done));
});
$('done-items').addEventListener('click', event => {
  const btn = event.target.closest('[data-delete-done]');
  if (!btn || btn.disabled) return;
  event.preventDefault(); event.stopPropagation();
  const row = selectedCategoryItems().find(item => item.id === btn.dataset.deleteDone && item.done);
  if (row) askDeleteDone([row]);
});
$('cancel-delete-done').addEventListener('click', () => {
  doneDeletionTargets = []; $('delete-done-dialog').close();
});
$('confirm-delete-done').addEventListener('click', async () => {
  if (!doneDeletionTargets.length || busy || pending || !fresh || !navigator.onLine) return;
  const changes = doneDeletionTargets;
  doneDeletionTargets = [];
  $('delete-done-dialog').close();
  savePending({ rpc:'delete_completed_shopping_items', args:{
    p_request_id:crypto.randomUUID(), p_changes:changes
  } });
  await sendPending();
});

$('task-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !tasksFresh || !member || isBuyPending()) return;
  if (pending) { await sendPending(); return; }
  try {
    const titles = parseItems($('new-tasks').value);
    const args = {p_request_id:crypto.randomUUID(),p_entries:titles.map(title => ({id:crypto.randomUUID(), title})),
      p_assignee:$('task-assignee').value};
    if (!offlineAddQueue?.enqueue('task',args)) throw new Error('Не удалось сохранить дело на iPhone. Проверьте доступную память.');
    $('new-tasks').value = '';
  } catch (error) { notice(error.message); }
});
$('select-mode').addEventListener('click', () => { selection = !selection; selected.clear(); render(); });
$('batch-done').addEventListener('click', () => setDone(selectedCategoryItems().filter(i => selected.has(i.id) && !i.done), true));
for (const id of ['items','done-items']) $(id).addEventListener('click', event => {
  if (Date.now() < suppressBuyClickUntil) return;
  const button = event.target.closest('[data-id]'); if (!button || button.disabled) return;
  const item = selectedCategoryItems().find(i => i.id === button.dataset.id); if (!item) return;
  if (selection && !item.done) {
    if (selected.has(item.id)) selected.delete(item.id);
    else if (selected.size < 50) selected.add(item.id);
    else notice('За один раз можно вычеркнуть до 50 товаров.');
    render();
  } else setDone([item], !item.done);
});
for(const id of ['pickup-items','pickup-done-items']) $(id).addEventListener('click',event=>{
  const remove=event.target.closest('[data-pickup-remove]');
  if(remove){event.preventDefault();event.stopPropagation();if(!remove.disabled)setPickup(remove.dataset.pickupRemove,false);return;}
  const button=event.target.closest('.pickup-item');if(!button || button.disabled)return;
  const item=displayedPickups().find(row=>row.id===button.dataset.id);
  if(item)setDone([item],!item.done);
});
for (const id of ['vova-tasks','olya-tasks','done-tasks']) $(id).addEventListener('click', event => {
  const button = event.target.closest('[data-task-id]'); if (!button || button.disabled) return;
  const task = displayedTasks().find(t => t.id === button.dataset.taskId);
  if (task) setTaskDone(task);
});
window.addEventListener('online', () => { offlineAddQueue?.retry(); checkboxQueue?.retry(); taskQueue?.retry(); pickupQueue?.retry(); if (authRecovery?.mode === 'retry') authRecovery.retry(); else refresh(); });
window.addEventListener('offline', () => { realtime = false; status(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { offlineAddQueue?.retry(); checkboxQueue?.retry(); taskQueue?.retry(); pickupQueue?.retry(); if (authRecovery?.mode === 'retry') authRecovery.retry(); else refresh(); }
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
      if (mode === 'retry' && !user) {
        const cachedUser = cachedSignedInUser();
        if (cachedUser) queueMicrotask(() => {
          if (!user && authRecovery?.mode === 'retry') authRecovery.acceptUser(cachedUser);
        });
      }
    },
  });
  $('auth-retry').addEventListener('click', () => authRecovery.retry());
  $('auth-use-login').addEventListener('click', () => authRecovery.requestLogin());
  db.auth.onAuthStateChange((event, session) => { setTimeout(() => authRecovery.handleAuthEvent(event, session), 0); });
  // An installed PWA must display a verified local snapshot immediately
  // instead of waiting for an offline auth.getSession() token-refresh timeout.
  const storedOfflineUser = cachedSignedInUser();
  if (storedOfflineUser && !navigator.onLine) {
    authRecovery.acceptUser(storedOfflineUser);
  } else {
    void authRecovery.restore();
    // iOS may report navigator.onLine=true even when there is no usable
    // connection. Do not trap a returning user on "Открываем список…".
    if (storedOfflineUser) setTimeout(() => {
      if (!user && ['restoring', 'retry'].includes(authRecovery?.mode)) {
        authRecovery.acceptUser(storedOfflineUser);
      }
    }, 1200);
  }
} else { $('setup').hidden = false; status(); }
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
    notice('Не удалось подготовить приложение для открытия без сети. Онлайн-версия доступна.');
  });
}
