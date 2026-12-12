import { projectPickupIds } from './pickup-state.js';

// Local-first final membership per product. Unsent changes compact to a single
// desired membership; attempted UUID/payload are never rewritten.
export function createPickupQueue({read,write,send,canSend,onChange,onCommit,onProblem,onDrain,schedule}) {
  let entries=[];
  try {
    const parsed=JSON.parse(read()||'[]');
    if(Array.isArray(parsed)) entries=parsed.filter(e=>e?.rpc==='set_shopping_pickup'&&
      typeof e.args?.p_request_id==='string' && typeof e.args.p_item_id==='string' &&
      typeof e.args.p_pickup==='boolean');
  }catch{entries=[];}
  let stopped=false,inflight=false,scheduled=false,retryTimer=null,failures=0;
  const persist=()=>{try{write(JSON.stringify(entries));return true;}catch{onProblem('Память iPhone переполнена: изменение ПВЗ не сохранилось.');return false;}};
  const has=id=>entries.some(e=>e.args.p_item_id===id);
  const project=ids=>projectPickupIds(ids,entries);
  function enqueue(args,baseIds) {
    if(!args||typeof args.p_request_id!=='string'||typeof args.p_item_id!=='string'||typeof args.p_pickup!=='boolean')return false;
    const before=entries;
    if(baseIds) {
      const id=args.p_item_id;
      let expected=baseIds.has(id);
      const next=[];
      for(let i=0;i<entries.length;i++){
        const e=entries[i];
        if(e.args.p_item_id!==id){next.push(e);continue;}
        if(e.attempted||(inflight&&i===0)){expected=e.args.p_pickup;next.push(e);}
      }
      entries=next;
      if(expected!==args.p_pickup)entries.push({rpc:'set_shopping_pickup',args,attempted:false});
      if(!persist()){entries=before;return false;}
      onChange({args},'enqueue');
      if(!entries.length)onDrain();
      wake();return true;
    }
    if(has(args.p_item_id))return false;
    entries.push({rpc:'set_shopping_pickup',args});
    if(!persist()){entries.pop();return false;}
    onChange({args},'enqueue');wake();return true;
  }
  function discardUnsent(ids){
    const wanted=new Set(ids),before=entries;
    entries=entries.filter((e,i)=>e.attempted||(inflight&&i===0)||!wanted.has(e.args.p_item_id));
    if(!persist()){entries=before;return false;}
    onChange(null,'compact');return true;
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
      const permanent=['22023','42501','22P02'].includes(error?.code)||/INVALID_PICKUP|NO_ACCESS|REQUEST_MISMATCH/.test(error?.message||'');
      if(permanent){entries.shift();persist();failures=0;completed=true;onChange(entry,'rollback');onProblem('Не удалось изменить ПВЗ. Проверяем актуальные товары.');onDrain();}
      else{failures++;onProblem('Изменение ПВЗ сохранено на iPhone. Синхронизация повторится.');
        retryTimer=setTimeout(()=>{retryTimer=null;wake();},Math.min(12000,800*2**Math.min(failures,4)));}
    }finally{inflight=false;if(!stopped&&completed&&entries.length)wake();}
  }
  function wake(){if(stopped||scheduled||inflight||retryTimer!==null||!entries.length)return;scheduled=true;schedule(()=>{scheduled=false;void pump();});}
  function retry(){if(retryTimer!==null){clearTimeout(retryTimer);retryTimer=null;}wake();}
  function stop(){stopped=true;if(retryTimer!==null)clearTimeout(retryTimer);}
  return{enqueue,discardUnsent,has,project,size:()=>entries.length,wake,retry,stop};
}
