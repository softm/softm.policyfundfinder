import {safeText as e,normalizeTag} from './core.js';
export function tagSearchUrl(tag,base){const u=new URL(base);u.search='';u.hash='';u.searchParams.set('tag',normalizeTag(tag));return u.href;}
export function renderTagLinks(program,base,selected='',limit=Infinity){
  const tags=[...new Set((program.tags||[]).map(t=>String(t).replace(/^#+/,'').trim()).filter(Boolean))];
  const links=tags.map((tag,i)=>`<a class="tag-link ${normalizeTag(tag)===normalizeTag(selected)?'selected':''}${i>=limit?' extra-tag':''}" href="${e(tagSearchUrl(tag,base))}" data-action="tag" data-tag="${e(tag)}" aria-label="${e(tag)} 태그 공고 조회">#${e(tag)}</a>`).join('');
  if(tags.length<=limit)return links;
  const more=`+${tags.length-limit}개`;
  return links+`<button type="button" class="tag-link" data-action="toggle-tags" aria-expanded="false" data-more="${more}">${more}</button>`;
}
