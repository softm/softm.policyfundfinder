import {koreanDate} from '../core.js';
import {noticeShareUrl} from '../sharing.js';
export const CAFE='https://cafe.naver.com/jiwonhannun';
export function sourceHealth(status,now=new Date()){
  if(!status||status.lastRun?.status!=='success'||status.bizinfoError)return '수집 오류 · 원고 보류';
  const day=koreanDate(now);
  for(const time of [status.lastSuccess,status.bizinfoLastSuccess]){
    if(!Number.isFinite(Date.parse(time))||Date.parse(time)>+now||koreanDate(new Date(time))!==day)
      return '오늘 수집본을 기다리고 있습니다. 기존 발행 이력은 확인할 수 있습니다.';
  }
  if(status.sources){
    for(const src of [status.sources.bizinfo,status.sources.npay]){
      if(src?.status!=='success'||!Number.isSafeInteger(src.count)||src.count<1||src.expected!==src.count||
         !Number.isFinite(Date.parse(src.lastSuccess))||Date.parse(src.lastSuccess)>+now||
         koreanDate(new Date(src.lastSuccess))!==day)return '원천별 수집 시각·건수 확인 필요 · 발행 보류';
    }
  }
  return '';
}
export function draft(p,event){
  const title='['+event.type+']['+(p.region||'지역 확인')+'] '+p.title;
  const lines=['담당기관  '+(p.agency||'원문 확인'),'지원 방식  '+p.type+' (자동 분류)',
    '신청 대상  '+(p.target||'원문 확인'),'지원 내용  '+(p.benefit||'원문 확인'),
    '공고상 기간  '+(p.periodText||[p.start,p.end].filter(Boolean).join(' ~ ')||'원문 확인')];
  if(event.changes.length)lines.unshift('변경 내역',...event.changes,'');
  lines.push('','신청자 기준 마감 시각, 제외 대상, 자부담 및 상환 조건은 모집기관 공고에서 확인하세요.');
  if(p.budgetLimited)lines.push('잔여 예산과 접수 가능 여부를 확인해 주세요.');
  if(/^https:\/\//.test(p.sourceUrl))lines.push('','공고 출처  '+p.sourceUrl);
  if(/^[\w-]{1,100}$/.test(p.id))lines.push('지원한눈 상세  '+noticeShareUrl(p.id));
  lines.push('자료 기준  '+event.day+' (한국시간)');
  return {title,body:lines.join('\n')};
}

export function articleURL(input){
  const u=new URL(input);
  if(!['cafe.naver.com','m.cafe.naver.com'].includes(u.host)||u.protocol!=='https:'||u.username||u.password)
    throw Error('지원한눈 카페 게시글 주소를 확인하세요.');
  const match=u.pathname.match(/^\/(?:jiwonhannun|(?:ca-fe\/web\/|f-e\/)?cafes\/31841101\/articles)\/([1-9]\d*)\/?$/i);
  const number=match?.[1]||(/^\/ArticleRead\.(nhn|naver)$/i.test(u.pathname)&&u.searchParams.get('clubid')==='31841101'&&u.searchParams.get('articleid'));
  if(!number||!/^\d+$/.test(number))throw Error('지원한눈의 글 주소만 기록할 수 있습니다.');
  return CAFE+'/'+number;
}

export function record(history,event,input,at=new Date()){
  const url=articleURL(input);
  if(history.some(x=>x.id===event.id))throw Error('이미 기록된 원고입니다.');
  if(history.some(x=>x.url===url&&x.key!==event.key))throw Error('다른 사업에 쓰인 글 주소입니다.');
  return [{id:event.id,key:event.key,title:event.title,url,at:at.toISOString()},...history];
}
export function restore(current,rows){
  if(!Array.isArray(rows))throw Error('백업 형식을 확인하세요.');
  const all=new Map(current.map(x=>[x.id,x]));
  const owners=new Map(current.map(x=>[x.url,x.key]));
  for(const r of rows){
    const url=articleURL(r.url);
    if(![r.id,r.key,r.title].every(x=>typeof x==='string'&&x.length>0&&x.length<=1200)||!Number.isFinite(Date.parse(r.at)))throw Error('잘못된 발행 이력입니다.');
    if((all.has(r.id)&&all.get(r.id).url!==url)||(owners.has(url)&&owners.get(url)!==r.key))throw Error('이력 충돌 · 기존 내역 유지');
    if(!all.has(r.id))all.set(r.id,{id:r.id,key:r.key,title:r.title,url,at:new Date(r.at).toISOString()});
    owners.set(url,r.key);
  }
  return [...all.values()].sort((a,b)=>b.at.localeCompare(a.at));
}

const initial=new Set(['128605','128604','128631','128600','128539'].map(s=>'PBLN_000000000'+s));
export function pendingNew(e,history,day){
  const first=e.newDay||(e.type==='신규'?e.day:'');
  const age=(Date.parse(day)-Date.parse(first))/86400000;
  return !e.hold&&['신규','변경','D-1','D-3'].includes(e.type)&&first>'2026-12-31'&&
    age>=0&&age<7&&(!e.end||e.end>=day)&&!initial.has(e.notice)&&!initial.has(e.key)&&
    !history.some(r=>r.id===e.id||r.key===e.key||r.key===e.notice);
}
