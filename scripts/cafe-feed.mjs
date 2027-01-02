import {join} from 'node:path';
import {writeFile,mkdir,rename,readdir} from 'node:fs/promises';
import {digest,readJsonGzip,writeJsonGzip} from './static-catalog.mjs';
import {koreanDate} from '../public/core.js';
import {draft,sourceHealth} from '../public/cafe/model.js';

const days=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000;
const norm=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const text=(s,n=220)=>String(s??'').replace(/\s+/g,' ').trim().slice(0,n);
const fields={title:'제목',agency:'기관',region:'지역',type:'방식',start:'시작',end:'종료',periodText:'기간',target:'대상',benefit:'지원 내용',budgetLimited:'예산 조건',detail:'세부 안내',attachments:'첨부 목록',sourceUrl:'출처',active:'진행 상태'};
// Only comparison metadata is normalized. Keep the original download URL intact.
function attachmentKey(url){
  try{
    const u=new URL(url);
    if(u.origin==='https://www.bizinfo.go.kr'&&u.pathname==='/cmm/fms/getImageFile.do'&&
       u.searchParams.get('atchFileId')&&u.searchParams.get('fileSn')&&u.searchParams.has('downloadToken')){
      u.searchParams.delete('downloadToken');
      return u.href;
    }
  }catch{/* Invalid or non-absolute links retain their original identity. */}
  return url;
}
function fileDigest(p,legacy=false){
  return digest(JSON.stringify((p.attachments||[]).map(f=>[f.name,legacy?f.url:attachmentKey(f.url)]).sort()));
}
function summarize(p) {
  const item={id:p.id,active:p.sourceActive!==false,ready:p.sourceProvider==='bizinfo'||!!p.detailAvailable,
    published:p.published||'',budgetLimited:!!p.budgetLimited||/소진|상시|수시|추후/.test(p.periodText||'')};
  for(const k of ['title','agency','region','type','start','end','periodText','target','benefit','sourceUrl'])
    item[k]=text(p[k],k==='sourceUrl'?1800:260);
  item.detail=digest(JSON.stringify([p.target,p.summary,p.supportText,p.method,p.application,p.cost,p.repayment,p.amountMax]));
  item.attachments=fileDigest(p);
  return item;
}

export function computeFeed(manifest,programs,previous,now=new Date()){
  const {version,status,aliases={}}=manifest;
  const day=koreanDate(now), error=sourceHealth(status,now);
  const feed={schema:1,version,day,status:{lastSuccess:status.lastSuccess,bizinfoLastSuccess:status.bizinfoLastSuccess,
    bizinfoError:!!status.bizinfoError,lastRun:{status:status.lastRun?.status}},error,events:[]};
  // A code-only deploy after midnight must retain the last verified queue,
  // without changing its date or making yesterday's events publishable.
  if(error){
    const prior=previous?.feed;
    const savedAt=new Date(status.lastSuccess);
    if(version&&previous?.version===version&&prior?.version===version&&
       Number.isFinite(+savedAt)&&savedAt<now&&prior.day===koreanDate(savedAt)&&
       prior.status?.lastSuccess===status.lastSuccess&&prior.status.bizinfoLastSuccess===status.bizinfoLastSuccess&&
       !sourceHealth(status,savedAt)&&!sourceHealth(prior.status,savedAt)&&!prior.error&&Array.isArray(prior.events)){
      return {feed:{...prior,error,readOnly:true}};
    }
    return {feed};
  }
  if(programs.length!==status.count||!programs.length||new Set(programs.map(p=>p.id)).size!==programs.length)
    throw Error('공고 목록 불일치');
  if(previous?.version===version)return {feed:previous.feed};
  const prior=previous?.items||[];
  const dayBefore=previous?.feed?.day;
  const compare=dayBefore&&days(day,dayBefore)>=0&&days(day,dayBefore)<=7;
  feed.baseline=!compare;
  const oldById=new Map(), oldByTitle=new Map(), used=new Set(), seen=new Set();
  const family=p=>norm(p.title)+'|'+norm(p.agency);
  for(const p of prior){
    oldById.set(Object.hasOwn(aliases,p.id)?aliases[p.id]:p.id,p);
    if(oldByTitle.has(family(p)))oldByTitle.set(family(p),null);
    else oldByTitle.set(family(p),p);
  }
  const items=programs.map(summarize);
  const currentIds=new Set(items.map(p=>p.id));
  const counts=new Map();
  for(const p of items)counts.set(family(p),(counts.get(family(p))||0)+1);
  for(const p of items){
    const sameTitle=oldByTitle.get(family(p));
    const direct=oldById.get(p.id);
    const old=direct||(!currentIds.has(sameTitle?.id)&&counts.get(family(p))===1?sameTitle:null);
    if(old)used.add(old.id);
    p.key=old?.key||old?.id||p.id;
    const left=days(p.end,day);
    const closed=!p.active||left<0;
    const overview=/통합\s*공고|시행\s*계획|융자\s*계획/.test(p.title);
    const cancel=/공고\s*(취소|철회)|취소\s*공고|모집\s*(중단|취소)/.test(p.title);
    const delta=old?Object.keys(fields).filter(k=>p[k]!==old[k]):[];
    const details=delta.map(k=>['attachments','detail','sourceUrl'].includes(k)?fields[k]+' 변경':
      fields[k]+'  '+(old[k]||'미표시')+' → '+(p[k]||'미표시'));
    const wasOpen=old?.active&&!(days(old.end,dayBefore)<0);
    // A refreshed timestamp alone must never make a new revision.
    p.revision=digest(JSON.stringify(Object.keys(fields).map(k=>p[k]))).slice(0,24);
    const latest=old?.lastEvent;
    let type='',changes=[],eventDay=day;
    if(compare&&cancel&&(!old||delta.length))type='취소 확인';
    else if(compare&&old&&delta.length&&(!closed||wasOpen)){
      type=closed?'종료 확인':direct?'변경':'동일 사업 확인';
      changes=details;
    }else if(compare&&closed&&wasOpen)type='종료 확인';
    else if(!closed&&compare&&!old)type='신규';
    else if(!closed&&!compare&&days(day,p.published)>=0&&days(day,p.published)<=1)type='최근 공고';
    else if(!closed&&latest&&days(day,latest.day)<7&&latest.revision===p.revision){
      ({type,changes,day:eventDay}=latest);
    }
    // Preserve a new notice across D-day and change events for the same ID.
    const firstNew=old?.newDay||(latest?.type==='신규'?latest.day:null);
    if(!closed&&!cancel&&compare){
      if(type==='신규')p.newDay=day;
      else if(direct&&firstNew&&days(day,firstNew)>=0&&days(day,firstNew)<7)p.newDay=firstNew;
    }
    if(type&&!closed)p.lastEvent={type,changes,day:eventDay,revision:p.revision};
    if(!closed&&!cancel&&!overview&&!p.budgetLimited&&[1,3].includes(left)&&(!type||eventDay!==day)){
      type='D-'+left;changes=[];eventDay=day;
    }
    if(!type&&p.newDay){type='신규';eventDay=p.newDay}
    if(!type)continue;
    const signature=family(p)+'|'+p.end+'|'+type;
    if(seen.has(signature))continue;
    seen.add(signature);
    const caution=closed||cancel||type.includes('확인')?'원문 상태와 기존 게시글 대조 필요':
      overview?'통합·계획 공고, 개별 접수 확인':p.budgetLimited?'예산·상시 접수 여부 확인':
      !p.ready?'상세 미수집, 원문 보완 필요':!p.end?'접수 기한 확인':'신청자 마감일과 시각 확인';
    const id=[p.key,type,type.startsWith('D-')?p.end:p.revision].join('|');
    const event={id,key:p.key,notice:p.id,type,changes,day:eventDay,newDay:p.newDay,caution,source:p.sourceUrl,
      region:p.region,agency:p.agency,end:p.end,hold:closed||cancel||!p.ready||type.includes('확인')||!/^https:\/\//.test(p.sourceUrl)};
    feed.events.push({...event,...draft(p,event)});
  }
  if(compare)for(const p of prior){
    if(used.has(p.id)||!p.active||days(p.end,day)<0)continue;
    feed.events.push({id:p.key+'|missing|'+day,key:p.key,notice:p.id,type:'누락 확인',source:p.sourceUrl,
      title:p.title,body:'이번 목록에 없습니다. 원문에서 상태를 확인하세요. 취소로 단정할 수 없습니다.',
      caution:'목록에서 누락',day,hold:true,changes:[]});
  }
  feed.events.sort((a,b)=>b.day.localeCompare(a.day)||String(a.end||'9999').localeCompare(b.end||'9999'));
  return {feed,state:{version,items,feed,stableFiles:true}};
}

// One-time upgrade of the existing comparison cache. Only suppress a legacy
// attachment event when both adjacent snapshots establish a token-only change.
export async function upgradeFiles(root,previous,manifest,active){
  if(!previous||previous.stableFiles||!Array.isArray(previous.items))return;
  const same=previous.version===manifest.version;
  const versions=(await readdir(root)).filter(v=>/^v-\d{17}-[a-f0-9]{10}$/.test(v)&&v<manifest.version).sort();
  const version=versions.at(-1);
  if(!version||(!same&&version!==previous.version))return;
  const older=new Map();
  for(let i=0;i<32;i++){
    const shard=await readJsonGzip(join(root,version,'details',i+'.json.gz'));
    for(const p of Object.values(shard))if(!p.archived&&p.sourceProvider==='bizinfo')older.set(p.id,p);
  }
  const original=same?new Map(active.map(p=>[p.id,p])):older;
  const identical=new Set();
  for(const item of previous.items){
    const p=original.get(item.id);
    if(p?.sourceProvider!=='bizinfo'||item.attachments!==fileDigest(p,true))continue;
    const stable=fileDigest(p);
    if(stable===item.attachments)continue;
    const old=older.get(item.id);
    if(same&&old&&fileDigest(old,true)!==item.attachments&&fileDigest(old)===stable)
      identical.add(item.id);
    item.attachments=stable;
  }
  if(same&&identical.size){
    previous.feed.events=previous.feed.events.filter(e=>!(e.type==='변경'&&e.day===previous.feed.day&&
      !e.newDay&&identical.has(e.notice)&&e.changes?.length===1&&e.changes[0]==='첨부 목록 변경'));
  }
}

export async function buildCafe(root,manifest,cache='.catalog-cache',now=new Date()){
  const path=join(cache,'cafe-v1.gz');
  let previous;
  try{previous=await readJsonGzip(path)}catch(e){if(e.code!=='ENOENT')throw e}
  const dir=join(root,manifest.version);
  const {programs}=await readJsonGzip(join(dir,'index.json.gz'));
  const ids=new Set(programs.map(p=>p.id)), active=[];
  for(let i=0;i<32;i++){
    const shard=await readJsonGzip(join(dir,'details',i+'.json.gz'));
    for(const p of Object.values(shard))if(ids.has(p.id)&&!p.archived)active.push(p);
  }
  // First scheduled run after installation can reuse the collector's verified prior catalog.
  if(!previous){
    let seed;
    try{seed=await readJsonGzip(join(cache,'cafe-seed.gz'))}catch(e){if(e.code!=='ENOENT')throw e}
    if(seed&&seed.version!==manifest.version)previous=seed;
  }
  try{await upgradeFiles(root,previous,manifest,active)}
  catch{console.warn('직전 첨부 비교 불가, 기존 변경 후보 유지')}
  const {state,feed}=computeFeed(manifest,active,previous,now);
  await writeFile(join(root,'cafe.json'),JSON.stringify(feed));
  if(state){
    await mkdir(cache,{recursive:true});
    await writeJsonGzip(path+'.tmp',state);
    await rename(path+'.tmp',path);
  }
  console.log('카페 후보',feed.events.length,feed.error||feed.version);
}

export async function seedCafe(cache,prior){
  const time=new Date(prior.manifest.status?.lastSuccess);
  if(!Number.isFinite(+time)||sourceHealth(prior.manifest.status,time))return;
  const items=prior.programs.filter(p=>!p.archived).map(summarize);
  if(!items.length||items.length!==prior.manifest.status.count)return;
  for(const p of items)p.key=p.id;
  await writeJsonGzip(join(cache,'cafe-seed.gz'),{version:prior.manifest.version,feed:{day:koreanDate(time)},items,stableFiles:true});
}
