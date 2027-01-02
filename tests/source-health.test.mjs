import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectAll,fetchFeed,parseFeed,normalizeNotice} from '../server/bizinfo.mjs';
import {CollectionError,safeDiagnostic} from '../server/collection-errors.mjs';
import {refreshBizinfo,runSource} from '../scripts/source-health.mjs';
import {collectPages} from '../scripts/collect-pages.mjs';
import {normalizeNpay} from '../server/catalog.mjs';
import {exportCatalog,readSnapshot,readJsonGzip,writeJsonGzip,verifyCatalog,digest,preservePriorAliases} from '../scripts/static-catalog.mjs';
import {sourceHealth} from '../public/cafe/model.js';

const secret='never-write-this-secret';
const date='2026-12-28';
const row=(id,total)=>({pblancId:id,pblancNm:'공식 '+id,totCnt:total,bsnsSumryCn:'공식 상세',reqstBeginEndDe:'20261201 ~ 20270131'});
const response=(rows)=>new Response(JSON.stringify({jsonArray:rows}));
const code=expected=>error=>error.code===expected&&!JSON.stringify(safeDiagnostic(error)).includes(secret)&&!error.message.includes(secret);
const prior=[normalizeNotice(row('PBLN_previous',1),date)];
const opts={sleep:async()=>{},log:()=>{}};
test('auth missing/rejected, HTTP, network, JSON and schema are separately classified and do not expose secrets',async()=>{
  await assert.rejects(fetchFeed('',{},async()=>assert.fail()),code('AUTH_MISSING'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response(secret,{status:403})),code('AUTH_REJECTED'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response(secret,{status:503})),code('HTTP_ERROR'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response(secret,{status:429})),code('HTTP_RATE_LIMITED'));
  await assert.rejects(fetchFeed(secret,{},async()=>{throw new Error(secret)}),code('NETWORK_ERROR'));
  await assert.rejects(fetchFeed(secret,{},async()=>{throw new DOMException(secret,'TimeoutError')}),code('NETWORK_TIMEOUT'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response('<html>'+secret+'</html>')),code('RESPONSE_JSON'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response(JSON.stringify({error:'authentication failed '+secret}))),code('AUTH_REJECTED'));
  await assert.rejects(fetchFeed(secret,{},async()=>new Response(JSON.stringify({unexpected:secret}))),code('RESPONSE_SCHEMA'));
  assert.throws(()=>parseFeed({jsonArray:[null]}),code('RESPONSE_SCHEMA'));
});
test('whole feed requires a valid count, unique IDs and matching totals; pagination cannot publish partial rows',async()=>{
  await assert.rejects(collectAll(secret,date,async()=>response([])),code('COUNT_EMPTY'));
  await assert.rejects(collectAll(secret,date,async()=>response([row('a',undefined)])),code('COUNT_MISSING'));
  assert.throws(()=>parseFeed({jsonArray:[row('a','bad')]}),code('COUNT_INVALID'));
  assert.throws(()=>parseFeed({jsonArray:[row('a',2),row('b',3)]}),code('COUNT_CHANGED'));
  await assert.rejects(collectAll(secret,date,async()=>response([row('a',2),row('a',2)])),code('COUNT_DUPLICATE'));
  await assert.rejects(collectAll(secret,date,async()=>response([row('a',1),row('b',1)])),code('COUNT_MISMATCH'));
  await assert.rejects(collectAll(secret,date,async u=>response([row('a',u.searchParams.has('searchCnt')?2:3)])),code('COUNT_CHANGED'));
  const result=await collectAll(secret,date,async u=>response(u.searchParams.has('searchCnt')?[row('a',2)]:u.searchParams.get('pageIndex')==='1'?[row('a',2)]:[row('b',2)]));
  assert.equal(result.expected,2);assert.equal(result.programs.length,2);assert.equal(result.mode,'paged');
});
test('transient bulk failure retries with verified pagination and records recovery without leaking key',async()=>{
  const modes=[],logged=[];
  const result=await refreshBizinfo({key:secret,previous:prior,lastSuccess:'2026-12-28T00:00:00Z',...opts,log:e=>logged.push(e),
    collector:async(_key,_date,_fetch,_progress,{paginationOnly})=>{modes.push(paginationOnly);if(!paginationOnly)throw new CollectionError('NETWORK_TIMEOUT');return {programs:[normalizeNotice(row('new',1),date)],expected:1,mode:'paged'}}});
  assert.deepEqual(modes,[false,true]);assert.equal(result.state.status,'success');assert.equal(result.state.recovered,true);assert.equal(result.state.attempts[0].error.code,'NETWORK_TIMEOUT');assert.equal(result.state.count,1);assert.notEqual(result.state.lastSuccess,'2026-12-28T00:00:00Z');assert.equal(result.programs[0].id,'new');assert.ok(!JSON.stringify(logged).includes(secret));
});
test('terminal auth makes only one attempt and repeated source failure retains the last success timestamp and data',async()=>{
  let calls=0;const failed=await refreshBizinfo({key:secret,previous:prior,lastSuccess:'2026-12-28T00:00:00Z',previousState:{consecutiveFailures:2},...opts,collector:async()=>{calls++;throw new CollectionError('AUTH_REJECTED',{httpStatus:403})}});
  assert.equal(calls,1);assert.deepEqual(failed.programs,prior);assert.equal(failed.state.status,'degraded');assert.equal(failed.state.count,null);assert.equal(failed.state.retainedCount,1);assert.equal(failed.state.lastSuccess,'2026-12-28T00:00:00Z');assert.equal(failed.state.consecutiveFailures,3);
  const missing=await refreshBizinfo({key:'',previous:[],...opts,collector:async()=>assert.fail()});assert.equal(missing.state.status,'failed');assert.equal(missing.state.error.code,'AUTH_MISSING');
});
test('bounded source retries have independent attempt history and sanitized failure telemetry',async()=>{
  const waits=[],entries=[];let n=0;
  const result=await runSource('npay',async()=>{n++;throw new CollectionError('HTTP_RATE_LIMITED',{httpStatus:429})},{sleep:async ms=>waits.push(ms),log:e=>entries.push(e)});
  assert.equal(n,3);assert.deepEqual(waits,[30000,30000]);assert.equal(result.error.httpStatus,429);assert.equal(entries.length,3);
  const unknown=await runSource('bizinfo',async()=>{throw Error(secret)},{...opts,maxAttempts:1});assert.equal(unknown.error.code,'UNKNOWN');assert.ok(!JSON.stringify(unknown).includes(secret));
});
const npayRow={subventionId:'n1',subventionTitleName:'Npay original',isActive:false,businessOverviewContent:'기존 상세',receptionInstitutionName:'기관'};
test('full collector publishes a degraded manifest without losing prior catalog, archive, PDF or Npay detail; next success recovers',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'source-health-')),cacheRoot=join(dir,'cache'),root=join(dir,'work','data'),base=join(cacheRoot,'data');
  try{
    // Existing verified cache, a formerly retired official record, and PDF.
    const oldBiz={...prior[0],detailAvailable:true,attachments:[{name:'official.pdf',url:'https://www.bizinfo.go.kr/file.pdf',pdf:true,cachedUrl:'data/pdf/'+digest('https://www.bizinfo.go.kr/file.pdf')+'.pdf'}]};
    const archived=normalizeNotice(row('PBLN_archived',1),date);
    const npay=normalizeNpay(npayRow,date);
    await mkdir(join(base,'pdf'),{recursive:true});
    await writeFile(join(base,'pdf',digest('https://www.bizinfo.go.kr/file.pdf')+'.pdf'),'%PDF-1.4 test');
    const before=await exportCatalog(base,{npay:[npay],bizinfo:[oldBiz],previous:[archived],expected:1,expectedActive:0,completed:'2026-12-28T00:00:00Z',bizinfoLastSuccess:'2026-12-28T00:00:00Z'});
    await writeJsonGzip(join(base,'prior-views.json.gz'),{PBLN_previous:[{viewerUrl:'https://www.bizinfo.go.kr/viewer'}]});
    before.attachmentViews='data/prior-views.json.gz';await writeFile(join(base,'manifest.json'),JSON.stringify(before));
    const currentNpay=async path=>path.includes('isActive=Y')?0:path.includes('/count')?1:{number:0,size:500,content:[{...npayRow,businessOverviewContent:undefined}]};
    const common={key:secret,root,cacheRoot,npayRead:currentNpay,detailLimit:0,pdfLimit:0,enrichViews:async(_p,{previous})=>previous,retryOptions:opts};
    const partial=await collectPages({...common,enrichViews:async()=>assert.fail('official failure must preserve cached views'),bizinfoCollector:async()=>{throw new CollectionError('HTTP_ERROR',{httpStatus:503})}});
    assert.equal(partial.status.lastRun.status,'partial');assert.equal(partial.status.sources.bizinfo.error.httpStatus,503);assert.equal(partial.status.sources.bizinfo.attempts.length,3);assert.equal(partial.status.sources.npay.status,'success');assert.equal(partial.status.bizinfoLastSuccess,before.status.bizinfoLastSuccess);
    assert.equal(partial.status.count,2);assert.equal(partial.status.attachmentViewerCount,1);assert.ok(sourceHealth(partial.status));
    const snap=await readSnapshot(root);assert.equal(snap.programs.find(p=>p.id==='NPAY_n1').overview,'기존 상세');assert.equal(snap.programs.find(p=>p.id==='PBLN_archived').archived,true);
    assert.ok(snap.programs.find(p=>p.id==='PBLN_previous').attachments[0].cachedUrl);await verifyCatalog(root,partial);
    const cachedBefore=await readFile(join(cacheRoot,'data','manifest.json'),'utf8');
    await assert.rejects(collectPages({...common,npayRead:async()=>{throw new CollectionError('HTTP_ERROR',{httpStatus:503})},bizinfoCollector:async()=>{throw new CollectionError('AUTH_REJECTED')}}),code('HTTP_ERROR'));
    assert.equal(await readFile(join(cacheRoot,'data','manifest.json'),'utf8'),cachedBefore);
    const fresh=await collectPages({...common,bizinfoCollector:async()=>({programs:[normalizeNotice(row('PBLN_new',1),date)],expected:1,mode:'full'})});
    assert.equal(fresh.status.lastRun.status,'success');assert.equal(fresh.status.sources.bizinfo.recovered,true);assert.equal(fresh.status.sources.bizinfo.consecutiveFailures,0);assert.equal(fresh.status.bizinfoError,null);assert.equal(fresh.status.count,2);
    await verifyCatalog(root,fresh);const newSnap=await readSnapshot(root);assert.equal(newSnap.programs.find(p=>p.id==='PBLN_previous').archived,true);assert.equal(newSnap.programs.find(p=>p.id==='NPAY_n1').overview,'기존 상세');
    assert.equal((await readJsonGzip(join(cacheRoot,'bizinfo-source.json.gz'))).count,1);
    const bad=structuredClone(fresh);bad.status.sources.npay.count=999;await assert.rejects(verifyCatalog(root,bad),/원천별 수집 상태 검증 실패/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('historical saved-notice aliases follow verified canonical records without replacing actual IDs or creating dangling links',()=>{
  const aliases={middle:'current',live:'current',loop:'loop',NPAY_gbtp_11903:'NPAY_gbtp_11918'};
  const previous={old:'middle',missing:'gone',direct:'current',live:'different',cycle:'loop',archived:'current'};
  const ids=new Set(['current','different','archived','NPAY_gbtp_11918']);
  const next=preservePriorAliases(aliases,previous,ids);
  assert.equal(next.old,'current');
  assert.equal(next.direct,'current');
  assert.equal(next.live,'current');
  assert.equal(next.NPAY_gbtp_11900,'NPAY_gbtp_11918');
  for(const id of ['missing','cycle','archived'])assert.equal(Object.hasOwn(next,id),false);
  assert.equal(Object.hasOwn(preservePriorAliases(aliases,previous,new Set([...ids,'NPAY_gbtp_11900'])),'NPAY_gbtp_11900'),false);
});

test('large decline requires independent matching IDs and reports uncertain removals',async()=>{
  const previous=Array.from({length:100},(_,i)=>({id:String(i),end:i===70?'2000-12-31':i===71?'2099-12-31':null}));
  const modes=[];
  const query=async(_key,_date,_fetch,_progress,{paginationOnly})=>{
    modes.push(paginationOnly);
    return {expected:70,programs:previous.slice(0,70).reverse(),mode:paginationOnly?'paged':'full'};
  };
  const ok=await refreshBizinfo({key:secret,previous,collector:query,...opts});
  assert.deepEqual(modes,[false,true]);assert.equal(ok.state.status,'success');
  assert.deepEqual(ok.state.change,{previous:100,removed:30,added:0,expired:1,noEnd:28,futureOrToday:1,confirmedBy:'paged'});
  const bad=await refreshBizinfo({key:secret,previous,...opts,collector:async(...args)=>{
    const r=await query(...args);if(r.mode==='paged')r.programs[0]={id:'extra'};return r;
  }});
  assert.equal(bad.state.status,'degraded');assert.equal(bad.state.error.code,'COUNT_RECHECK');
  assert.equal(bad.programs,previous);assert.equal(bad.state.attempts.length,3);
});
