// Resumable, locally optimistic queue for task completion/restoration.
// A unique request ID is persisted before painting and reused on any retry.
import { applyTaskStatus } from './task-optimistic.js';

export function createTaskQueue({ read, write, send, canSend, actor, onChange, onCommit, onProblem, onDrain, schedule }) {
  let entries = [];
  try {
    const stored = JSON.parse(read() || '[]');
    if (Array.isArray(stored)) entries = stored.filter(entry =>
      entry?.rpc === 'set_shopping_task_done' &&
      typeof entry.args?.p_request_id === 'string' &&
      typeof entry.args?.p_task_id === 'string' &&
      Number.isInteger(entry.args?.p_version) && entry.args.p_version > 0 &&
      typeof entry.args?.p_done === 'boolean'
    );
  } catch { entries = []; }
  let stopped = false, inFlight = false, scheduled = false, retryTimer = null, failures = 0;
  const persist = () => { try { write(JSON.stringify(entries)); return true; } catch { onProblem('Память iPhone переполнена: не удалось сохранить изменение без интернета.'); return false; } };
  const has = id => entries.some(entry => entry.args.p_task_id === id);
  const project = rows => entries.reduce((result, entry) => applyTaskStatus(result, entry.args, actor()), rows);

  function enqueue(args) {
    if (!args || typeof args.p_request_id !== 'string' || typeof args.p_task_id !== 'string' ||
        !Number.isInteger(args.p_version) || args.p_version < 1 || typeof args.p_done !== 'boolean' ||
        has(args.p_task_id)) return false;
    const entry = { rpc:'set_shopping_task_done', args };
    entries.push(entry);
    if (!persist()) { entries.pop(); return false; } // Don't pretend an ephemeral edit was saved.
    onChange(entry, 'enqueue');
    wake();
    return true;
  }
  async function pump() {
    if (stopped || inFlight || !entries.length || !canSend()) return;
    inFlight = true;
    const entry = entries[0];
    let completed = false;
    try {
      const { error } = await send(entry.args);
      if (error) throw error;
      if (stopped) return;
      onCommit(entry.args); // Commit into canonical copy before removing projection.
      entries.shift(); persist(); failures = 0;
      completed = true;
      onChange(entry, 'ack');
      if (!entries.length) onDrain();
    } catch (error) {
      if (stopped) return;
      const permanent = error?.code === '40001' || ['22023','42501','22P02'].includes(error?.code)
        || /STALE_TASK/.test(error?.message || '');
      if (permanent) {
        entries.shift(); persist(); failures = 0; completed = true;
        onChange(entry, 'rollback');
        onProblem('Дело уже изменилось на другом телефоне или сервер отклонил действие. Обновляем список дел.');
        onDrain();
      } else {
        // Network timeout may mean the server applied this request. Retry the SAME UUID.
        failures++;
        onProblem('Пока нет подтверждения выполнения дела. Сохранение будет повторено автоматически.');
        if (retryTimer !== null) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; wake(); }, Math.min(12000, 800 * 2 ** Math.min(failures, 4)));
      }
    } finally {
      inFlight = false;
      if (!stopped && completed && entries.length) wake();
    }
  }
  function wake() {
    if (stopped || scheduled || inFlight || retryTimer !== null || !entries.length) return;
    scheduled = true;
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
  return { enqueue, importLegacy:enqueue, project, has, size:() => entries.length, wake, retry, stop };
}
