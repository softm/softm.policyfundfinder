// Charts use the reviewed notice data verbatim. No external fonts, images or requests.
const themes=[
  ['농업·농촌',/농업|농촌|영농|귀농|농가|농식품|농산물/,'#16543f','#d4f69d'],
  ['소상공인',/소상공인|자영업|전통시장/,'#71351f','#ffd899'],
  ['창업',/창업|스타트업|벤처/,'#303974','#cddaff'],
  ['중소기업',/중소기업|중견기업/,'#134d63','#a8e9f2'],
  ['지원사업',/.*/,'#134a43','#bff0db']
];
const clean=s=>String(s??'').replace(/\s+/g,' ').trim();
export function cardData(e,title,day){
  const name=clean(title).replace(/^\[(신규|변경|최근 공고|D-[13])\]\s*/,'')
    .replace(/^\[지역 확인\]\s*/,'').replace(/^(\[[^\]]+\])\s*\1\s*/,'$1 ');
  const [category,,ink,accent]=themes.find(([,re])=>re.test(name));
  // An institution deadline need not be the applicant deadline.
  const period=clean(e.body?.match(/^공고상 기간  (.+)$/m)?.[1])||'모집기관 공고에서 확인';
  return {name,category,ink,accent,period,agency:clean(e.agency)||'공식 공고 참조',day};
}
export function paintCard(canvas,data,preview=false){
  const {name,category,ink,accent,period,agency,day}=data;
  const w=1080;
  canvas.width=w;canvas.height=1080;
  const ctx=canvas.getContext('2d');
  function rect(x,y,width,height,color,r=0){
    ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,width,height,r);ctx.fill();
  }
  function font(size,weight=700){
    ctx.font=weight+' '+size+'px "Pretendard","Apple SD Gothic Neo","Noto Sans CJK KR","Malgun Gothic",sans-serif';
    ctx.textBaseline='middle';
  }
  function label(s,x,y,size,color,weight=700){
    font(size,weight);ctx.fillStyle=color;ctx.fillText(s,x,y);
  }
  function fit(value,x,mid,width,maxLines,start,min,color){
    // Split unusually long Korean words too. Never silently cut a deadline.
    for(let size=start;size>=min;size-=2){
      font(size);
      let row='';const lines=[];
      for(const word of value.split(' ')){
        if(ctx.measureText(row+' '+word).width>width&&row){lines.push(row);row=''}
        if(row)row+=' ';
        for(const ch of word){
          if(ctx.measureText(row+ch).width>width){lines.push(row);row=''}
          row+=ch;
        }
      }
      lines.push(row);
      if(lines.length>maxLines)continue;
      lines.forEach((v,n)=>label(v,x,mid+(n-(lines.length-1)/2)*size*1.29,size,color));
      return true;
    }
    return false;
  }
  rect(0,0,w,w,ink);
  rect(60,60,18,42,accent,5);rect(86,46,18,56,accent,5);
  label('지원한눈',124,75,39,'#fff');
  ctx.textAlign='right';label(category,1012,75,34,accent);ctx.textAlign='left';
  rect(65,143,950,2,accent);
  const titleOK=fit(name,65,367,950,5,74,36,'#fff');
  rect(60,596,960,333,'#fff',28);
  label('공고상 기간',100,681,34,ink);
  const periodOK=fit(period,337,681,641,3,40,26,'#122d2a');
  rect(100,761,880,2,'#d4dfde');
  label('담당 기관',100,841,34,ink);
  const agencyOK=fit(agency,337,841,641,3,36,24,'#122d2a');
  label('신청자 마감은 공식 원문에서 확인하세요.',65,997,29,'#fff',500);
  ctx.textAlign='right';label(day+' 기준',1010,997,28,accent,500);
  if(!titleOK||!periodOK||!agencyOK||!name){
    rect(0,0,w,w,ink);ctx.textAlign='center';
    label('제목 또는 공고 정보를 확인하세요',540,540,42,'white');return false;
  }
  if(preview){
    ctx.translate(540,530);ctx.rotate(-0.28);ctx.textAlign='center';
    rect(-435,-65,870,130,'rgba(18,32,36,.91)',18);
    label('검수용  ·  발행 전 확인',0,0,54,'white');
  }
  return true;
}
