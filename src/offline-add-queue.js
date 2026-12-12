// Persisted, user-scoped additions with caller-owned UUIDs. Adding an item
// locally and replaying it after a lost response cannot create duplicates.
export function createOfflineAddQueue({ read, write, send, canSend, onEnqueue, onCommit, onProblem, onDrain, schedule }) {
  let entries = [];
  try {
    const parsed = JSON.parse(read() || '[]');
    if (Array.isArray(parsed)) entries = parsed.filter(entry =>
      ['shopping','task'].includes(entry?.kind) && typeof entry.args?.p_request_id === 'string' &&
      Array.isArray(entry.args.p_entries) && entry.args.p_entries.length >= 1 &&
      entry.args.p_entries.length <= 50 && entry.args.p_entries.every(row =>
        typeof row.id === 'string' && typeof row.title === 'string' && row.title.length > 0));
  } catch { entries = []; }
  let stopped = false, inFlight = false, scheduled = false, retryTimer = null, failures = 0;
  function persist(next) {
    try { write(JSON.stringify(next)); return true; } catch { return false; }
  }
  function rows(kind, userId, listId) {
    return entries.filter(e => e.kind === kind).flatMap(e => e.args.p_entries.map((row, i) => ({
      id:row.id, title:row.title, list_id:listId, created_by:userId,
      created_at:e.created_at || new Date(0).toISOString(),
      updated_at:e.created_at || new Date(0).toISOString(), version:1,
      done:false, done_by:null,
      ...(kind === 'shopping' ? {category_id:e.args.p_category_id || null} : {assigned_to:e.args.p_assignee})
    })));
  }
  function hasRow(kind, id) { return entries.some(e => e.kind === kind && e.args.p_entries.some(row => row.id === id)); }
  // If a locally created item is also deleted before its first network attempt,
  // never create it on the server at all. Preserve immutable attempted UUIDs.
  function cancelUnsentRow(kind,id) {
    if (!hasRow(kind,id)) return false;
    if (entries.some((e,i)=>(e.attempted||(inFlight&&i===0)) && e.kind===kind &&
      e.args.p_entries.some(row=>row.id===id))) return false;
    const next=[];
    for (const e of entries) {
      if(e.kind!==kind || !e.args.p_entries.some(row=>row.id===id)){next.push(e);continue;}
      const remaining=e.args.p_entries.filter(row=>row.id!==id);
      if(remaining.length)next.push({...e,args:{...e.args,p_entries:remaining,p_request_id:crypto.randomUUID()}});
    }
    if(!persist(next))return false;
    entries=next;
    if(!entries.length)onDrain();else wake();
    return true;
  }
  function enqueue(kind, args) {
    if (!['shopping','task'].includes(kind) || !args?.p_request_id || !Array.isArray(args.p_entries) ||
      args.p_entries.length < 1 || args.p_entries.length > 50 ||
      args.p_entries.some(row => !row.id || !row.title) ||
      args.p_entries.some(row => hasRow(kind, row.id))) return false;
    const entry = { kind, args, created_at:new Date().toISOString() };
    if (!persist([...entries, entry])) return false;
    entries.push(entry);
    onEnqueue(entry);
    wake();
    return true;
  }
  async function pump() {
    if (stopped || inFlight || !entries.length || !canSend(entries[0])) return;
    inFlight = true;
    const entry = entries[0]; let completed = false;
    try {
      if(!entry.attempted){
        entry.attempted=true;
        if(!persist(entries)){entry.attempted=false;throw Error('Storage unavailable');}
      }
      let result = await send(entry);
      if (stopped) return;
      if (entry.kind === 'shopping' && entry.args.p_category_id &&
          result?.error?.code === '22023' && result.error.message === 'CATEGORY_UNAVAILABLE') {
        // The rejected transaction did not insert anything. Retain the row and
        // request IDs, but use General, as for purchases in a deleted category.
        const replacement = { ...entry, args: { ...entry.args, p_category_id: null } };
        if (!persist([replacement, ...entries.slice(1)])) throw result.error;
        entries[0] = replacement;
        result = await send(replacement);
      }
      if (result?.error) throw result.error;
      if (stopped) return;
      const confirmed = entries.shift(); persist(entries);
      failures = 0; completed = true;
      onCommit(confirmed);
      if (!entries.length) onDrain();
    } catch (error) {
      if (stopped) return;
      failures++;
      onProblem(error?.code === '42883' || error?.code === 'PGRST202'
        ? 'Для синхронизации офлайн-добавлений сначала выполните SQL-миграцию 006_offline.sql.'
        : ['42501','22023','22P02'].includes(error?.code)
          ? 'Сервер отклонил офлайн-добавление. Оно сохранено на телефоне, но требует исправления перед отправкой.'
          : 'Офлайн-добавления пока не подтверждены сервером. Повторим отправку автоматически.');
      retryTimer = setTimeout(() => { retryTimer = null; wake(); }, Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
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
  function retry() { if (retryTimer !== null) clearTimeout(retryTimer); retryTimer = null; wake(); }
  function stop() { stopped = true; if (retryTimer !== null) clearTimeout(retryTimer); }
  return { enqueue, cancelUnsentRow, rows, hasRow, size:() => entries.length, wake, retry, stop };
}
