'use strict';
let sectors=[],report,category='home';
let reportRequest=0;
const el=id=>document.getElementById(id);
const labels=()=>Object.fromEntries(sectors.map(s=>[s.id,s.label]));

async function fetchJSON(path){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{const response=await fetch(path,{cache:'no-store',signal:controller.signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);return await response.json();}finally{clearTimeout(timer);}
}
function showLoadError(message){const box=el('error');box.hidden=false;box.replaceChildren(node('p',message));const link=node('a','최신 화면 다시 열기');const url=new URL(location.href);url.searchParams.set('v','20261218-briefline');link.href=url.href;link.className='quiet-button';box.append(link);}

const frequencyNames={monthly:'월간',annual:'연간',quarterly:'분기',snapshot:'확인 시점',decision:'정책 결정'};
function node(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function safeURL(raw){try{const u=new URL(raw);return u.protocol==='https:'?u.href:null;}catch{return null;}}
function sourceLink(source,label){const a=node('a',label||source?.name||'원문 보기');const url=safeURL(source?.url);if(url){a.href=url;a.target='_blank';a.rel='noopener noreferrer';}return a;}
function number(value,digits){return value.toLocaleString('ko-KR',{minimumFractionDigits:digits??0,maximumFractionDigits:digits??0});}
function periodLabel(period){if(!period)return '기준 미확인';if(/^\d{4}$/.test(period))return period+'년';if(/^\d{4}-Q[1-4]$/.test(period))return `${period.slice(0,4)}년 ${period.at(-1)}분기`;return /^\d{4}-\d{2}$/.test(period)?`${period.slice(0,4)}년 ${Number(period.slice(5))}월`:period.replaceAll('-','.');}
function formatValue(m,value){if(value===null||value===undefined)return '연결 대기';let v=number(value,m.digits);if(m.unit==='%')return `${m.signed&&value>0?'+':''}${v}%`;if(m.unit==='USD/task')return `$${v}`;return v;}
function componentShareText(metric,includeAmount=false){
 const share=metric?.componentShare;
 if(!share)return '';
 const percent=number(share.part/share.total*100,1)+'%';
 if(!includeAmount)return `${share.label} 비중 ${percent}`;
 const amount=share.part.toLocaleString('ko-KR',{maximumFractionDigits:6})+share.unit;
 return `${share.label} ${amount} · 전체의 ${percent}`;
}
function deltaInfo(m){
 if(m.current===null)return {text:'기준일과 원자료 연결 필요',direction:'neutral'};
 if(m.previous===null||m.previous===undefined||!m.comparable){
  if(typeof m.reportedChange==='number')return {text:`${m.reportedChange>0?'▲':m.reportedChange<0?'▼':'—'} ${m.reportedChangeLabel} ${number(Math.abs(m.reportedChange),1)}% · 기관 발표`,direction:m.reportedChange>0?'up':m.reportedChange<0?'down':'neutral'};
  return {text:m.frequency==='annual'?'연간 최신 발표값 · 전월 비교 제외':m.frequency==='quarterly'?'분기 최신 발표값 · 전월 비교 제외':m.id==='robo_return'?'최근 3개월 누적 · 전월 대비 수익률 아님':'비교 가능한 이전 원자료 없음',direction:'neutral'};
 }
 const diff=m.current-m.previous;
 if(m.deltaType==='pp')return {text:`${diff>0?'▲':diff<0?'▼':'—'} 변동률 ${number(Math.abs(diff),2)}%p ${diff>0?'확대':diff<0?'축소':'동일'}`,direction:diff>0?'up':diff<0?'down':'neutral'};
 if(m.previous===0)return {text:'이전값 0 · 증감률 산출 제외',direction:'neutral'};
 const d=diff/Math.abs(m.previous)*100;
 return {text:`${d>0?'▲':d<0?'▼':'—'} ${m.comparisonLabel||'전월 대비'} ${number(Math.abs(d),1)}%`,direction:d>0?'up':d<0?'down':'neutral'};
}
const overviewGroups=[{title:'경제·사회·규제·정치',categories:['macro']},{title:'부동산',categories:['realestate']},{title:'자동차·항공·우주·방산',categories:['mobility','defense']},{title:'AI·휴머노이드·로보틱스',categories:['ai','robotics']},{title:'2차전지·에너지·ESG',categories:['battery','energy']}];
function setActiveReportLink(hash) {
 for(const item of document.querySelectorAll('.report-nav a, #section-links a')){
  const active=item.hash===hash;
  item.classList.toggle('active',active);
  if(active)item.setAttribute('aria-current','location');
  else item.removeAttribute('aria-current');
 }
}

function selectCategory(id, scroll=true){
 category=id;
 document.querySelectorAll('#filters button').forEach(b=>{
  const selected=b.dataset.category===id;
  b.classList.toggle('selected',selected);
  b.setAttribute('aria-pressed',String(selected));
 });
 setActiveReportLink('#overview');
 render();
 if(scroll)window.scrollTo({top:0,behavior:'instant'});
}

const overviewMetricIds = [
 'provided-m-4-1', 'provided-m-4-6', 'provided-m-7-24', 'provided-m-8-29', 'provided-m-8-30',
];

function headlineMetricsForView(home) {
 const available=report.metrics.filter(metric=>home||metric.category===category);
 const byId=new Map(available.map(metric=>[metric.id,metric]));
 const preferred=home
  ? [...(report.overviewHighlights||[]).map(item=>item.metricId).filter(Boolean),...overviewMetricIds]
  : report.sectorBriefs?.[category]?.leadMetrics||[];
 return [...new Set([...preferred,...byId.keys()])]
  .map(id=>byId.get(id))
  .filter(metric=>metric&&/\d/.test(metric.valueText??''))
  .slice(0,4);
}

function renderHeadlineMetrics(metrics) {
 const strip=el('headline-metrics');
 strip.setAttribute('aria-label',category==='home'?'전체 대표 지표':labels()[category]+' 대표 지표');
 const cards=metrics.map(metric=>{
  const card=node('article',undefined,'headline-metric');
  const period=metricDisplay(metric).period||metric.basis;
  const label=node('h2',metric.title);
  label.title=metric.title;
  const value=node('strong',metric.valueText,'headline-metric-value');
  value.title=metric.valueText;
  value.classList.toggle('compound',metric.valueText.length>20);
  const change=node('span',metric.deltaText||'','headline-metric-change');
  if(metric.deltaText)change.title=metric.deltaText;
  const context=node('p',undefined,'headline-metric-context');
  if(period){
   const basis=node('span',period);
   basis.title=period;
   context.append(basis);
  }
  if(safeURL(metric.source?.url)){
   const link=sourceLink(metric.source);
   link.title=link.textContent;
   context.append(link);
  }
  card.append(label,value,change,context);
  return card;
 });
 strip.replaceChildren(...cards);
 strip.scrollLeft=0;
 strip.hidden=false;
}

const sectorHeadlineMetrics={
 macro:[['provided-m-4-1','수출'],['provided-m-4-6','']],
 realestate:[['provided-m-5-11','매매'],['provided-m-5-13','전세']],
 mobility:[['provided-m-6-15','수출'],['provided-m-6-17','중국 NEV']],
 defense:[['provided-m-6-22','수주잔고'],['provided-m-6-20','우주항공청 예산']],
 ai:[['provided-m-7-27','AA 과제 비용']],
 robotics:[['provided-m-7-24','ROBO']],
 battery:[['provided-m-8-30','이차전지'],['provided-m-8-29','양극재']],
 energy:[['provided-m-8-33','도매전력'],['provided-m-8-31','두바이유']],
};

function renderSectorHeadline(home, metrics, brief){
 const title=home?'':brief?.inlineJudgment||brief?.judgment||metrics[0]?.meaning||'';
 el('sector-headline-text').textContent=title;
 el('sector-headline').hidden=!title;
 el('sector-heading-context').hidden=home||(!title&&!brief);
 const values=el('sector-headline-values');
 values.replaceChildren();
 if(!title)return;
 const byId=new Map(metrics.map(metric=>[metric.id,metric]));
 for(const [id,label] of sectorHeadlineMetrics[category]||[]){
  const metric=byId.get(id);
  if(!metric)continue;
  const period=metric.period&&!metric.period.startsWith(report.month)?periodLabel(metric.period):'';
  const item=node('span',undefined,'sector-headline-value');
  item.append(node('span',[period,label].filter(Boolean).join(' ')),node('strong',metric.valueText));
  values.append(item);
 }
}

function renderMonthlyBrief(home, metrics){
 const brief=report.sectorBriefs?.[category];
 const headline=home?(report.overviewJudgment||(!metrics.length?report.headline:'')):'';
 el('month-brief').hidden=!home||(!headline&&!metrics.length);
 el('headline').textContent=headline||'';
 el('headline').hidden=!headline;
 renderSectorHeadline(home,metrics,brief);

 const highlights=el('month-highlights');
 const overviewMetrics=home?metrics:[];
 const notesById=new Map((report.overviewHighlights||[]).map(note=>[note.metricId,note]));
 highlights.replaceChildren(...overviewMetrics.map(metric=>{
  const item=node('li');
  const note=notesById.get(metric.id);
  const share=componentShareText(metric);
  item.append(node('strong',metric.title));
  if(note?.interpretation||metric.meaning)item.append(node('span',note?.interpretation||metric.meaning));
  if(share)item.append(node('span',share,'overview-evidence'));
  if(note?.watch)item.append(node('span','추적할 점 · '+note.watch,'overview-watch'));
  else if(metric.impact&&metric.impact!==metric.meaning)item.append(node('span',metric.impact));
  return item;
 }));
 highlights.hidden=!overviewMetrics.length;

 const details=el('sector-brief');
 details.hidden=home||!brief;
 details.open=false;
 const body=el('sector-brief-body');
 body.replaceChildren();
 if(home||!brief)return;
 for(const [label,text] of [['판단 근거',brief.evidence],['다음 확인 사항',brief.watch]]){
  if(!text)continue;
  const row=node('div');
  const detail=node('dd',text);
  if(label==='다음 확인 사항'&&brief.watchEvent){
   const event=report.calendar?.find(item=>item.event===brief.watchEvent&&item.categories.includes(category));
   if(event&&safeURL(event.source?.url)){
    const link=sourceLink(event.source,`${event.date} · ${event.event} ↗`);
    link.className='brief-event';
    detail.append(link);
   }
  }
  row.append(node('dt',label),detail);
  body.append(row);
 }
}

function appendSources(container,primary,sources=[],label='관련 원문'){
 const primaryURL=safeURL(primary?.url);
 if(primaryURL)container.append(sourceLink(primary,primary.name+' · 원문 ↗'));
 const seen=new Set([primaryURL]);
 const related=sources.filter(source=>{
  const url=safeURL(source?.url);
  if(!url||seen.has(url))return false;
  seen.add(url);
  return true;
 });
 if(!related.length)return;
 const details=node('details',undefined,'related-sources');
 details.append(node('summary',label));
 const list=node('ul');
 for(const source of related){
  const item=node('li');
  item.append(sourceLink(source,source.name+(source.title?' · '+source.title:'')+' ↗'));
  list.append(item);
 }
 details.append(list);
 container.append(details);
}

function renderSectorHome(){const provided=report.kind==='summary';const groups=provided?report.sectorSummaries:overviewGroups.map(g=>{const ms=report.metrics.filter(m=>g.categories.includes(m.category)&&m.current!==null);const news=report.news.filter(n=>g.categories.includes(n.category));return {...g,message:news[0]?.headline||'수록 자료와 공식 출처 확인',stats:ms.slice(0,6).map(m=>[`${m.title} · ${periodLabel(m.period)}`,formatValue(m,m.current)+(m.unit==='%'||m.unit==='USD/task'?'':' '+m.unit)]),issues:news.map(n=>n.headline),opportunity:ms[0]?.impact||'해당 월 공식 발표 확인',risk:'자료별 실적 기준월·범위·발표 단계가 다르므로 원문을 함께 확인하세요.'};});
 el('sector-home-grid').replaceChildren();for(const g of groups){const card=node('article',undefined,'sector-summary-card');if(g.categories.length>1)card.classList.add('wide-summary');const top=node('div',undefined,'summary-card-heading');top.append(node('h2',g.title));card.append(top,node('p',g.message,'sector-takeaway'));const stats=node('div',undefined,'sector-summary-stats');
 const rows=g.metricIds?g.metricIds.map(id=>report.metrics.find(m=>m.id===id)).filter(Boolean).map(m=>[m.title,m.valueText,metricDisplay(m).period]):g.stats;
 for(const [label,value,basis] of rows){
  const box=node('div');
  const amount=node('strong',value);
  if(label==='산업활동'&&typeof value==='string'&&value.includes(' · ')){
   amount.classList.add('overview-metric-parts');
   amount.replaceChildren(...value.split(' · ').map(part=>node('span',part)));
  }
  box.append(node('span',label),amount);
  if(basis)box.append(node('small',basis));
  stats.append(box);
 }
 card.append(stats);for(const [label,text] of [['기회',g.opportunity],['리스크',g.risk]]){const p=node('p',undefined,`overview-implication ${label==='기회'?'tone-positive':'tone-negative'}`);p.append(node('b',label),document.createTextNode(text));card.append(p);}
 if(g.issues.length){const details=node('details',undefined,'summary-issues');const list=node('ul');g.issues.forEach(t=>list.append(node('li',t)));details.append(node('summary','이달의 핵심 이슈'),list);card.append(details);}
 const nav=node('div',undefined,'summary-detail-links');for(const cat of g.categories){const b=node('button',`${labels()[cat]} 상세 보기`);b.addEventListener('click',()=>selectCategory(cat));nav.append(b);}card.append(nav);
 el('sector-home-grid').append(card);}
}

function metricPeriod(m){
 if(!m.period)return '';
 if(m.period.endsWith('전망')||m.frequency==='forecast')return periodLabel(m.period);
 if(m.observationLabel)return m.observationLabel;
 if(m.frequency==='annual')return periodLabel(m.period)+' · 연간 자료';
 if(m.frequency==='quarterly')return periodLabel(m.period)+' · 분기 자료';
 if(m.frequency==='decision')return periodLabel(m.period)+' · 정책 결정';
 if(m.period.slice(0,7)<report.month)return periodLabel(m.period)+' · 이전 기준 참고';
 return periodLabel(m.period)+(m.period.length===7?' 실적':' 관측');
}

function metricDisplay(m){
 const alternate=m.coverageStatus==='alternate'?m.basis?.match(/^(대체 (?:지표|계열|출처)) · /):null;
 let period=metricPeriod(m);
 if(m.valueText?.endsWith(' (잠정)'))period=period.replace(/ · 잠정$/,'');
 if(alternate&&!period.includes('대체'))period=[period,alternate[1]].filter(Boolean).join(' · ');
 if(m.period?.endsWith(' 전망')&&m.history?.currentLabel)period=`${m.history.currentLabel} · ${period.replace(/ 전망$/,'')}`;
 return {period,basis:alternate?m.basis.slice(alternate[0].length):m.basis};
}

function summaryMetric(m){
 const card=node('article',undefined,'metric-card summary-metric-card');
 const {period,basis}=metricDisplay(m);
 const reading=node('div',undefined,'metric-reading');
 reading.append(node('div',m.valueText,'metric-value provided-value'));
 if(period)reading.append(node('p',period,'metric-period'));
 card.append(node('h3',m.title));
 card.append(reading);
 if(m.history||m.deltaText){
  const tone=m.tone==='risk'?'tone-negative':m.tone==='positive'?'tone-positive':'';
  const comparison=node('div',undefined,`provided-delta ${tone}`);
  const {previousLabel,previousValue,change}=m.history||{};
  const previous=[previousLabel,previousValue].filter(Boolean).join(' ');
  const delta=change||m.deltaText||'';
  if(previous&&!delta.includes(previous)){
   comparison.append(node('span',previous,'metric-history'));
   if(delta)comparison.append(document.createTextNode(' · '),node('strong',delta));
  }else comparison.textContent=delta;
  card.append(comparison);
 }
 if(basis)card.append(node('div',basis,'metric-meta'));
 if(report.origin==='independent'&&m.period){
  const release=m.publicationDateStatus==='unknown'?'발표일 미표기':m.published?`발표 ${periodLabel(m.published)}`:'';
  const basisDate=m.asOf||report.asOf||report.cutoff;
  const dates=[release,basisDate&&`작성 ${periodLabel(basisDate)}`].filter(Boolean);
  if(dates.length)card.append(node('p',dates.join(' · '),'metric-meta metric-dates'));
 }
 if(m.relatedComparison?.caption){
  const related=m.relatedComparison;
  const reference=node('div',undefined,'metric-reference');
  reference.append(node('strong','별도 계열'),node('p',related.caption));
  appendSources(reference,related.source,[related.secondarySource]);
  card.append(reference);
 }
 if(m.displayNote){
  const details=node('details',undefined,'metric-definition-note');
  details.append(node('summary','산출 기준'),node('p',m.displayNote));
  card.append(details);
 }
 const meaning=[m.meaning,componentShareText(m,true)].filter(Boolean).join(' · ');
 for(const [label,text] of [['의미',meaning],['파급',m.impact]])if(text){
  const block=node('p',undefined,'meaning');
  block.append(node('b',label),document.createTextNode(text));
  card.append(block);
 }
 const links=node('div',undefined,'metric-links');
 appendSources(links,m.source,[m.componentShare?.source,...(m.sources||[])],'대조·참고 자료');
 if(links.childElementCount)card.append(links);
 return card;
}
function summaryNews(n,policy=false){
 const card=node('article',undefined,'news-card');
 const top=node('div',undefined,'card-top');
 const dateLabel=n.eventDate&&n.eventDate!==n.published
  ? `발표 ${periodLabel(n.published)} · 사건 ${periodLabel(n.eventDate)}`
  : n.dateLabel||n.published?.replaceAll('-','.')||'';
 top.append(node('span',dateLabel,'news-date'));
 if(n.stage)top.append(node('span',n.stage,'news-stage'));
 card.append(node('h3',n.headline),top);
 if(n.analysis){
  const analysis=newsSection('시사점',n.analysis,true);
  if(n.tone==='risk')analysis.classList.add('tone-negative');
  if(n.tone==='positive')analysis.classList.add('tone-positive');
  card.append(analysis);
 }
 card.append(newsSection(policy?'내용':'근거',policy?n.content:n.facts));
 if(n.track)card.append(newsSection('확인할 점',n.track));
 const bottom=node('div',undefined,'news-bottom');
 appendSources(bottom,n.source,n.sources);
 if(bottom.childElementCount)card.append(bottom);
 return card;
}
function renderCalendar(){
 const container=el('calendar-table');
 container.replaceChildren();
 const items=(report.calendar||[]).filter(item=>item.categories.includes(category));
 el('calendar-section').hidden=category==='home'||!items.length;
 if(el('calendar-section').hidden)return;
 const table=node('table'),head=node('tr'),thead=node('thead'),body=node('tbody');
 for(const label of ['일자','일정','관전 포인트']){
  const heading=node('th',label);
  heading.scope='col';
  head.append(heading);
 }
 thead.append(head);
 for(const item of items){
  const row=node('tr'),event=node('td');
  event.append(safeURL(item.source?.url)?sourceLink(item.source,item.event+' ↗'):node('span',item.event));
  const watch=node('td');
  if(item.stage)watch.append(node('strong',item.stage),document.createTextNode(' · '));
  watch.append(document.createTextNode(item.watch));
  row.append(node('td',item.date),event,watch);
  body.append(row);
 }
 table.append(thead,body);
 container.append(table);
}

function renderSupplement(s){
 const card=node('article',undefined,'news-card');
 const metrics=(s.metricIds||[]).map(id=>report.metrics.find(m=>m.id===id)).filter(Boolean);
 const list=node('ul');
 for(const m of metrics){
  const detail=[metricPeriod(m),m.history?.change||m.deltaText,componentShareText(m,true)].filter(Boolean);
  const item=node('li');
  item.append(node('strong',`${m.title} ${m.valueText}`),document.createTextNode(' · '+detail.join(' · ')));
  list.append(item);
 }
 for(const text of s.points)list.append(node('li',text));
 card.append(node('h3',s.title),list);
 const links=node('div',undefined,'news-bottom');
 const evidence=metrics.flatMap(m=>[m.source,m.componentShare?.source]).filter(Boolean);
 appendSources(links,evidence[0],[...evidence.slice(1),...(s.sources||[])],'분석 근거');
 if(links.childElementCount)card.append(links);
 return card;
}

function renderSummary(){const metrics=report.metrics.filter(m=>m.category===category),news=report.news.filter(n=>n.category===category),policies=report.policies.filter(n=>n.category===category),supplements=report.supplements.filter(s=>s.categories.includes(category));
 const {leadMetrics=[],leadNews}=report.sectorBriefs?.[category]||{};
 if(leadMetrics.length){
  const ranks=new Map(leadMetrics.map((id,index)=>[id,index]));
  metrics.sort((a,b)=>(ranks.get(a.id)??leadMetrics.length)-(ranks.get(b.id)??leadMetrics.length));
 }
 if(leadNews){
  news.sort((a,b)=>Number(b.id===leadNews)-Number(a.id===leadNews)||(b.eventDate||b.published).localeCompare(a.eventDate||a.published));
 }
 el('metric-grid').dataset.count=String(metrics.length);el('metric-grid').replaceChildren(...metrics.map(summaryMetric));el('news-grid').replaceChildren(...news.map(n=>summaryNews(n)));
 el('metric-notice').hidden=true;el('pending-panel').hidden=true;
 if(!metrics.length)el('metric-grid').append(node('p','이 분야의 별도 대표 지표는 이번 보고서에 없습니다.','empty'));
 if(!news.length)el('news-grid').append(node('p','이 분야의 해당 월 수록 이슈가 없습니다.','empty'));
 el('provided-extra').hidden=false;
 el('policy-grid').replaceChildren(...policies.map(n=>summaryNews(n,true)));
 const policyNote=report.sectorBriefs?.[category]?.policyNote;
 if(!policies.length&&policyNote)el('policy-grid').append(node('p',policyNote,'policy-note'));
 el('provided-policy').hidden=!policies.length&&!policyNote;
 el('supplement-section').hidden=!supplements.length;el('supplement-list').replaceChildren(...supplements.map(renderSupplement));
 const sourcePanel=el('source-table');sourcePanel.replaceChildren();const references=(report.references||[]).filter(s=>s.categories.includes(category));
 if(references.length){const header=node('div',undefined,'source-row header');['자료 제목 / 원문','기관·매체','발표일','자료 유형'].forEach(t=>header.append(node('span',t)));sourcePanel.append(header);for(const source of references){const row=node('div',undefined,'source-row bibliography-row');row.append(sourceLink(source,source.title||source.name),node('span',source.name),node('span',source.published?source.published.replaceAll('-','.'):source.kind==='통계 시계열'?'시계열 자료':'원문 기준일 참조'),node('span',source.kind||'참고자료'));sourcePanel.append(row);}}
 else {for(const item of [...metrics,...news,...policies]){if(!item.source)continue;const row=node('div',undefined,'source-row');row.append(sourceLink(item.source,item.source.title||item.title||item.headline),node('span',item.source.name),node('span',item.source.published||item.published||''),node('span',item.source.kind||'발표자료'));sourcePanel.append(row);}if(!sourcePanel.childElementCount)sourcePanel.append(node('p','이 분야의 개별 원문 연결을 보완하고 있습니다.','source-empty'));}
 el('data-notes').replaceChildren(...(report.origin==='independent'?(report.dataNotes||['통계의 실적 기준월과 발표일을 구분합니다.']):['통계의 실적 기준월·발표일과 지표의 비교 범위를 구분합니다.','AI·로봇 지표의 상세 기준과 공식 출처는 각 카드에서 확인할 수 있습니다.']).map(t=>node('li',t)));
}

function metricCard(m){
 const card=node('article',undefined,'metric-card');const top=node('div',undefined,'card-top');
 const state=m.frequency==='annual'?'연간 최신값':m.frequency==='quarterly'?'분기 최신값':m.frequency==='snapshot'?'현재값 확인':m.fresh===false?'이전 발표 유지':'출처 확인';
 top.append(node('span',labels()[m.category],'category-label'),node('span','● '+state,'state'));
 card.append(top,node('h3',m.title),node('div',`${m.source.name} · ${periodLabel(m.period)}${m.scope?' · '+m.scope:''}`,'metric-meta'));
 const value=node('div',formatValue(m,m.current),'metric-value');if(m.unit!=='%')value.append(node('small',m.unit==='USD/task'?'/ 과제':m.unit));card.append(value);
 const delta=deltaInfo(m);card.append(node('div',delta.text,`delta ${delta.direction}`));
 if(m.previous!==null&&m.previous!==undefined&&m.comparable){
  const bars=node('div',undefined,'comparison');const max=Math.max(Math.abs(m.current),Math.abs(m.previous),.00001);
  for(const [label,val] of [[periodLabel(m.previousPeriod),m.previous],[periodLabel(m.period),m.current]]){const row=node('div',undefined,'bar-row');const track=node('div',undefined,'bar-track');const fill=node('div',undefined,'bar-fill');fill.style.width=`${Math.abs(val)/max*100}%`;track.append(fill);row.append(node('span',label),track,node('strong',formatValue(m,val)));bars.append(row);}card.append(bars);
  if(m.previousSource)card.append(sourceLink(m.previousSource,'이전 기간 원문 ↗'));
 }
 if(m.note)card.append(node('div',m.note,'no-comparison'));
 const meaning=node('p',undefined,'meaning');meaning.append(node('b','의미'),document.createTextNode(m.meaning));const impact=node('div',undefined,'impact');impact.append(node('b','파급'),document.createTextNode(m.impact));card.append(meaning,impact);const link=sourceLink(m.source,'원문 출처 ↗');link.className='metric-source';card.append(link);return card;
}
function newsSection(label,items,analysis=false){const box=node('div',undefined,`news-section${analysis?' news-analysis':''}`);box.append(node('strong',label));if(Array.isArray(items)){if(items.length===1)box.append(node('p',items[0]));else if(items.length>1){const list=node('ul');items.forEach(t=>list.append(node('li',t)));box.append(list);}}else box.append(node('p',items));return box;}
function newsCard(n){const card=node('article',undefined,'news-card');const top=node('div',undefined,'card-top');top.append(node('span',n.tag,'news-tag'),node('span',n.published.replaceAll('-','.'),'news-date'),node('span',n.stage,'news-stage'));card.append(node('h3',n.headline),top,newsSection('시사점',n.analysis,true),newsSection('근거',n.facts),newsSection('확인할 점',n.track));const bottom=node('div',undefined,'news-bottom');bottom.append(sourceLink(n.source,'공식 발표 원문 ↗'),node('span',n.review==='auto'?'자동 작성 · 원문 대조 필요':'자료 검토 '+(n.reviewedAt||report.reviewedAt||report.cutoff).replaceAll('-','.')));card.append(bottom);return card;}
function render(){
 const home=category==='home';
 const headlineMetrics=headlineMetricsForView(home);
 el('sector-home').hidden=!home;
 renderHeadlineMetrics(headlineMetrics);
 renderMonthlyBrief(home,headlineMetrics);
 if(!home&&report.kind==='summary')renderCalendar();else el('calendar-section').hidden=true;
 for(const id of ['indicators','briefing','sources'])el(id).hidden=home;
 el('report-title').textContent=home?'동향보고서 요약':labels()[category]||'동향 브리핑';
 el('section-links').hidden=home||report.kind!=='summary';
 if(home){el('provided-extra').hidden=true;renderSectorHome();return;}
 if(report.kind==='summary'){
  renderSummary();
  for(const link of el('section-links').querySelectorAll('a'))link.hidden=el(link.hash.slice(1)).hidden;
  return;
 }
 el('provided-extra').hidden=true;
 const allMetrics=report.metrics.filter(m=>category==='all'||m.category===category),metrics=allMetrics.filter(m=>m.current!==null),pending=allMetrics.filter(m=>m.current===null),news=report.news.filter(n=>category==='all'||n.category===category);
 el('metric-grid').replaceChildren(...metrics.map(metricCard));if(!metrics.length)el('metric-grid').append(node('p','이 분야의 수치 자료를 연결하고 있습니다. 아래 뉴스와 연결 현황을 확인하세요.','empty'));
 el('news-grid').replaceChildren(...news.map(newsCard));if(!news.length)el('news-grid').append(node('p','이 분야의 해당 월 검증 뉴스가 아직 없습니다.','empty'));
 
 el('metric-notice').hidden=false;
 el('metric-notice').textContent='월간·분기·연간 자료를 구분합니다. 전월 대비와 전년 대비는 표시된 비교 기준을 확인하세요.';
 el('pending-list').replaceChildren();el('pending-panel').hidden=!pending.length;
 for(const m of pending){const row=node('div',undefined,'connection-row');row.append(node('strong',m.title),node('p',m.note||'원자료 연결 대기'),sourceLink(m.source,'공식 출처 ↗'));el('pending-list').append(row);}
 
 const header=node('div',undefined,'source-row header');['지표 / 출처','실적 기준','비교 기준','검증 상태'].forEach(t=>header.append(node('span',t)));el('source-table').replaceChildren(header);
 for(const m of allMetrics){const row=node('div',undefined,'source-row');const comparison=m.comparable?`${periodLabel(m.previousPeriod)} 대비`:m.reportedChangeLabel||'비교 제외';row.append(sourceLink(m.source,m.title),node('span',periodLabel(m.period)),node('span',comparison),node('span',m.current===null?'연결 대기':m.frequency==='annual'?'연간 최신값':m.frequency==='quarterly'?'분기 최신값':m.fresh===false?'이전 발표 유지':'출처 확인',m.current===null?'unknown':''));el('source-table').append(row);}
 el('data-notes').replaceChildren(...(report.dataNotes||[]).map(t=>node('li',t)));
}
async function loadReport(path){
 const request=++reportRequest;
 el('loading').hidden=false;el('error').hidden=true;el('report').hidden=true;
 el('headline-metrics').hidden=true;el('report-dates').hidden=true;
 try{
 const next=await fetchJSON(path);
 if(request!==reportRequest)return;
 if(!Array.isArray(next.metrics)||!Array.isArray(next.news))throw new Error('보고서 형식 오류');
 const priorKind=report?.kind;
 report=next;
 const provided=report.kind==='summary';if(priorKind!==report.kind)category='home';
 const cutoff = el('cutoff');
 cutoff.dateTime = report.cutoff;
 cutoff.textContent = report.cutoff.replaceAll('-','.');
 el('updated-at').textContent = provided
  ? report.origin === 'independent'
    ? report.publicationMode === 'historical' ? '월말 기준 재현'
      : report.phase === 'enriched' ? '보강 '+report.updatedAt.replaceAll('-','.') : '1차 보고서'
    : report.revisedAt ? '수정 '+report.revisedAt.replaceAll('-','.') : ''
  : report.reviewedAt ? '자료 검토 '+report.reviewedAt.replaceAll('-','.') : '';
 el('report-dates').hidden = false;
 el('filters').replaceChildren();for(const sector of [{id:'home',label:'동향보고서 요약'},...sectors]){const b=node('button',sector.label);b.dataset.category=sector.id;b.classList.toggle('selected',sector.id===category);b.setAttribute('aria-pressed',String(sector.id===category));el('filters').append(b);}render();el('report').hidden=false;
 }catch(e){
  if(request!==reportRequest)return;
  showLoadError(e.name==='AbortError'?'자료 응답이 지연되고 있습니다. 최신 화면 다시 열기를 눌러 주세요.':'보고서를 불러오지 못했습니다. 최신 화면 다시 열기를 눌러 주세요.');
  console.error(e);
 }finally{
  if(request===reportRequest)el('loading').hidden=true;
 }
}
async function init(){try{const [index,config]=await Promise.all([fetchJSON('data/index.json'),fetchJSON('data/sectors.json')]);sectors=config;
 for(const [label,entries] of [['월간 동향보고서',index.summaryReports||[]]]){const group=node('optgroup');group.label=label;for(const entry of entries){const option=node('option',entry.label);option.value=entry.path;group.append(option);}el('month-select').append(group);}
 el('month-select').value=index.summaryReports?.[0]?.path;el('month-select').addEventListener('change',e=>loadReport(e.target.value));await loadReport(el('month-select').value);
 }catch(e){el('loading').hidden=true;showLoadError('보고서 목록을 불러올 수 없습니다. 최신 화면 다시 열기를 눌러 주세요.');console.error(e);}}
el('filters').addEventListener('click',e=>{
 const button=e.target.closest('button[data-category]');
 if(button&&report)selectCategory(button.dataset.category);
});
el('print-button').addEventListener('click',()=>window.print());
document.querySelectorAll('.brand, .report-nav a').forEach(link=>link.addEventListener('click',()=>{
 if(!report||el('report').hidden)return;
 if(link.hash==='#overview')selectCategory('home',false);
 else if(category==='home')selectCategory('macro',false);
 if(link.hash==='#sources')el('sources').querySelector('details').open=true;
 setActiveReportLink(link.hash);
}));
el('section-links').addEventListener('click',event=>{
 const link=event.target.closest('a');
 if(!link)return;
 setActiveReportLink(link.hash);
 if(link.hash==='#sources')el('sources').querySelector('details').open=true;
});
init();
