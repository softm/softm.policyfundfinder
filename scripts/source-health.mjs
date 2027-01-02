import {CollectionError,safeDiagnostic} from '../server/collection-errors.mjs';
import {collectAll} from '../server/bizinfo.mjs';
import {koreanDate} from '../public/core.js';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Bounded retry of the entire source transaction. A successful retry publishes only
// the fully validated replacement. Never log the original exception or input.
export async function runSource(source,operation,{maxAttempts=3,sleep=pause,now=()=>new Date(),log=(entry)=>console.log('SOURCE_COLLECTION '+JSON.stringify(entry))}={}){
  const attempts=[];
  for(let number=1;number<=maxAttempts;number++){
    const startedAt=now().toISOString();
    try{
      const result=await operation(number,attempts);
      const finishedAt=now().toISOString();
      const entry={source,attempt:number,startedAt,finishedAt,status:'success'};
      attempts.push(entry);log(entry);
      return {result,attempts,lastAttempt:finishedAt,recovered:number>1};
    }catch(error){
      const diagnostic=safeDiagnostic(error),finishedAt=now().toISOString();
      const entry={source,attempt:number,startedAt,finishedAt,status:'failed',error:diagnostic};
      attempts.push(entry);log(entry);
      if(!diagnostic.retryable||number===maxAttempts)return {error:diagnostic,attempts,lastAttempt:finishedAt,recovered:false};
      // Throttling needs a longer pause; other transient faults use bounded backoff.
      await sleep(diagnostic.code==='HTTP_RATE_LIMITED'?30000:5000*number);
    }
  }
}
export async function refreshBizinfo({key,previous=[],lastSuccess=null,previousState=null,collector=collectAll,...retryOptions}){
  const outcome=await runSource('bizinfo',async(number,attempts)=>{
    if(typeof key!=='string'||!key.trim())throw new CollectionError('AUTH_MISSING');
    // Alternate bulk and paged requests after failures. Authentication is terminal;
    // don't attempt to bypass it or switch modes after a credential rejection.
    const lastError=attempts.at(-1)?.error;
    const paginationOnly=number===2&&lastError?.code!=='HTTP_RATE_LIMITED';
    const day=koreanDate();
    const result=await collector(key,day,undefined,undefined,{paginationOnly});
    if(!Number.isSafeInteger(result.expected)||result.expected<1||!Array.isArray(result.programs)||result.programs.length!==result.expected||new Set(result.programs.map(p=>p.id)).size!==result.expected)throw new CollectionError('COUNT_MISMATCH',{expected:result.expected,received:result.programs?.length});
    // A seasonal rollover can legitimately shrink the feed. Compare actual IDs
    // via a second request before replacing the previous successful snapshot.
    const ids=new Set(result.programs.map(p=>p.id));
    const removed=previous.filter(p=>!ids.has(p.id));
    const change={previous:previous.length,removed:removed.length,
      added:result.expected-previous.length+removed.length,
      expired:removed.filter(p=>p.end&&p.end<day).length,
      noEnd:removed.filter(p=>!p.end).length,
      futureOrToday:removed.filter(p=>p.end&&p.end>=day).length};
    if(previous.length>=100&&result.expected<=previous.length*0.7){
      const check=await collector(key,day,undefined,undefined,{paginationOnly:result.mode!=='paged'});
      const other=new Set(check.programs?.map(p=>p.id));
      if(check.expected!==result.expected||check.programs?.length!==ids.size||
          other.size!==ids.size||[...ids].some(id=>!other.has(id)))
        throw new CollectionError('COUNT_RECHECK',{expected:result.expected,received:other.size});
      change.confirmedBy=check.mode;
    }
    return {...result,change};
  },retryOptions);
  const base={lastAttempt:outcome.lastAttempt,attempts:outcome.attempts,recovered:outcome.recovered};
  if(outcome.result){
    const programs=outcome.result.programs.map(p=>({...p,sourceProvider:'bizinfo',detailAvailable:true}));
    return {programs,state:{...base,status:'success',lastSuccess:outcome.lastAttempt,count:programs.length,expected:outcome.result.expected,retainedCount:0,mode:outcome.result.mode,change:outcome.result.change,consecutiveFailures:0,recovered:outcome.recovered||previousState?.status==='degraded'||previousState?.status==='failed',error:null}};
  }
  return {programs:previous,state:{...base,status:previous.length?'degraded':'failed',lastSuccess:lastSuccess??null,count:null,expected:null,retainedCount:previous.length,consecutiveFailures:(previousState?.consecutiveFailures||0)+1,error:outcome.error}};
}
