import {koreanDate} from '../core.js';
import {cardData,paintCard} from './card.js';
import {articleURL,record,restore,sourceHealth,pendingNew} from './model.js';
const $=id=>document.getElementById(id);
const key='jiwon-cafe-articles-v1';
const fmt=s=>new Date(s).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
let readOnly=false,day,version;
let events=[],rows=[],historyMode=false,limit=20,timer,storageOK=true,status;
function message(s){
  $('toast').textContent=s;
  clearTimeout(timer);timer=setTimeout(()=>$('toast').textContent='',4000);
}
function el(tag,s='',cls=''){
  const n=document.createElement(tag);n.textContent=s;n.className=cls;return n;
}
function link(url,label){
  try{
    const u=new URL(url);
    if(u.protocol!=='https:'||u.username||u.password)throw Error();
    const a=el('a',label+' ↗');a.target='_blank';a.rel='noopener noreferrer';a.href=u.href;return a;
  }catch{return el('small','출처 주소 확인 필요')}
}
function read(){return restore([],JSON.parse(localStorage.getItem(key)||'[]'))}
async function update(transform){
  const write=()=>{
    const next=transform(read());
    localStorage.setItem(key,JSON.stringify(next));rows=next;
  };
  if(navigator.locks)await navigator.locks.request(key,write);
  else write();
  render();
}
function entry(row){
  const div=el('article');
  div.append(el('small',fmt(row.at)+' 기록'),el('strong',row.title),el('br'),link(articleURL(row.url),'게시글 확인'));
  const undo=el('button','기록 취소','minor');
  undo.onclick=async()=>{
    if(!confirm('이 기기에서 이 기록만 지울까요? 카페에 올린 글은 그대로 남습니다.'))return;
    try{await update(list=>list.filter(r=>r.id!==row.id))}catch(e){message(e.message)}
  };
  div.append(' ',undo);return div;
}
function preview(e){
  const box=el('details'), summary=el('summary');
  summary.append(el('small',[e.day,e.type,e.hold?'보류':e.caution].join(' · ')),e.title);
  box.append(summary);
  box.ontoggle=()=>{
    if(!box.open||box.childElementCount>1)return;
    box.append(el('p',e.caution,'warn'),link(e.source,'공고 출처 확인'));
    const prev=rows.find(x=>x.key===e.key);
    if(prev)box.append(' · ',link(prev.url,'이전 글 확인·수정'));
    const held=e.hold||readOnly;
    const check=el('input');check.type='checkbox';
    const label=el('label');label.append(check,' 원문과 신청자 기준 마감 시각, 기존 글을 대조했습니다.');
    if(!held)box.append(label);
    const inputs=[];
    const form=el('form');
    for(const [caption,value,height] of [['제목',e.title,2],['본문',e.body,12]]){
      const area=el('textarea');area.value=value;area.rows=height;area.setAttribute('aria-label',caption);
      area.readOnly=held;
      const copy=el('button',caption+' 복사');copy.type='button';copy.disabled=true;
      copy.onclick=async()=>{
        if(sourceHealth(status))return message('수집일이 변경되어 새로고침이 필요합니다.');
        try{await navigator.clipboard.writeText(area.value);message(caption+'을 복사했습니다.')}
        catch{area.focus();area.select();message('선택된 텍스트를 직접 복사하세요.')}
      };
      if(!held){form.append(copy);inputs.push(copy)}
      form.append(area);
    }
    box.append(form);
    if(e.hold)return;
    const canvas=el('canvas'), titleField=form.querySelector('textarea');
    canvas.setAttribute('role','img');
    const paint=()=>{
      const data=cardData({...e,body:form.querySelector('textarea[aria-label=본문]').value},titleField.value,day);
      canvas.setAttribute('aria-label',[data.name,data.period,data.agency,day].join(' · '));
      return paintCard(canvas,data,held||!check.checked);
    };
    const available=Boolean(canvas.getContext('2d')&&canvas.getContext('2d').roundRect);
    if(available){paint();box.insertBefore(canvas,form)}
    if(held)return;
    const download=el('button','대표 이미지 PNG 저장');
    download.type='button';download.disabled=true;inputs.push(download);
    download.onclick=async()=>{
      if(!check.checked||!storageOK||sourceHealth(status)||!paint())
        return message('수집 상태와 원고를 다시 확인하세요.');
      try{
        const latest=await data('manifest.json');
        if(latest.version!==version||sourceHealth(latest.status)||!check.checked||!paint())
          return message('자료가 바뀌었습니다. 새로고침 후 다시 검수하세요.');
        const a=el('a');a.download='jiwon-'+String(e.notice).replace(/[^a-zA-Z0-9_-]/g,'')+'-'+day+'.png';
        a.href=canvas.toDataURL('image/png');a.click();
      }catch{message('최신 자료를 확인할 수 없습니다. 새로고침 후 다시 시도하세요.')}
    };
    if(available)box.insertBefore(download,form);
    form.oninput=ev=>{
      if(ev.target.tagName==='TEXTAREA'){check.checked=false;check.onchange()}
    };
    const url=el('input');url.type='url';url.required=true;url.placeholder='등록한 지원한눈 카페 글 주소';url.setAttribute('aria-label',url.placeholder);
    const save=el('button','발행 이력 기록','save');save.disabled=true;
    inputs.push(save);
    check.onchange=()=>{
      for(const b of inputs)b.disabled=!check.checked||!storageOK;
      if(!available||!paint())download.disabled=true;
    };
    const line=el('div','','row');line.append(url,save);form.append(line);
    form.onsubmit=async ev=>{
      ev.preventDefault();if(!check.checked||!storageOK||sourceHealth(status))return message('당일 수집 상태를 다시 확인하세요.');
      const title=form.querySelector('textarea').value.trim();
      if(!title||title.length>1200)return message('제목을 확인하세요.');
      try{
        await update(list=>record(list,{...e,title},url.value.trim()));
        message('이 기기에 발행 이력을 저장했습니다.');
      }catch(err){message(err.message)}
    };
  };
  return box;
}
function render(){
  $('queue').setAttribute('aria-pressed',String(!historyMode));
  $('history').setAttribute('aria-pressed',String(historyMode));
  $('kind').hidden=historyMode;
  const done=new Set(rows.map(x=>x.id)),term=$('q').value.trim().toLowerCase();
  const kind=$('kind').value;
  const pending=events.filter(e=>pendingNew(e,rows,day));
  $('stats').textContent=day?day+' 기준 · 전체 '+events.length+'건 · 미발행 신규 후보 '+pending.length+'건'+(readOnly?' · 열람 전용':''):'';
  const list=(historyMode?rows:kind==='pending'?pending:events.filter(e=>!done.has(e.id)&&(!kind||kind===e.type)))
    .filter(e=>[e.title,e.region,e.agency,e.url].join(' ').toLowerCase().includes(term));
  $('items').replaceChildren(...list.slice(0,limit).map(historyMode?entry:preview));
  $('count').textContent='검색 결과 '+list.length+'건 · 발행 이력 '+rows.length+'건';
  $('more').hidden=limit>=list.length;
}
function switchMode(history){historyMode=history;limit=20;$('q').value='';$('kind').value='pending';render()}
$('history').onclick=()=>switchMode(true);
$('queue').onclick=()=>switchMode(false);
$('q').oninput=$('kind').onchange=()=>{limit=20;render()};
$('more').onclick=()=>{limit+=20;render()};
$('refresh').onclick=()=>location.reload();
$('export').onclick=()=>{
  const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(rows)],{type:'application/json'}));
  a.download='jiwon-cafe-history.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
};
$('import').onchange=async ev=>{
  const file=ev.target.files[0];if(!file)return;
  try{
    if(file.size>10000000)throw Error('10MB 이하의 이력 파일을 선택하세요.');
    const data=JSON.parse(await file.text());
    await update(list=>restore(list,data));switchMode(true);message('발행 이력을 합쳤습니다.');
  }catch(e){message(e.message)}finally{ev.target.value=''}
};
function sync(){
  try{rows=read();render()}catch{storageOK=false;$('health').textContent='이력 저장소 확인 필요 · 원고 복사 보류';$('health').className='warn';render()}
}
window.addEventListener('storage',e=>{if(!e.key||e.key===key)sync()});
async function data(path){
  const res=await fetch('../data/'+path,{cache:'no-store'});
  if(!res.ok)throw Error('배포 자료를 가져오지 못했습니다.');
  return res.json();
}
async function load(){
  sync();
  if(!storageOK)return;
  try{
    const [m,f]=await Promise.all([data('manifest.json'),data('cafe.json')]);
    if(!m.version||m.version!==f.version||f.schema!==1||m.status?.lastSuccess!==f.status?.lastSuccess||m.status?.bizinfoLastSuccess!==f.status?.bizinfoLastSuccess)throw Error('배포본이 다릅니다. 잠시 후 다시 확인하세요.');
    const reason=f.error||sourceHealth(m.status)||sourceHealth(f.status);
    readOnly=Boolean(reason||f.readOnly);
    day=f.day;version=m.version;
    if(!Array.isArray(f.events)||!day||(!readOnly&&day!==koreanDate()))throw Error('원고 목록 확인 필요');
    if(readOnly&&!f.readOnly&&(!f.events.length||f.error))throw Error(reason||'검수 대기');
    if(readOnly){
      $('health').className='warn';
      $('health').textContent=(reason||'수집 대기')+' 직전 자료는 열람만 가능합니다.';
    }else{
      status=m.status;
      $('health').textContent='수집 완료 '+fmt(status.lastSuccess)+' KST'+(f.baseline?' · 첫 비교 기준 저장용 자료입니다. 최근 공고와 마감 후보만 표시합니다.':' · 최근 7일 신규·변경과 마감 후보입니다.');
    }
    events=f.events;
    for(const k of new Set(events.map(e=>e.type)))$('kind').append(new Option(k,k));
    render();
  }catch(e){$('health').textContent=e.message;$('health').className='warn'}
}
load();
