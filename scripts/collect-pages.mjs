import {mkdir,readFile,writeFile,cp,stat,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {normalizeNpay,publicRead,titleKey} from '../server/catalog.mjs';
import {CollectionError,safeDiagnostic} from '../server/collection-errors.mjs';
import {refreshBizinfo,runSource} from './source-health.mjs';
import {deadline} from '../public/core.js';
import {readSnapshot,readJsonGzip,writeJsonGzip,exportCatalog,digest} from './static-catalog.mjs';
import {enrichAttachmentViews} from './enrich-attachments.mjs';

export async function retry(operation,attempts=3){let error;for(let n=0;n<attempts;n++){try{return await operation();}catch(e){error=e;if(n+1<attempts)await new Promise(resolve=>setTimeout(resolve,1000*(n+1)));}}throw error;}
async function concurrent(items,limit,fn){let next=0;let failure;await Promise.allSettled(Array.from({length:Math.min(limit,items.length)},async()=>{while(!failure&&next<items.length){const index=next++;try{await fn(items[index],index);}catch(error){failure??=error;}}}));if(failure)throw failure;}
export async function collectNpay(read=publicRead){
  const expected=await read('/list/count?isActive=N&searchType=all');
  const expectedActive=await read('/list/count?isActive=Y&searchType=all');
  if(!Number.isInteger(expected)||expected<1||expected>150000||!Number.isInteger(expectedActive)||expectedActive<0||expectedActive>expected)throw new CollectionError('COUNT_INVALID');
  const pages=Array.from({length:Math.ceil(expected/500)},(_,i)=>i),dataPages=[];let received=0;
  await concurrent(pages,3,async page=>{const data=await read(`/list?page=${page}&pageSize=500&isActive=N&searchType=all`);if(!data||!Array.isArray(data.content))throw new CollectionError('RESPONSE_SCHEMA',{page});if(data.number!==page||data.size!==500||data.content.length!==Math.min(500,expected-page*500))throw new CollectionError('COUNT_PAGE',{page,expected:Math.min(500,expected-page*500),received:data.content.length});dataPages[page]=data.content;received+=data.content.length;if(page%10===0)console.log('공개 목록 수집',received,'/',expected);});
  const rows=dataPages.flat();
  const final=await read('/list/count?isActive=N&searchType=all');
  if(final!==expected)throw new CollectionError('COUNT_CHANGED',{expected,received:final});
  if(rows.length!==expected)throw new CollectionError('COUNT_MISMATCH',{expected,received:rows.length});
  if(rows.some(r=>!r||!r.subventionId))throw new CollectionError('RESPONSE_SCHEMA');
  const unique=new Set(rows.map(r=>r.subventionId)).size;if(unique!==expected)throw new CollectionError('COUNT_DUPLICATE',{expected,received:unique});
  if(rows.some(r=>!r.subventionTitleName))throw new CollectionError('RESPONSE_SCHEMA');
  return {rows,expected,expectedActive};
}
export function prioritizeNpayDetails(active,limit=500,priorityIds=[]){
  const preferred=new Set(priorityIds);
  const rank=p=>preferred.has(p.externalId)?0:!p.detailAvailable?1:2;
  return [...active].sort((a,b)=>rank(a)-rank(b)||String(a.detailCheckedAt||'').localeCompare(String(b.detailCheckedAt||''))||a.externalId.localeCompare(b.externalId)).slice(0,Math.max(0,Math.trunc(limit)));
}
export async function collectPages({key=process.env.BIZINFO_API_KEY,root='.work/data',cacheRoot='.catalog-cache',detailLimit=Number(process.env.DETAIL_LIMIT||500),detailPriorityIds=String(process.env.DETAIL_PRIORITY_IDS||'').split(',').map(s=>s.trim()).filter(Boolean),pdfLimit=Number(process.env.PDF_LIMIT||40),bizinfoCollector,npayRead=publicRead,enrichViews=enrichAttachmentViews,retryOptions={}}={}){
  let previous;try{previous=await readSnapshot(join(cacheRoot,'data'));}catch{previous=await readSnapshot('public/data');}
  // Cache only the prior public snapshot for the editor's first comparison.
  try {
    if(!(await stat(join(cacheRoot,'cafe-v1.gz')).catch(()=>null))){
      const {seedCafe}=await import('./cafe-feed.mjs');
      await seedCafe(cacheRoot,previous);
    }
  }catch(e){console.warn('카페 비교 초기화 보류',e.message)}
  const previousRoot=await stat(join(cacheRoot,'data',previous.manifest.version)).then(()=>join(cacheRoot,'data')).catch(()=>join('public','data'));
  await rm(root,{recursive:true,force:true});
  await mkdir(root,{recursive:true});await cp(join('public','data','pdf'),join(root,'pdf'),{recursive:true,force:true}).catch(()=>{});
  await cp(join(previousRoot,previous.manifest.version),join(root,previous.manifest.version),{recursive:true});
  await cp(join(cacheRoot,'data','pdf'),join(root,'pdf'),{recursive:true,force:true}).catch(()=>{});
  const previousNpay=new Map(previous.programs.filter(p=>p.sourceProvider==='npay').map(p=>[p.externalId,p]));
  // Prefer an independently verified official snapshot; older deployments only
  // have the last combined catalog. Never promote archived notices into current results.
  const priorSuccess=previous.manifest.status.bizinfoLastSuccess;
  let priorBizinfo=previous.programs.filter(p=>p.sourceProvider==='bizinfo'&&!p.archived);
  try{
    const cached=await readJsonGzip(join(cacheRoot,'bizinfo-source.json.gz'));
    if(cached.lastSuccess===priorSuccess&&cached.count===cached.programs.length&&cached.count>0&&new Set(cached.programs.map(p=>p.id)).size===cached.count&&cached.programs.every(p=>p.sourceProvider==='bizinfo'&&!p.archived))priorBizinfo=cached.programs;
  }catch{/* Older cache or corrupt optional source snapshot: retain public snapshot. */}
  const official=await refreshBizinfo({key,previous:priorBizinfo,lastSuccess:priorSuccess,previousState:previous.manifest.status.sources?.bizinfo??(previous.manifest.status.bizinfoError?{status:'degraded'}:null),collector:bizinfoCollector,...retryOptions});
  const bizinfo=official.programs,bizinfoLastSuccess=official.state.lastSuccess;
  const bizinfoError=official.state.error?'기업마당 갱신 실패 ['+official.state.error.code+']: '+official.state.error.message+(official.state.retainedCount?' 이전 성공 자료를 유지합니다.':' 확인된 이전 자료가 없습니다.'):null;
  if(bizinfoError)console.warn(bizinfoError);else console.log('기업마당 수집 완료',bizinfo.length);
  const npayOutcome=await runSource('npay',async()=>{const result=await collectNpay(npayRead);try{result.normalized=result.rows.map(row=>normalizeNpay(row));}catch{throw new CollectionError('RESPONSE_SCHEMA');}return result;},retryOptions);
  if(!npayOutcome.result)throw new CollectionError(npayOutcome.error.code,npayOutcome.error);
  const {rows,expected,expectedActive}=npayOutcome.result;
  const npayState={status:'success',lastSuccess:npayOutcome.lastAttempt,lastAttempt:npayOutcome.lastAttempt,count:expected,expected,activeCount:expectedActive,attempts:npayOutcome.attempts,recovered:npayOutcome.recovered,error:null,consecutiveFailures:0};
  await writeJsonGzip(join(cacheRoot,'npay-list.json.gz'),{rows,expected,expectedActive,completed:new Date().toISOString()});
  const npay=npayOutcome.result.normalized.map(base=>{const prior=previousNpay.get(base.externalId);
    // Do not attach stale detail content after upstream IDs or publishers change.
    if(!prior?.detailAvailable||prior.title!==base.title||prior.agency!==base.agency)return base;
    return {...prior,...base,summary:prior.summary,overview:prior.overview,target:prior.target,benefit:prior.benefit,supportText:prior.supportText,method:prior.method,application:prior.application,attachments:prior.attachments,sourceUrl:prior.sourceUrl,contact:prior.contact,phone:prior.phone,amountMax:prior.amountMax||base.amountMax,detailAvailable:true,detailPending:false,detailCheckedAt:prior.detailCheckedAt};
  });
  const bizinfoKeys=new Set(bizinfo.map(titleKey));
  const active=npay.filter(p=>p.sourceActive&&!bizinfoKeys.has(titleKey(p)));
  const selected=prioritizeNpayDetails(active,detailLimit,detailPriorityIds),byId=new Map(rows.map(r=>[r.subventionId,r]));let detailSuccess=0,detailDone=0;
  await concurrent(selected,4,async p=>{try{const row=byId.get(p.externalId);const detail=await retry(()=>npayRead('/detail/'+encodeURIComponent(p.externalId)),2);
    if(!row||detail?.subventionId!==p.externalId)throw Error('공고 ID 불일치');
    const next=normalizeNpay({...row,...detail,isActive:p.sourceActive});
    if(next.title!==p.title||!next.detailAvailable)throw Error('공고 상세 제목 불일치 또는 내용 누락');
    Object.assign(p,next,{detailAvailable:true,detailPending:false,detailCheckedAt:new Date().toISOString()});detailSuccess++;
  }catch{p.detailAvailable=!!p.detailAvailable;}detailDone++;if(detailDone%25===0)console.log('공고 상세 확인',detailDone,'/',selected.length,'성공',detailSuccess);});
  // PDFs use only registered official attachment URLs. Size, signature, redirects and total budget are checked.
  const all=[...bizinfo,...npay],pdfs=all.filter(p=>deadline(p).state!=='closed').flatMap(p=>(p.attachments||[]).filter(f=>f.pdf).map(f=>({p,f}))),pdfRoot=join(root,'pdf');await mkdir(pdfRoot,{recursive:true});
  let downloaded=0,attempted=0,totalBytes=0;const seen=new Set();
  for(const name of await readdir(pdfRoot))totalBytes+=(await stat(join(pdfRoot,name))).size;
  for(const {f} of pdfs){const hash=digest(f.url),name=hash+'.pdf',path=join(pdfRoot,name);if(seen.has(hash))continue;seen.add(hash);
    try{const bytes=await readFile(path);if(bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))){f.cachedUrl='data/pdf/'+name;continue;}}catch{}
    if(attempted>=pdfLimit||totalBytes>120*1024*1024)continue;
    attempted++;
    try{const u=new URL(f.url);if(u.protocol!=='https:'||!['www.bizinfo.go.kr','www.smes.go.kr'].includes(u.hostname)||u.username||u.password)continue;const r=await fetch(u,{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok||Number(r.headers.get('content-length')||0)>10*1024*1024)continue;const reader=r.body.getReader(),parts=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>10*1024*1024){await reader.cancel();throw Error('PDF too large');}parts.push(Buffer.from(value));}const bytes=Buffer.concat(parts);if(!bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))continue;await writeFile(path,bytes);f.cachedUrl='data/pdf/'+name;downloaded++;totalBytes+=size;}catch{}
  }
  for(const p of all)for(const f of p.attachments||[]){const name=digest(f.url)+'.pdf';try{await stat(join(pdfRoot,name));f.cachedUrl='data/pdf/'+name;}catch{delete f.cachedUrl;}}
  const completed=new Date().toISOString();
  const manifest=await exportCatalog(root,{npay,bizinfo,previous:previous.programs,previousAliases:previous.manifest.aliases,expected,expectedActive,completed,bizinfoLastSuccess,bizinfoError,sources:{bizinfo:official.state,npay:{...npayState,details:{attempted:detailDone,succeeded:detailSuccess,failed:detailDone-detailSuccess}}},pdfCount:(await readdir(pdfRoot)).filter(x=>x.endsWith('.pdf')).length});
  let oldViews={},oldViewsLoaded=false;if(previous.manifest.attachmentViews)try{oldViews=await readJsonGzip(join(previousRoot,'..',previous.manifest.attachmentViews));oldViewsLoaded=true;}catch{}
  // Avoid hammering an already failing official source; retain existing viewer links.
  const attachmentViews=official.state.status!=='success'&&oldViewsLoaded?oldViews:await enrichViews(bizinfo,{previous:oldViews,limit:150});
  const viewFile='attachment-views-'+Date.now()+'.json.gz';await writeJsonGzip(join(root,viewFile),attachmentViews);manifest.attachmentViews='data/'+viewFile;manifest.status.attachmentViewerCount=Object.values(attachmentViews).flat().filter(f=>f.viewerUrl).length;await writeFile(join(root,'manifest.json'),JSON.stringify(manifest));
  await mkdir(cacheRoot,{recursive:true});await rm(join(cacheRoot,'data'),{recursive:true,force:true});await cp(root,join(cacheRoot,'data'),{recursive:true,force:true});
  if(official.state.status==='success')await writeJsonGzip(join(cacheRoot,'bizinfo-source.json.gz'),{lastSuccess:bizinfoLastSuccess,count:bizinfo.length,programs:bizinfo});
  console.log('SOURCE_STATUS '+JSON.stringify(manifest.status.sources));
  console.log('정적 공고 생성 완료',JSON.stringify({count:manifest.status.count,npaySourceCount:expected,npayActiveCount:expectedActive,detailCount:manifest.status.detailCount,pdfDownloaded:downloaded,completed}));return manifest;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let key=process.env.BIZINFO_API_KEY;
  if(process.argv.includes('--key-stdin')){process.stdin.setRawMode?.(true);console.log('Ready for API key JSON on stdin (input hidden).');let raw='';key=await new Promise((resolve,reject)=>{process.stdin.on('data',data=>{raw+=data.toString();if(raw.includes('\n')){process.stdin.pause();try{resolve(JSON.parse(raw.trim()).key);}catch(e){reject(e);}}});});}
  try{await collectPages({key});}catch(error){console.error('전체 수집 실패. 기존 Pages 배포는 유지됩니다.',JSON.stringify(safeDiagnostic(error)));process.exitCode=1;}
}
