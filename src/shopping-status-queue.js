// Local-first, crash-resumable checkbox queue. Each request keeps a UUID for
// Supabase's idempotent RPC: retry never creates duplicate side effects.
import { applyShoppingStatus } from './shopping-optimistic.js';

export function createCheckboxQueue({ read, write, send, canSend, actor, onChange, onCommit, onProblem, onDrain, schedule }) {
  let entries = [];
  try {
    const stored = JSON.parse(read() || '[]');
    if (Array.isArray(stored)) entries = stored.filter(entry =>
      entry?.rpc === 'set_shopping_done' &&
      typeof entry.args?.p_request_id === 'string' &&
      Array.isArray(entry.args.p_changes) && entry.args.p_changes.length > 0 &&
      entry.args.p_changes.length <= 50 &&
      typeof entry.args.p_done === 'boolean'
    );
  } catch { entries = []; }
  let inflight = false;
  let stopped = false;
  let retryTimer = null;
  let failures = 0;
  let scheduled = false;
  const persist = () => { try { write(JSON.stringify(entries)); return true; } catch { onProblem('Память iPhone переполнена: не удалось сохранить изменение без интернета.'); return false; } };
  const has = id => entries.some(entry => entry.args.p_changes.some(row => row.id === id));
  const project = rows => entries.reduce((result, entry) =>
    applyShoppingStatus(result, entry.args.p_changes, entry.args.p_done, actor()), rows);

  function queueRequest(args) {
    if (!args || !Array.isArray(args.p_changes) || args.p_changes.length < 1 ||
      args.p_changes.length > 50 || typeof args.p_done !== 'boolean') return false;
    if (args.p_changes.some(change => has(change.id))) return false;
    const entry = { rpc:'set_shopping_done', args };
    entries.push(entry);
    if (!persist()) { entries.pop(); return false; } // Must survive restart before display.
    onChange(entry, 'enqueue');
    wake();
    return true;
  }
  async function pump() {
    if (stopped || inflight || !entries.length || !canSend()) return;
    inflight = true;
    const entry = entries[0];
    let completed = false;
    try {
      const { error } = await send(entry.args);
      if (error) throw error;
      if (stopped) return;
      // Project server-confirmed status into the local canonical copy before
      // removing the optimistic layer; no visual flash/revert while loading.
      onCommit(entry.args);
      completed = true;
      entries.shift();
      persist();
      failures = 0;
      onChange(entry, 'ack');
      if (!entries.length) onDrain();
    } catch (error) {
      if (stopped) return;
      const permanent = error?.code === '40001' || ['22023','42501','22P02'].includes(error?.code)
        || /STALE_ITEMS/.test(error?.message || '');
      if (permanent) {
        entries.shift();
        persist();
        failures = 0;
        onChange(entry, 'rollback'); // Roll back only the rejected request.
        onProblem('Покупка уже изменилась на другом телефоне или сервер отклонил действие. Список обновится автоматически.');
        onDrain();
        completed = true;
      } else {
        // If the server committed but the reply was lost, re-send the SAME UUID.
        // Keep the visual checkmark while we verify; never claim it was saved.
        failures++;
        onProblem('Пока нет подтверждения от сервера. Сохранение будет повторено автоматически.');
        if (retryTimer !== null) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; wake(); }, Math.min(12000, 800 * 2 ** Math.min(failures, 4)));
      }
    } finally {
      inflight = false;
      if (!stopped && completed && entries.length) wake();
    }
  }
  function wake() {
    if (stopped || scheduled || inflight || retryTimer !== null || !entries.length) return;
    scheduled = true;
    // Let iOS paint the checkmark before running auth/fetch and event handlers.
    schedule(() => { scheduled = false; void pump(); });
  }
  function retry() {
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
    wake();
  }
  function stop() {
    stopped = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
  }
  return { enqueue:queueRequest, importLegacy:queueRequest, project, has, size:() => entries.length, wake, retry, stop };
}
