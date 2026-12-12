// Offline-first, permanently deleting completed purchases. A local tombstone
// hides the item immediately; deletion RPC is sent only AFTER any pending
// status, PVZ and item creation are acknowledged. The version is fixed at the
// first send and the same UUID is reused on retry (idempotency).
export function createShoppingDeleteQueue({read,write,send,canSend,resolve,onChange,onCommit,onProblem,onDrain,schedule,rebase}){
  let entries=[];
  try {const stored=JSON.parse(read()||'[]');if(Array.isArray(stored))entries=stored.filter(e=>
    typeof e?.id==='string'&&typeof e?.requestId==='string'&& (!e.args || (
      e.args.p_request_id===e.requestId&&Array.isArray(e.args.p_changes))));}catch{entries=[];}
  let stopped=false,inflight=false,scheduled=false,retryTimer=null,failures=0;
  const persist=()=>{try{write(JSON.stringify(entries));return true;}catch{onProblem('Память iPhone переполнена: удаление не сохранилось.');return false;}};
  const has=id=>entries.some(e=>e.id===id||e.groupIds?.includes(id));
  const hidden=()=>new Set(entries.flatMap(e=>e.groupIds||[e.id]));
  function enqueue(rows){
    if(!Array.isArray(rows)||!rows.length)return false;
    const ids=[...new Set(rows.filter(r=>r&&typeof r.id==='string'&&!has(r.id)).map(r=>r.id))];
    if(!ids.length)return true;
    // One "clear purchased" gesture becomes one atomic server RPC, not N calls.
    const requestId=crypto.randomUUID();
    const next={id:ids[0],requestId,...(ids.length>1?{groupIds:ids}:{})};
    const before=entries;entries=[...entries,next];
    if(!persist()){entries=before;return false;}
    onChange('enqueue');wake();return true;
  }
  function importLegacy(args){
    if(!args?.p_request_id || !Array.isArray(args.p_changes))return false;
    const targets=args.p_changes.filter(row=>row && typeof row.id==='string' && !has(row.id));
    if(!targets.length)return true;
    if(targets.length!==args.p_changes.length)return false;
    const before=entries;
    // Legacy delete used one atomic batch and must keep its request UUID.
    entries.push({id:targets[0].id,requestId:args.p_request_id,args,
      groupIds:targets.map(row=>row.id)});
    if(!persist()){entries=before;return false;}
    onChange('enqueue');wake();return true;
  }
  async function pump(){
    if(stopped||inflight||!entries.length||!canSend(entries[0]))return;
    inflight=true;const entry=entries[0];let completed=false;
    try {
      if(!entry.args){
        const resolved=(entry.groupIds||[entry.id]).map(id=>resolve(id)).filter(Boolean);
        if(!resolved.length){ // Already deleted on another device; goal achieved.
          entries.shift();persist();completed=true;onChange('ack');return;
        }
        // Only still-completed items are safe to delete. A different iPhone
        // may have restored one member of a bulk selection while we were offline.
        const eligible=resolved.filter(row=>row.done);
        if(!eligible.length){
          entries.shift();persist();completed=true;onChange('rollback');
          onProblem('Товар уже вернули в покупки на другом телефоне. Удаление отменено.');
          return;
        }
        if(eligible.length!==resolved.length)
          onProblem('Часть товаров вернули на другом телефоне. Удаляем только оставшиеся купленные.');
        // Missing IDs are already gone on the server: skip them in a new RPC.
        entry.groupIds=eligible.map(row=>row.id);
        entry.args={p_request_id:entry.requestId,p_changes:eligible.map(row=>({id:row.id,version:row.version}))};
        if(!persist()){delete entry.args;return;}
      }
      const {error}=await send(entry.args);if(error)throw error;
      if(stopped)return;
      onCommit(entry.groupIds||[entry.id]);entries.shift();persist();failures=0;completed=true;onChange('ack');
      if(!entries.length)onDrain();
    }catch(error){
      if(stopped)return;
      const permanent=['40001','22023','42501','22P02'].includes(error?.code)||/STALE_ITEMS|NO_ACCESS/.test(error?.message||'');
      if(error?.code==='40001' && rebase){
        // Refresh versions for still-completed items and retry one FINAL delete.
        // A previously restored item is never silently deleted.
        try{
          const ids=entry.groupIds||[entry.id];
          const latest=await rebase(ids);
          if(stopped)return;
          const eligible=ids.map(id=>latest.get(id)).filter(row=>row?.done);
          const missing=ids.filter(id=>!latest.has(id));
          if(missing.length)onCommit(missing); // Already gone on the server.
          if(eligible.length){
            entry.groupIds=eligible.map(row=>row.id);
            entry.id=eligible[0].id;
            entry.requestId=crypto.randomUUID();
            entry.args={p_request_id:entry.requestId,
              p_changes:eligible.map(row=>({id:row.id,version:row.version}))};
            if(!persist())throw Error('Storage unavailable');
            completed=true;failures=0;onChange('rebase');
          }else{
            entries.shift();persist();completed=true;failures=0;onChange('rollback');
            if(!entries.length)onDrain();
          }
          if(eligible.length+missing.length<ids.length)
            onProblem('Часть товаров вернули на другом телефоне; их удаление отменено.');
        }catch{
          failures++;onProblem('Удаление сохранено на iPhone: ждём связи для сверки с сервером.');
          retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(15000,1000*2**Math.min(failures,4)));
        }
      } else if(permanent){entries.shift();persist();completed=true;failures=0;onChange('rollback');
        onProblem('Удаление отклонено: товар мог измениться на другом устройстве. Проверьте обновлённый список.');onDrain();}
      else{failures++;onProblem('Удаление сохранено на iPhone. Повторим после восстановления связи.');
        retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(15000,1000*2**Math.min(failures,4)));}
    }finally{inflight=false;if(!stopped&&completed&&entries.length)wake();}
  }
  function wake(){if(stopped||scheduled||inflight||retryTimer!==null||!entries.length)return;scheduled=true;schedule(()=>{scheduled=false;void pump();});}
  function retry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}wake();}
  function stop(){stopped=true;if(retryTimer!==null)clearTimeout(retryTimer);}
  return{enqueue,importLegacy,has,hidden,size:()=>entries.length,wake,retry,stop};
}
