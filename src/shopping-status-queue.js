// Persisted, idempotent shopping-status OUTBOX. Unsent gestures are compacted
// to the desired final value per item. Once an RPC has been attempted, its
// UUID/payload are immutable: its response may have been lost after commit.
import { applyShoppingStatus } from './shopping-optimistic.js';

export function createCheckboxQueue({ read, write, send, canSend, actor, onChange, onCommit, onProblem, onDrain, schedule, rebase }) {
  let entries = [];
  try {
    const stored = JSON.parse(read() || '[]');
    if (Array.isArray(stored)) entries = stored.filter(entry =>
      entry?.rpc === 'set_shopping_done' && typeof entry.args?.p_request_id === 'string' &&
      Array.isArray(entry.args.p_changes) && entry.args.p_changes.length > 0 &&
      entry.args.p_changes.length <= 50 && typeof entry.args.p_done === 'boolean'
    );
  } catch { entries = []; }
  let inflight = false, stopped = false, retryTimer = null, failures = 0, scheduled = false;
  const persist = () => {
    try { write(JSON.stringify(entries)); return true; }
    catch { onProblem('Память iPhone переполнена: не удалось сохранить изменение без интернета.'); return false; }
  };
  const has = id => entries.some(e => e.args.p_changes.some(r => r.id === id));
  const project = rows => entries.reduce((result, entry) => {
    const versions = new Map(entry.args.p_changes.map(change => [change.id, change.version + 1]));
    return applyShoppingStatus(result, entry.args.p_changes, entry.args.p_done, actor())
      .map(row => versions.has(row.id) ? { ...row, version:Math.max(row.version, versions.get(row.id)) } : row);
  }, rows);

  function enqueue(args, baseRows) {
    if (!args || !Array.isArray(args.p_changes) || args.p_changes.length < 1 ||
      args.p_changes.length > 50 || typeof args.p_done !== 'boolean') return false;
    if (!baseRows) return enqueueLegacy(args); // backwards compatibility for old callers/tests
    const before = entries;
    const next = entries.map(e => ({...e, args:{...e.args, p_changes:e.args.p_changes.map(r=>({...r}))}}));
    const finalChanges = [];
    for (const change of args.p_changes) {
      const base = baseRows.find(row => row.id === change.id);
      if (!base) return false;
      let expectedVersion = base.version, expectedDone = base.done;
      // An attempted request must be retried exactly as-is. Subsequent unsent
      // toggles become ONE request after the attempted request finishes.
      for (let i=0; i<next.length; i++) {
        const e = next[i];
        const match = e.args.p_changes.find(r=>r.id===change.id);
        if (!match) continue;
        if (e.attempted || (inflight && i===0)) {
          expectedVersion = match.version + 1;
          expectedDone = e.args.p_done;
        } else {
          e.args.p_changes = e.args.p_changes.filter(r=>r.id!==change.id);
          if (e.args.p_changes.length) e.args.p_request_id = crypto.randomUUID();
        }
      }
      if (expectedDone !== args.p_done) finalChanges.push({ id:change.id, version:expectedVersion });
    }
    entries = next.filter(e => e.args.p_changes.length);
    if (finalChanges.length) entries.push({ rpc:'set_shopping_done', args:{...args, p_changes:finalChanges}, attempted:false });
    if (!persist()) { entries = before; return false; }
    onChange({rpc:'set_shopping_done', args}, 'enqueue');
    if (!entries.length) onDrain();
    wake();
    return true;
  }
  function enqueueLegacy(args) {
    for (const change of args.p_changes) {
      const previous = [...entries].reverse().find(e => e.args.p_changes.some(r => r.id===change.id));
      if (!previous) continue;
      const last = previous.args.p_changes.find(r=>r.id===change.id);
      if (change.version!==last.version+1) return false;
    }
    const entry={rpc:'set_shopping_done',args};
    entries.push(entry);
    if(!persist()){entries.pop();return false;}
    onChange(entry,'enqueue');wake();return true;
  }
  // When the user deletes a completed item, pending non-attempted changes
  // are no longer relevant. Never discard an RPC that may have reached server.
  function discardUnsent(ids) {
    const wanted = new Set(ids), before = entries;
    entries = entries.map((entry,i) => {
      if (entry.attempted || (inflight && i===0)) return entry;
      const changes=entry.args.p_changes.filter(c=>!wanted.has(c.id));
      return changes.length===entry.args.p_changes.length ? entry :
        { ...entry, args:{...entry.args,p_changes:changes,p_request_id:crypto.randomUUID()} };
    }).filter(e=>e.args.p_changes.length);
    if (!persist()) {entries=before;return false;}
    onChange({args:{p_changes:[...wanted].map(id=>({id}))}}, 'compact');
    return true;
  }
  async function pump() {
    if (stopped || inflight || !entries.length || !canSend(entries[0])) return;
    inflight = true;
    const entry = entries[0]; let completed = false;
    try {
      if (!entry.attempted) {
        entry.attempted=true;
        if (!persist()) {entry.attempted=false;return;}
      }
      const {error} = await send(entry.args);
      if (error) throw error;
      if (stopped) return;
      onCommit(entry.args);
      completed = true;
      entries.shift(); persist(); failures = 0;
      onChange(entry,'ack');
      if (!entries.length) onDrain();
    } catch (error) {
      if (stopped) return;
      const permanent = error?.code === '40001' || ['22023','42501','22P02'].includes(error?.code)
        || /STALE_ITEMS/.test(error?.message || '');
      if (error?.code === '40001' && rebase) {
        // Another phone changed a version. Preserve THIS phone's final intent,
        // not an intermediate toggle, and retry once rebased to server state.
        try {
          const ids = new Set(entry.args.p_changes.map(c=>c.id));
          const desired = new Map();
          for (const queued of entries) for(const c of queued.args.p_changes)
            if(ids.has(c.id)) desired.set(c.id,queued.args.p_done);
          const remote = await rebase([...ids]);
          if (stopped) return;
          const retained=[];
          for (const queued of entries) {
            const keep=queued.args.p_changes.filter(c=>!ids.has(c.id));
            if(keep.length===queued.args.p_changes.length)retained.push(queued);
            else if(keep.length)retained.push({...queued,attempted:false,
              args:{...queued.args,p_changes:keep,p_request_id:crypto.randomUUID()}});
          }
          for (const [id,want] of desired) {
            const server=remote.get(id);
            if(server && server.done!==want)retained.push({rpc:'set_shopping_done',attempted:false,
              args:{p_request_id:crypto.randomUUID(),p_changes:[{id,version:server.version}],p_done:want}});
          }
          entries=retained;
          persist();failures=0;completed=true;
          onChange(entry,'rebase');
          if(!entries.length)onDrain();
        } catch {
          failures++;
          onProblem('Связь нестабильна. Последнее состояние товара остаётся на iPhone до синхронизации.');
          retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(15000,1000*2**Math.min(failures,4)));
        }
      } else if (permanent) {
        const rejectedIds = new Set(entry.args.p_changes.map(c=>c.id));
        entries = entries.slice(1).filter(followup => !followup.args.p_changes.some(c=>rejectedIds.has(c.id)));
        persist(); failures=0;completed=true;
        onChange(entry,'rollback');
        onProblem('Товар изменили на другом устройстве или сервер отклонил действие. Перезагружаем состояние.');
        onDrain();
      } else {
        failures++;
        onProblem('Изменение сохранено на iPhone. Синхронизация повторится автоматически.');
        if (retryTimer!==null) clearTimeout(retryTimer);
        retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(12000,800*2**Math.min(failures,4)));
      }
    } finally {
      inflight = false;
      if (!stopped && completed && entries.length) wake();
    }
  }
  function wake() {
    if (stopped || scheduled || inflight || retryTimer!==null || !entries.length) return;
    scheduled=true;schedule(()=>{scheduled=false;void pump();});
  }
  function retry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}wake();}
  function stop(){stopped=true;if(retryTimer!==null)clearTimeout(retryTimer);}
  return {enqueue,importLegacy:enqueueLegacy,discardUnsent,project,has,size:()=>entries.length,wake,retry,stop};
}
