import { projectPickupIds } from './pickup-state.js';

// Persistent, optimistic and idempotent PVZ membership changes. Serialized
// changes to each item prevent a delayed add from undoing a later removal.
export function createPickupQueue({read,write,send,canSend,onChange,onCommit,onProblem,onDrain,schedule}) {
  let entries = [];
  try {
    const parsed = JSON.parse(read() || '[]');
    if (Array.isArray(parsed)) entries = parsed.filter(entry =>
      entry?.rpc === 'set_shopping_pickup' &&
      typeof entry.args?.p_request_id === 'string' &&
      typeof entry.args?.p_item_id === 'string' &&
      typeof entry.args?.p_pickup === 'boolean'
    );
  } catch { entries = []; }
  let stopped = false, inflight = false, scheduled = false, retryTimer = null, failures = 0;
  const persist = () => { try { write(JSON.stringify(entries)); return true; } catch { onProblem('Память iPhone переполнена: действие ПВЗ не сохранилось.'); return false; } };
  const has = id => entries.some(entry => entry.args.p_item_id === id);
  const project = ids => projectPickupIds(ids, entries);
  function enqueue(args) {
    if (!args || typeof args.p_request_id !== 'string' || typeof args.p_item_id !== 'string' ||
      typeof args.p_pickup !== 'boolean' || has(args.p_item_id)) return false;
    const entry = {rpc:'set_shopping_pickup',args};
    entries.push(entry);
    if (!persist()) { entries.pop(); return false; }
    onChange(entry,'enqueue'); wake(); return true;
  }
  async function pump() {
    if (stopped || inflight || !entries.length || !canSend(entries[0])) return;
    inflight = true;
    const entry = entries[0];
    let completed = false;
    try {
      const {error} = await send(entry.args);
      if (error) throw error;
      if (stopped) return;
      onCommit(entry.args);
      entries.shift(); persist(); failures = 0; completed = true;
      onChange(entry,'ack');
      if (!entries.length) onDrain();
    } catch (error) {
      if (stopped) return;
      const permanent = ['22023','42501','22P02'].includes(error?.code) ||
        /INVALID_PICKUP|NO_ACCESS|REQUEST_MISMATCH/.test(error?.message || '');
      if (permanent) {
        entries.shift(); persist(); failures=0; completed=true;
        onChange(entry,'rollback');
        onProblem('Не удалось изменить список ПВЗ. Проверяем актуальные товары.');
        onDrain();
      } else {
        failures++;
        onProblem('Изменение ПВЗ сохранено на iPhone, но ещё не подтверждено сервером.');
        if (retryTimer !== null) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {retryTimer = null; wake();},Math.min(12000,800*2**Math.min(failures,4)));
      }
    } finally {
      inflight = false;
      if (!stopped && completed && entries.length) wake();
    }
  }
  function wake() {
    if (stopped || scheduled || inflight || retryTimer !== null || !entries.length) return;
    scheduled = true;
    schedule(() => {scheduled=false; void pump();});
  }
  function retry() {if (retryTimer!==null) {clearTimeout(retryTimer);retryTimer=null;} wake();}
  function stop() {stopped=true;if(retryTimer!==null)clearTimeout(retryTimer);}
  return {enqueue,has,project,size:()=>entries.length,wake,retry,stop};
}
