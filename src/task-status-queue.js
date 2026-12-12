import { applyTaskStatus } from './task-optimistic.js';

// Durable final-state task outbox: repeated offline toggles collapse to one.
// Attempts are immutable for safe retries after a lost acknowledgement.
export function createTaskQueue({read,write,send,canSend,actor,onChange,onCommit,onProblem,onDrain,schedule,rebase}) {
  let entries=[];
  try {const stored=JSON.parse(read()||'[]');if(Array.isArray(stored))entries=stored.filter(e=>
    e?.rpc==='set_shopping_task_done'&&typeof e.args?.p_request_id==='string'&&
    typeof e.args?.p_task_id==='string'&&Number.isInteger(e.args.p_version)&&e.args.p_version>0&&
    typeof e.args.p_done==='boolean');}catch{entries=[];}
  let stopped=false,inflight=false,scheduled=false,retryTimer=null,failures=0;
  const persist=()=>{try{write(JSON.stringify(entries));return true;}catch{onProblem('Память iPhone переполнена: изменение дела не сохранилось.');return false;}};
  const has=id=>entries.some(e=>e.args.p_task_id===id);
  const project=rows=>entries.reduce((result,e)=>{
    return applyTaskStatus(result,e.args,actor()).map(r=>r.id===e.args.p_task_id?
      {...r,version:Math.max(r.version,e.args.p_version+1)}:r);
  },rows);
  function enqueue(args,baseRows){
    if(!args||typeof args.p_request_id!=='string'||typeof args.p_task_id!=='string'||
      !Number.isInteger(args.p_version)||args.p_version<1||typeof args.p_done!=='boolean')return false;
    if(baseRows){
      const base=baseRows.find(r=>r.id===args.p_task_id);
      if(!base)return false;
      const before=entries;
      let expected=base.done,version=base.version;
      const next=[];
      for(let i=0;i<entries.length;i++){
        const e=entries[i];
        if(e.args.p_task_id!==args.p_task_id){next.push(e);continue;}
        if(e.attempted||(inflight&&i===0)){
          expected=e.args.p_done;version=e.args.p_version+1;next.push(e);
        }
      }
      entries=next;
      if(expected!==args.p_done)entries.push({rpc:'set_shopping_task_done',args:{...args,p_version:version},attempted:false});
      if(!persist()){entries=before;return false;}
      onChange({args},'enqueue');
      if(!entries.length)onDrain();
      wake();return true;
    }
    if(has(args.p_task_id))return false;
    const entry={rpc:'set_shopping_task_done',args};entries.push(entry);
    if(!persist()){entries.pop();return false;}onChange(entry,'enqueue');wake();return true;
  }
  async function pump(){
    if(stopped||inflight||!entries.length||!canSend(entries[0]))return;
    inflight=true;const entry=entries[0];let completed=false;
    try{
      if(!entry.attempted){entry.attempted=true;if(!persist()){entry.attempted=false;return;}}
      const {error}=await send(entry.args);if(error)throw error;
      if(stopped)return;
      onCommit(entry.args);entries.shift();persist();failures=0;completed=true;
      onChange(entry,'ack');if(!entries.length)onDrain();
    }catch(error){
      if(stopped)return;
      const permanent=error?.code==='40001'||['22023','42501','22P02'].includes(error?.code)||/STALE_TASK/.test(error?.message||'');
      if(error?.code==='40001' && rebase){
        try{
          const id=entry.args.p_task_id;
          const wants=entries.filter(e=>e.args.p_task_id===id);
          const want=wants.at(-1).args.p_done;
          const server=await rebase(id);
          if(stopped)return;
          entries=entries.filter(e=>e.args.p_task_id!==id);
          if(server&&server.done!==want)entries.push({rpc:'set_shopping_task_done',attempted:false,
            args:{p_request_id:crypto.randomUUID(),p_task_id:id,p_version:server.version,p_done:want}});
          persist();failures=0;completed=true;onChange(entry,'rebase');
          if(!entries.length)onDrain();
        }catch{
          failures++;onProblem('Связь нестабильна. Последнее состояние дела останется на телефоне до синхронизации.');
          retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(15000,1000*2**Math.min(failures,4)));
        }
      }
      else if(permanent){entries.shift();persist();failures=0;completed=true;onChange(entry,'rollback');
        onProblem('Дело изменилось на другом устройстве или сервер отклонил действие. Обновляем список.');onDrain();}
      else{failures++;onProblem('Изменение дела сохранено на iPhone. Синхронизация повторится автоматически.');
        retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(12000,800*2**Math.min(failures,4)));}
    }finally{inflight=false;if(!stopped&&completed&&entries.length)wake();}
  }
  function wake(){if(stopped||scheduled||inflight||retryTimer!==null||!entries.length)return;scheduled=true;schedule(()=>{scheduled=false;void pump();});}
  function retry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}wake();}
  function stop(){stopped=true;if(retryTimer!==null)clearTimeout(retryTimer);}
  return{enqueue,importLegacy:enqueue,project,has,size:()=>entries.length,wake,retry,stop};
}
