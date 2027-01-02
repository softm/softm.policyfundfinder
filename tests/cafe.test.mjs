import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {computeFeed,buildCafe,seedCafe} from '../scripts/cafe-feed.mjs';
import {exportCatalog,readSnapshot,verifyCatalog} from '../scripts/static-catalog.mjs';
import {articleURL,record,restore,sourceHealth} from '../public/cafe/model.js';
const p={id:'PBLN_1',title:'충남 스마트팜',agency:'도청',region:'충남',type:'교육',sourceProvider:'bizinfo',
  periodText:'접수 공고',end:'2027-01-08',sourceUrl:'https://www.bizinfo.go.kr/',target:'농업인',benefit:'교육',attachments:[]};
const q={...p,id:'NPAY_2',title:'경기 시설',sourceProvider:'npay',sourceActive:true,detailAvailable:true};
const at=d=>new Date('2027-01-0'+d+'T08:00:00+09:00');
const status=d=>({lastRun:{status:'success'},lastSuccess:at(d).toISOString(),bizinfoLastSuccess:at(d).toISOString()});
const run=(programs,prev,d=2,aliases={})=>computeFeed({version:'v'+d,aliases,status:{...status(d),count:programs.length}},programs,prev,at(d));
const start=run([p],null,1).state;
const events=(a,b=start,d=2,aliases)=>run(a,b,d,aliases).feed.events;
test('first boot does not replay historic catalog',()=>assert.deepEqual(start.feed.events,[]));
test('source failure, stale dates and future records hold drafts',()=>{
  for(const s of [status(1),status(3),{...status(2),bizinfoError:'cache'},{...status(2),bizinfoLastSuccess:null}]){
    assert.ok(sourceHealth(s,at(2)));
    const r=computeFeed({version:'v2',status:s},[q],start,at(2));
    assert.equal(r.state,undefined);assert.equal(r.feed.events.length,0);
  }
});
test('KST midnight and exact collection time',()=>{
  assert.equal(sourceHealth(status(1),at(1)),'');
  assert.ok(sourceHealth(status(1),new Date('2027-01-01T15:00:00Z')));
});
test('new and retained draft share one event and canonical link',()=>{
  const b=run([p,q],start),c=run([p,q],b.state,3);
  const [e]=b.feed.events;assert.equal(e.type,'신규');assert.match(e.body,/notice=NPAY_2/);
  assert.equal(c.feed.events[0].id,e.id);
  assert.deepEqual(run([p,q],b.state).feed,b.feed);
});
test('official source without sourceActive and refreshed timestamps',()=>{
  assert.equal(events([{...p,checkedAt:'new'}]).length,0);
  const [e]=events([{...p,end:'2027-01-05'}]);
  assert.equal(e.type,'변경');assert.match(e.body,/2027-01-08 → 2027-01-05/);
});
test('target and attachment edits detected, no internal hashes in draft',()=>{
  const [e]=events([{...p,target:'단체',attachments:[{name:'변경'}]}]);
  assert.match(e.body,/농업인 → 단체/);assert.match(e.body,/첨부 목록 변경/);assert.doesNotMatch(e.body,/[a-f0-9]{64}/);
});
test('Korean day D3 D1 and natural closing',()=>{
  const first=run([p],start,5);
  assert.equal(first.feed.events[0].type,'D-3');
  const next=run([p],first.state,7);
  assert.equal(next.feed.events[0].type,'D-1');
  assert.equal(events([p],next.state,9)[0].type,'종료 확인');
});
test('budget, overview and missing deadline do not count down',()=>{
  for(const row of [{...p,budgetLimited:true},{...p,title:'통합 공고'},{...p,end:''}]){
    assert.equal(run([row],null,5).feed.events.length,0);
  }
});
test('missing is held separately from cancellation',()=>{
  assert.equal(events([q]).find(e=>e.key===p.id).type,'누락 확인');
  assert.equal(events([{...p,title:'모집 취소 공고'}])[0].type,'취소 확인');
  assert.ok(events([{...p,sourceActive:false}])[0].hold);
});
test('aliases, changed IDs and ambiguous dates require review',()=>{
  assert.equal(events([{...p,id:'B'}],start,2,{PBLN_1:'B'}).length,0);
  const [e]=events([{...p,id:'B',end:'2027-01-09'}]);assert.equal(e.type,'동일 사업 확인');assert.equal(e.key,p.id);assert.ok(e.hold);
});
test('incomplete details are held and repeated titles deduplicated',()=>{
  const a=events([p,{...q,detailAvailable:false},{...q,id:'NPAY_3'}]);assert.equal(a.length,1);assert.ok(a[0].hold);
  assert.throws(()=>events([p,p]));
});
const url='https://cafe.naver.com/jiwonhannun/2';
test('only actual cafe article URL formats are accepted',()=>{
  assert.equal(articleURL('https://m.cafe.naver.com/ca-fe/web/cafes/31841101/articles/2?x=1'),url);
  for(const v of ['javascript:alert(1)',url.replace('jiwonhannun','other'),url.replace('.com/','.com.other/'),'https://cafe.naver.com/jiwonhannun'])assert.throws(()=>articleURL(v));
});
test('publication ledger dedupe, update, merge and conflict protection',()=>{
  const [e]=events([p,q]);const rows=record([],e,url);
  assert.throws(()=>record(rows,e,url+'2'));
  assert.throws(()=>record(rows,{...e,id:'other',key:'abc'},url));
  const updated=record(rows,{...e,id:'revised'},url);
  assert.equal(restore(updated,rows).length,2);
  assert.throws(()=>restore(rows,[{...rows[0],url:url+'3'}]));
  assert.throws(()=>restore(rows,[{...rows[0],url:'javascript:1'}]));
});
test('verified 32-shard catalogs → seed → changed, added, ignored archive → cached repeat',async()=>{
  const root=await mkdtemp(join(tmpdir(),'cafe-test-'));
  const cache=join(root,'cache');
  try{
    async function save(day,bizinfo,previous=[]){
      return exportCatalog(root,{npay:[],bizinfo,expected:0,expectedActive:0,previous,completed:at(day).toISOString(),bizinfoLastSuccess:at(day).toISOString()});
    }
    await save(1,[p,{...p,id:'z',title:'과거',end:'2026-01-01'}]);
    const old=await readSnapshot(root);await seedCafe(cache,old);
    const m=await save(2,[{...p,target:'단체'},{...q,sourceProvider:'bizinfo'}],old.programs);
    await verifyCatalog(root,m);
    const read=async()=>JSON.parse(await readFile(join(root,'cafe.json'),'utf8'));
    await buildCafe(root,m,cache,at(2));const a=await read();
    assert.deepEqual(a.events.map(e=>e.type).sort(),['변경','신규']);
    await buildCafe(root,m,cache,at(2));assert.deepEqual(await read(),a);
    assert.ok(!JSON.stringify(a).includes('과거'));
  }finally{await rm(root,{recursive:true,force:true})}
});

import {pendingNew} from '../public/cafe/model.js';
import {cardData} from '../public/cafe/card.js';
test('code-only redeploy retains matching previous day queue read-only, never on mismatch or partial',()=>{
  const state=run([p,q],start).state;
  const stale={version:'v2',status:{...status(2),count:2}};
  const result=computeFeed(stale,[p,q],state,at(3));
  assert.equal(result.feed.readOnly,true);
  assert.equal(result.feed.day,'2027-01-02');
  assert.ok(result.feed.error);
  assert.deepEqual(result.feed.events,state.feed.events);
  assert.equal(result.state,undefined);
  assert.equal(computeFeed({...stale,version:'another'},[p,q],state,at(3)).feed.events.length,0);
  assert.equal(computeFeed({...stale,status:{...stale.status,bizinfoError:'failed'}},[p,q],state,at(3)).feed.events.length,0);
});
test('previously unseen notices survive D-3 and change, unrelated changes and posted IDs do not',()=>{
  const day='2027-01-05';
  const news=run([p,q],start,2).state;
  const r=run([p,q],news,5);
  const item=r.feed.events.find(e=>e.notice===q.id);
  assert.equal(item.type,'D-3');
  assert.deepEqual(r.feed.events.filter(e=>pendingNew(e,[],day)),[item]);
  assert.ok(!pendingNew(item,[{key:q.id}],day));
  assert.ok(!pendingNew({...item,hold:true},[],day));
  assert.ok(!pendingNew({...item,notice:'PBLN_000000000128605'},[],day));
  assert.ok(!pendingNew(item,[],'2027-01-09'));
  const changed=run([p,{...q,target:'수정'}],r.state,6).feed.events.find(e=>e.notice===q.id);
  assert.equal(changed.type,'변경');assert.ok(pendingNew(changed,[],'2027-01-06'));
  assert.equal(pendingNew({...changed,newDay:undefined},[],day),false);
});
test('source-specific failures and mismatched counts block publication',()=>{
  const source={status:'success',count:2,expected:2,lastSuccess:at(2).toISOString()};
  const check=x=>sourceHealth({...status(2),sources:{bizinfo:source,npay:{...source,...x}}},at(2));
  assert.equal(check({}),'');assert.ok(check({expected:3}));assert.ok(check({lastSuccess:at(1).toISOString()}));
  assert.ok(check({status:'failed'}));
});
test('summary card keeps official period wording and handles old drafts',()=>{
  const e={body:'공고상 기간  예산 소진시까지\n',agency:'상담센터'};
  const card=cardData(e,'[신규][경기] 소상공인 보험료','2027-01-02');
  assert.equal(card.category,'소상공인');assert.equal(card.period,'예산 소진시까지');
  assert.equal(card.name,'[경기] 소상공인 보험료');
  assert.equal(cardData({},'후계농업경영인','2027-01-02').period,'모집기관 공고에서 확인');
});

test('ignore only rotating official tokens while preserving attachment identity and original link',()=>{
  const url='https://www.bizinfo.go.kr/cmm/fms/getImageFile.do?atchFileId=xyz&fileSn=1&downloadToken=one';
  const withFile=(url,name='모집.pdf')=>({...p,attachments:[{url,name}]});
  const old=run([withFile(url)],null,1).state;
  const rotated=url.replace('one','two'),newNotice=withFile(rotated);
  assert.deepEqual(events([newNotice],old),[]);
  assert.equal(newNotice.attachments[0].url,rotated);
  for(const changed of [withFile(rotated,'다른 이름.pdf'),withFile(rotated.replace('xyz','abc')),
     withFile(rotated.replace('fileSn=1','fileSn=2')),withFile(rotated+'&revision=2'),p]){
    assert.deepEqual(events([changed],old)[0].changes,['첨부 목록 변경']);
  }
  for(const other of [url.replace('www.bizinfo.go.kr','other.example'),url.replace('fileSn=1','foo=1')]){
    assert.equal(events([withFile(other.replace('one','two'))],run([withFile(other)],null,1).state)[0].type,'변경');
  }
});
