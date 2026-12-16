import { monthlySeries, observationMonth, recordedValues } from "./trends.js?v=2";
import { buildRegionLookup, centerOnAnchor, globeProjection, limitLatitude, wrapLongitude } from "./globe.js?v=1";

async function readJson(path) {
  const response = await fetch(path, {cache:"no-cache"});
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

const editions = [
  ["2026-08", "../../../data/summaries/2026-08.json"],
  ["2026-09", "../../../data/summary-report.json"],
  ["2026-10", "../../../data/summaries/2026-10.json"],
];
const priorityRegions = ["CN","US","IN"];
const worldView = {lon:158,lat:39,scale:1};
const regionZoom = 1.75;
const worldZoom = 1.38;
const maxZoom = 32;
const siteLabelZoom = 2.25;
const domesticSiteDetailZoom = 21;
const siteMarkerOffsets = [[0,0]];
for (const distance of [30,60,90,120,150]) {
  const diagonal = Math.round(distance/Math.sqrt(2));
  siteMarkerOffsets.push([0,-distance],[distance,0],[0,distance],[-distance,0],
    [diagonal,-diagonal],[diagonal,diagonal],[-diagonal,diagonal],[-diagonal,-diagonal]);
}
const featureMetrics = ["provided-m-6-17","focus-us-vehicles","focus-in-pv","provided-m-4-2"];

function regionData(locations, report) {
  const records = new Map([
    ...report.news.map(item=>[item.id,{...item,type:"news"}]),
    ...report.policies.map(item=>[item.id,{...item,type:"policy"}]),
  ]);
  const regions = {};
  for (const [key,region] of Object.entries(locations)) {
    const events = region.events.flatMap(location=>{
      const record = records.get(location.id);
      return record ? [{...record,...location,date:record.eventDate??record.published??"",fact:record.content??record.facts?.join(" ")}] : [];
    }).sort((a,b)=>b.date.localeCompare(a.date));
    regions[key] = {
      ...region,events,eventIds:new Set(events.map(event=>event.id)),
      metricIds:new Set(region.metricIds),supplementIds:new Set(region.supplementIds),calendarEvents:new Set(region.calendarEvents),
    };
  }
  return regions;
}

async function initialize() {
  const [canonical,geometry,locations,regional,labels,administration,hkmc,yongsan] = await Promise.all([
    readJson("../../../data/summaries/2026-11.json"),
    readJson("geography.json?v=1"),
    readJson("locations.json?v=3"),
    readJson("regional-focus.json?v=1"),
    readJson("map-labels.json?v=1"),
    readJson("map-admin.json?v=1"),
    readJson("hkmc-sites.json?v=2"),
    readJson("yongsan-sites.json?v=3"),
  ]);
  if (canonical.month!=="2026-11" || regional.month!==canonical.month || regional.asOf>canonical.asOf) {
    throw new Error("11월호 기준일 불일치");
  }
  const report = {...canonical};
  for (const key of ["metrics","news","policies","calendar","supplements"]) {
    report[key] = [...canonical[key],...regional[key]];
  }
  const archives = Promise.allSettled(editions.map(async ([month,path])=>{
    const archive = await readJson(path);
    if (!Array.isArray(archive.metrics)) throw new Error(`${month} 지표 형식`);
    return {...archive,month};
  }));
  const sites = [...yongsan.map(site=>({...site,group:"yongsan"})),...hkmc.map(site=>({...site,group:"hkmc",type:"factory"}))];
  start(report,{...geometry,regions:regionData(locations,report),labels,administration,sites},archives);
}

initialize().catch(error=>{
  console.error(error);
  document.getElementById("load-status").textContent = "11월호 데이터를 불러오지 못했습니다. 상단의 기존 보고서·월별 목록을 이용해 주세요.";
});

function start(report, data, archives) {
  const $ = id => document.getElementById(id);
  const canvas = $('map');
  const ctx = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const keys = Object.keys(data.regions);
  const quickRegions = [...priorityRegions,"KR"];
  const views = {map:'지역 지도', metrics:'지표·비교', issues:'뉴스·정책', outlook:'시사점·일정', sources:'출처'};
  const sectors = {macro:'경제·사회·규제·정치',realestate:'부동산',mobility:'자동차',defense:'항공우주·방산',ai:'AI',robotics:'휴머노이드·로봇',battery:'2차전지',energy:'에너지·ESG'};
  const kindNames = {all:"모두",news:"뉴스·현안",policy:"정책·제도"};
  const siteNames = {hkmc:"HKMC 완성차 공장",yongsan:"용산그룹 거점"};
  const visibleSiteGroups = new Set(Object.keys(siteNames));
  const highlightedCountries = new Set(quickRegions.flatMap(id=>data.regions[id].countries));
  let width, height, density;
  let region = null;
  let currentEvent = null;
  let selectedSite = null;
  let selectedMetric = null;
  let previousReports = [];
  let historyLoading = true;
  let missingArchives = [];
  let auto = !reduce;
  let camera = {...worldView};
  let flight = null;
  let drag = null;
  const touches = new Map();
  let pinch = null;
  let needsPaint = true;
  let view = 'map';
  let sector = "";
  let reportRegion = "";
  let issueKind = "all";
  let last = performance.now();
  const world = data.world;
  const regionAt = buildRegionLookup(world,data.regions);
  const flags = new Map();
  const eventsPins = new Map();
  const sitePins = new Map();
  const buttonByRegion = new Map();

  function element(tag, css, label) {
    const e = document.createElement(tag);
    if (css) e.className = css;
    if (label) e.textContent = label;
    return e;
  }
  function button(css, label, action) {
    const e = element('button', css, label);
    e.type = 'button';
    e.addEventListener('click', action);
    return e;
  }
  function facilityClass(site) {
    return site.group + '-' + site.type;
  }
  function facilityIcon(site) {
    const icon = element('span','factory-icon '+facilityClass(site));
    icon.setAttribute('aria-hidden','true');
    return icon;
  }
  function sourceLink(source) {
    const link = element('a', 'source', source.name ? source.name + ' 원문' : "원문");
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function selectMapRegion(key, id = null) {
    view = 'map';
    const country = data.regions[key];
    const event = country?.events.find(item => item.id === id);
    const previousScale = flight?.to.scale ?? camera.scale;
    if (event && sector && event.category!==sector) sector=event.category;
    if (country?.bounds) {
      const [lon,lat,span] = country.bounds;
      const regionScale = Math.max(2.25,190 / span);
      const [targetLon,targetLat] = event?.point ?? [lon,lat];
      const scale = event ? Math.min(maxZoom,Math.max(previousScale,regionScale * 2.15))
        : key === "KR" || previousScale < regionZoom ? regionScale : previousScale;
      beginFlight({lon:targetLon,lat:targetLat,scale},previousScale >= regionZoom ? 420 : 700);
    } else {
      beginFlight(worldView,650);
    }
    focusMapRegion(key,id);
  }
  function selectMapSite(site) {
    view = "map";
    const [lon,lat] = site.point;
    const minimumZoom = site.region==='KR' ? domesticSiteDetailZoom
      : site.region==='US' && visibleSiteGroups.size===2 ? 20 : 8;
    beginFlight({lon,lat,scale:Math.max(minimumZoom,camera.scale)},475);
    focusMapRegion(site.region ?? null,null,site);
  }
  function focusMapRegion(key, id = null, site = null) {
    region = key;
    reportRegion = key ?? "";
    currentEvent = id;
    selectedSite = site;
    selectedMetric = null;
    needsPaint = true;
    updateScreen();
  }
  function selectRegion(key) {
    if (view === "map") {
      selectMapRegion(key || null);
      return;
    }
    reportRegion = key;
    selectedMetric = null;
    updateView();
  }
  function beginFlight(target, ms) {
    const turn = wrapLongitude(target.lon - camera.lon);
    flight = {start:performance.now(),time:reduce ? 1 : ms,from:{...camera},to:{...target,lon:camera.lon + turn}};
  }
  function updateScreen() {
    for (const [key,b] of buttonByRegion) b.setAttribute('aria-pressed', String(key === region));
    const motion = $('motion');
    motion.hidden = Boolean(data.regions[region]?.bounds);
    motion.textContent = auto ? '회전 일시정지' : '회전 시작';
    const selectedRegion = data.regions[region];
    $('map-label').textContent = selectedSite?.country ?? (selectedRegion?.bounds ? selectedRegion.name + ' 지역 지도' : '세계 지도');
    updateMapHelp();
    updateView();
  }
  function updateMapHelp() {
    const help = $('map-help');
    if (matchMedia('(pointer: coarse)').matches) {
      help.textContent = '두 손가락으로 확대·축소';
      return;
    }
    const text = region==='KR' && visibleSiteGroups.has('yongsan') && camera.scale<domesticSiteDetailZoom
      ? '확대하면 용산그룹 전체 거점 표시'
      : selectedSite || data.regions[region]?.bounds
        ? '드래그로 지역 이동 · 축소하면 세계 보기'
        : '지역 위에서 휠을 올려 상세 보기';
    if (help.textContent!==text) help.textContent = text;
  }
  function bySector(records,id) {
    return records.filter(row=>row.category===id || row.categories?.includes(id));
  }
  function visibleSectors() {
    return sector ? [[sector,sectors[sector]]] : Object.entries(sectors);
  }
  function changeSector(id) {
    sector = id;
    selectedMetric = null;
    currentEvent = null;
    needsPaint = true;
    updateView();
  }
  function scopeFor(id) {
    const location = data.regions[id];
    if (!location) return {metrics:report.metrics,news:report.news,policies:report.policies,analysis:report.supplements,schedule:report.calendar};
    return {
      metrics:report.metrics.filter(item=>location.metricIds.has(item.id)),
      news:report.news.filter(item=>location.eventIds.has(item.id)),
      policies:report.policies.filter(item=>location.eventIds.has(item.id)),
      analysis:report.supplements.filter(item=>location.supplementIds.has(item.id)),
      schedule:report.calendar.filter(item=>location.calendarEvents.has(item.event)),
    };
  }
  function drawGuide() {
    const search = $('place-search');
    const isMap = view === "map";
    $('guide-title').textContent = isMap ? "지역·도시 탐색" : "지역 탐색";
    $('place-search-label').textContent = isMap ? "지역·도시 검색" : "지역 검색";
    search.placeholder = isMap ? "국가·도시·사업장" : "중국, 미국, 인도 등";
    const query = search.value.toLocaleLowerCase().trim();
    const matches = text => text.toLocaleLowerCase().includes(query);
    const container = $('guide-list');
    const focusedRegion = container.contains(document.activeElement) && document.activeElement.dataset.guideRegion;
    const offset = container.scrollTop;
    const shownRegion = isMap ? (region ?? "") : reportRegion;
    $('guide-world').setAttribute('aria-pressed',String(!shownRegion));
    container.replaceChildren();
    for (const [heading,groupKeys] of [["중점 시장",priorityRegions],["그 외 지역",keys.filter(key=>!priorityRegions.includes(key))]]) {
      const list = element('div','guide-markets');
      for (const key of groupKeys) {
        const country = data.regions[key];
        const countryMatches = matches(country.name);
        const cities = country.events.filter(issue=>issue.point && (countryMatches || matches(issue.city+' '+issue.headline)));
        if (!countryMatches && !cities.length) continue;
        const group = element('div','guide-group');
        const countryButton = button('',country.name,()=>selectRegion(key));
        countryButton.dataset.guideRegion = key;
        countryButton.setAttribute('aria-pressed',String(shownRegion===key));
        group.append(countryButton);
        if (isMap) {
          for (const issue of cities) {
            const city = button('city',issue.city,()=>selectMapRegion(key,issue.id));
            city.title = issue.headline;
            city.setAttribute('aria-pressed',String(currentEvent===issue.id));
            group.append(city);
          }
        }
        list.append(group);
      }
      if (!list.childElementCount) continue;
      const section = element('section','guide-section');
      section.append(element('h3','',heading),list);
      container.append(section);
    }
    if (isMap && query) {
      for (const group of visibleSiteGroups) {
        const sites = data.sites.filter(site=>site.group===group && matches([
          site.title,site.label,site.country,site.place,site.operator,site.address,siteNames[group],
        ].join(" ")));
        if (!sites.length) continue;
        const section = element('section','guide-section');
        section.append(element('h3','',siteNames[group]),siteList(sites));
        container.append(section);
      }
    }
    if (!container.childElementCount) container.append(element('p','','검색 결과가 없습니다.'));
    if (focusedRegion) container.querySelector(`[data-guide-region="${focusedRegion}"]`)?.focus({preventScroll:true});
    container.scrollTop = offset;
  }
  function recordSources(record) {
    return [record.source,...(record.sources??[])].filter(s=>s?.url && /^https?:\/\//i.test(s.url));
  }
  function appendSources(container, records, compact = false) {
    const sources = new Map();
    for (const record of records) for (const s of recordSources(record)) if (!sources.has(s.url)) sources.set(s.url,s);
    if (!sources.size) return;
    const links = [...sources.values()].map(sourceLink);
    const list = element('div',compact ? 'card-sources' : 'source-list');
    if (compact) {
      const [lead,...others] = links;
      lead.title = lead.textContent;
      list.append(lead);
      if (others.length) {
        const extra = element('div','source-list');
        extra.append(...others);
        extra.hidden = true;
        const toggle = button('source-toggle',`출처 +${others.length}`,()=>{
          extra.hidden = !extra.hidden;
          toggle.setAttribute('aria-expanded',String(!extra.hidden));
          toggle.textContent = extra.hidden ? `출처 +${others.length}` : '출처 접기';
        });
        toggle.setAttribute('aria-expanded','false');
        list.append(toggle,extra);
      }
    } else {
      list.append(...links);
    }
    container.append(list);
  }
  function appendPairs(container, pairs) {
    for (const [label,value] of pairs) {
      if (!value || !String(value).trim()) continue;
      const line = element('p');
      line.append(element('strong','',label+' '),document.createTextNode(value));
      container.append(line);
    }
  }
  function appendCheck(container, value, label = "점검", checkedAt) {
    if (!value && !checkedAt) return;
    const box = element('div','review-check');
    if (value) box.append(element('strong','',label),element('span','review-text',value));
    if (checkedAt) {
      const date = element('time','review-date','확인일 '+checkedAt);
      date.dateTime = checkedAt;
      box.append(date);
    }
    container.append(box);
  }
  function createRow(title, columns, record, pairs, configure) {
    const row = element('details','view-row'+(columns.length===1?' text-row':''));
    const summary = element('summary');
    summary.append(element('b','',title));
    for (const [tag,value] of columns) summary.append(element(tag,'',value));
    const detail = element('div','row-detail');
    if (configure) configure(detail);
    appendPairs(detail,pairs);
    appendSources(detail,[record]);
    row.append(summary,detail);
    return row;
  }
  function monthLabel(value) {
    const month = observationMonth(value);
    return month ? `${month.slice(0,4)}년 ${Number(month.slice(5))}월` : (value || "실적월 별도 표기 없음");
  }
  function renderMetricHistory(detail, metric) {
    detail.append(element("h4","history-heading","월별 변화"));
    const series = monthlySeries(metric,previousReports);
    if (series.length) {
      const min = Math.min(0,...series.map(point=>point.value));
      const max = Math.max(0,...series.map(point=>point.value));
      const range = max-min || 1;
      const chart = element("div","history-chart");
      chart.style.setProperty("--zero",`${-min/range*100}%`);
      chart.style.setProperty("--max-cols",series.length);
      for (const [index,point] of series.entries()) {
        const row = element("div","history-point");
        const track = element("div","history-track");
        const bar = element("span",`history-bar${index===series.length-1?" current":""}`);
        bar.style.insetBlockEnd=`${(Math.min(0,point.value)-min)/range*100}%`;
        bar.style.blockSize=`${Math.abs(point.value)/range*100}%`;
        track.setAttribute("aria-hidden","true");
        track.append(bar);
        row.append(element("strong","",point.display),track,element("small","",monthLabel(point.month)));
        chart.append(row);
      }
      detail.append(chart,element("p","history-note",metric.history?.change??metric.deltaText));
      appendSources(detail,series);
    } else {
      detail.append(element("p","history-note","같은 기준의 월별 수치가 이어지는 경우 차트를 표시합니다."));
    }

    if (historyLoading || missingArchives.length) {
      const message = historyLoading ? "과거 보고서 불러오는 중" : `${missingArchives.map(monthLabel).join("·")} 자료 연결 실패`;
      detail.append(element("p","history-note",message));
    }
    const observed = recordedValues(metric,[...previousReports,report]);
    if (!observed.length) return;
    const previous = element("details","record-history");
    previous.append(element("summary","","월별 보고서 수록값 · 실적 기준·출처"));
    const list = element("div","record-list");
    for (const row of observed) {
      const entry = element("div","record");
      entry.append(
        element("b","",monthLabel(row.reportMonth)+"호"),
        element("strong","",row.valueText),
        element("small","",row.period ? "실적 기준 "+row.period : "실적 기준은 집계 설명 참조")
      );
      appendPairs(entry,[["집계",row.basis],["발표",row.published]]);
      appendSources(entry,[row]);
      list.append(entry);
    }
    previous.append(list);
    detail.append(previous);
  }
  function configureMetric(detail, metric) {
    renderMetricHistory(detail,metric);
    if (metric.benchmarkModels?.length) modelTable(detail,metric.benchmarkModels);
  }
  function showMetric(metric) {
    view = 'metrics';
    selectedMetric = metric.id;
    sector = metric.category;
    if (reportRegion && !data.regions[reportRegion].metricIds.has(metric.id)) reportRegion="";
    updateView();
    $('view-body').querySelector("details[open] summary")?.focus();
  }
  function showSector(sector) {
    view = "metrics";
    reportRegion = "";
    selectedMetric = null;
    changeSector(sector);
    $('view-heading').focus();
  }
  function addGroup(container, title, rows) {
    if (!rows.length) return;
    const group = element('section','view-group');
    group.append(element('h3','',title),...rows);
    container.append(group);
  }
  function addSectorBreakdown(container, name, groups) {
    const block = element("section","sector-breakdown");
    block.append(element("h3","sector-title",name));
    for (const [label,type,rows] of groups) {
      if (!rows.length) continue;
      const sub = element("section","sector-subsection");
      sub.append(element("h4","section-type "+type,label));
      if (type === "analysis" || type === "calendar") {
        const cards = element("div","outlook-grid");
        cards.append(...rows);
        sub.append(cards);
      } else {
        sub.append(...rows);
      }
      block.append(sub);
    }
    if (block.childElementCount>1) container.append(block);
  }
  function modelTable(detail, models) {
    const table = element('table','models');
    const hasCosts = models.some(model=>model.costPerTaskUsd !== undefined);
    const first = element('tr');
    for (const name of ['모델','설정','성능 점수',...(hasCosts?['비용(달러/과제)']:[])]) first.append(element('th','',name));
    const headers = element('thead');
    headers.append(first);
    const body = element('tbody');
    for (const model of models) {
      const row = element('tr');
      const values = [model.model,model.effort,model.score,...(hasCosts?[model.costPerTaskUsd]:[])];
      for (const value of values) row.append(element('td','',value==null?'—':String(value)));
      body.append(row);
    }
    table.append(headers,body);
    detail.append(table);
  }
  function metricRow(m) {
    const row = createRow(m.title,[['strong',m.valueText],['small',m.period]],m,[
      ['비교',m.deltaText],['집계 기준',m.basis],['발표일',m.published],['작성 기준일',m.asOf],
      ['의미',m.meaning],['파급',m.impact],['참고',m.displayNote],
    ],detail=>configureMetric(detail,m));
    row.dataset.metric = m.id;
    return row;
  }
  function outlookCard(item) {
    const card = element('article','outlook-card');
    card.append(element('h5','',item.title));
    const points = (item.points ?? []).flatMap(point=>point.trim().split(/(?<=\.)\s+/));
    const last = points.at(-1);
    const check = points.length>1 && /검토|확인|추적|대조|점검|비교|구분|분리/.test(last) ? points.pop() : undefined;
    for (const text of points) card.append(element('p','',text));
    appendSources(card,[item],true);
    const ids = item.metricIds ?? (item.metricId ? [item.metricId] : []);
    for (const id of ids) {
      const metric = report.metrics.find(m=>m.id===id);
      if (!metric) continue;
      card.append(button("jump-metric",`${metric.title} · ${metric.valueText} · ${metric.period}`,()=>showMetric(metric)));
    }
    appendCheck(card,check);
    return card;
  }
  function calendarCard(item) {
    const card = element('article','outlook-card calendar-card');
    card.append(element('small','calendar-status', [item.date,item.stage].filter(Boolean).join(' · ')),element('h5','',item.event));
    appendSources(card,[item],true);
    appendCheck(card,item.watch,'확인 사항',item.checkedAt);
    return card;
  }
  function renderReport() {
    const content = $('view-body');
    const {metrics,news,policies,analysis,schedule} = scopeFor(reportRegion);
    const active = visibleSectors();
    const place = data.regions[reportRegion]?.name ?? "세계";
    $('view-scope').textContent = [place,sector?sectors[sector]:"전체 산업분야","2026년 11월호"].join(" · ");
    $('report-view').classList.toggle('outlook-view',view==='outlook');
    content.replaceChildren();
    if (view==='metrics') {
      const featured = featuredMetrics(reportRegion,metrics);
      const leadMetric = featured.find(metric=>metric.id===selectedMetric) ?? featured[0];
      if (leadMetric) {
        const open = metricRow(leadMetric);
        open.open = true;
        open.classList.add('lead-metric-row');
        addGroup(content,"대표지표",[open]);
      }
      const brief = !reportRegion && report.sectorBriefs?.[sector];
      if (brief) {
        const lead = element("div","sector-judgment");
        lead.append(element("h3","",brief.judgment));
        appendPairs(lead,[["근거",brief.evidence],["추적",brief.watch]]);
        content.append(lead);
      }
      for (const [id,name] of active) {
        const group = bySector(metrics,id).filter(m=>m.id!==leadMetric?.id);
        const leadOrder = report.sectorBriefs?.[id]?.leadMetrics ?? [];
        const prioritized = [...leadOrder.flatMap(key=>group.filter(item=>item.id===key)),...group.filter(item=>!leadOrder.includes(item.id))];
        addGroup(content,name,prioritized.map(metricRow));
      }
    }
    if (view==='issues') {
      function row(item, index) {
        const locations = keys.filter(key=>data.regions[key].eventIds.has(item.id)).map(key=>data.regions[key].name);
        const entry = createRow(item.headline,[['small',[item.eventDate?.slice(5).replace('-','.'),item.stage].filter(Boolean).join(' · ')]],item,[
          ['관련 지역',locations.join(' · ')],['내용',item.content??item.facts?.join(' ')],['해석',item.analysis],['발표일',item.published]
        ]);
        appendCheck(entry.querySelector('.row-detail'),item.track);
        entry.open = index===0;
        return entry;
      }
      for (const [id,name] of active) {
        addSectorBreakdown(content,name,[
          ["뉴스·현안","news",issueKind==="policy"?[]:bySector(news,id).map(row)],
          ["정책·제도","policy",issueKind==="news"?[]:bySector(policies,id).map(row)],
        ]);
      }
    }
    if (view==='outlook') {
      for (const [id,name] of active) {
        addSectorBreakdown(content,name,[
          ["심화 분석·사업기회","analysis",bySector(analysis,id).map(outlookCard)],
          ["다음 달 주요 일정","calendar",bySector(schedule,id).map(calendarCard)],
        ]);
      }
    }
    if (view==='sources') {
      for (const [id,name] of active) {
        const group = element("div","sector-sources");
        appendSources(group,bySector([...metrics,...news,...policies,...analysis,...schedule],id));
        if (group.childElementCount) addGroup(content,name,[group]);
      }
    }
    if (!content.childElementCount) content.append(element('p','source-intro','선택한 지역과 산업분야에 해당하는 항목이 없습니다.'));
  }
  function updateView() {
    const isMap = view==='map';
    $('map-shell').hidden = !isMap;
    $('map-detail').hidden = !isMap;
    $('sector-overview').hidden = !isMap || !$('sector-cards').childElementCount;
    $('report-view').hidden = isMap;
    for (const b of $('top-menu').children) b.setAttribute('aria-pressed',String(b.dataset.view===view));
    for (const b of $('sector-nav').children) b.setAttribute('aria-pressed',String(b.dataset.sector===sector));
    $('issue-filters').hidden = view!=="issues";
    for (const b of $('issue-filters').children) b.setAttribute('aria-pressed',String(b.dataset.kind===issueKind));
    drawKpis();
    drawGuide();
    if (isMap) drawPanel();
    if (!isMap) {
      $('view-heading').textContent = views[view];
      $('view-region').value = reportRegion;
      renderReport();
    }
  }
  function featuredMetrics(regionKey, available = scopeFor(regionKey).metrics) {
    const location = data.regions[regionKey];
    const ids = sector ? (report.sectorBriefs?.[sector]?.leadMetrics??[]) : (location?.featureIds??featureMetrics);
    const scoped = sector ? bySector(available,sector) : available;
    const items = ids.flatMap(id=>scoped.filter(item=>item.id===id));
    return [...items,...scoped.filter(item=>!ids.includes(item.id))];
  }
  function metricDisplay(metric, regionKey) {
    const countryRate = metric.id==="provided-m-4-6" && regionKey;
    const usRate = countryRate && regionKey==="US" ? metric.valueText.match(/미국\s+([^·]+)/)?.[1]?.trim() : null;
    const krRate = countryRate && regionKey==="KR" ? metric.valueText.match(/한국\s+([^·]+)/)?.[1]?.trim() : null;
    const name = usRate ? "미 연준 정책금리" : krRate ? "한국은행 기준금리" : metric.title;
    const current = usRate ?? krRate ?? metric.valueText;
    const context = countryRate ? "11월 말 정책금리" : [metric.period,metric.deltaText].filter(Boolean).join(" · ");
    const sources = recordSources(metric);
    const source = (usRate && sources.find(item=>item.url.startsWith("https://www.federalreserve.gov/newsevents/pressreleases/"))) || sources[0];
    return {name,current,context,source};
  }
  function drawKpis() {
    const regionKey = view==="map" ? region : reportRegion;
    const cells = featuredMetrics(regionKey).slice(0,4).map(metric => {
      const {name,current,context,source} = metricDisplay(metric,regionKey);
      const el = button("kpi","",()=>showMetric(metric));
      el.setAttribute("aria-label", `${name} ${current} · 월별 변화 보기`);
      el.title = [name,current,context].filter(Boolean).join(" · ");
      const displayValue = metric.id==="provided-m-4-5" ? current.replace("소매판매 ","소매 ").replace("설비투자 ","설비 ") : current;
      const valueStyle = current.includes(" · ") ? "kpi-value compound" : "kpi-value";
      el.append(element("span","kpi-label",name),element("strong",valueStyle,displayValue),element("small","",context));
      const cell = element("div","kpi-cell");
      cell.append(el);
      if (source) {
        const link = sourceLink(source);
        link.classList.add("kpi-source");
        link.title = link.textContent;
        cell.append(link);
      }
      return cell;
    });
    const kpis = $('kpis');
    kpis.style.setProperty("--kpi-columns", String(cells.length));
    kpis.hidden = !cells.length;
    kpis.replaceChildren(...cells);
  }
  function appendMapMetric(content) {
    const [metric] = featuredMetrics(region);
    if (!metric) return;
    const {name,current,context,source} = metricDisplay(metric,region);
    const card = element('article','map-lead-metric');
    const headline = element('div','map-lead-heading');
    headline.append(element('h3','',name),element('strong','',current));
    card.append(element('p','eyebrow','대표지표'),headline,element('p','map-lead-context',context));
    if (metric.meaning || metric.basis) card.append(element('p','map-lead-description',metric.meaning ?? metric.basis));
    const links = element('div','map-lead-links');
    if (source) links.append(sourceLink(source));
    links.append(button('metric-history-link','월별 변화 보기',()=>showMetric(metric)));
    card.append(links);
    content.append(card);
  }
  function siteList(sites) {
    const list = element('div','panel-list');
    for (const site of sites) {
      const entry = button('event site-entry','',()=>selectMapSite(site));
      entry.append(facilityIcon(site),element('b','',site.title),element('small','',site.country+' · '+site.place));
      entry.setAttribute('aria-pressed',String(site===selectedSite));
      list.append(entry);
    }
    return list;
  }
  function appendSiteLists(content) {
    for (const [group,name] of Object.entries(siteNames)) {
      if (!visibleSiteGroups.has(group)) continue;
      const sites = data.sites.filter(site=>site.group===group && (!region || site.region===region));
      if (!sites.length) continue;
      const list = element('details','map-sector site-list '+group+'-list');
      const summary = element('summary');
      summary.append(element('strong','',name),element('small','',sites.length+'곳'));
      list.append(summary);
      if (group==='yongsan') {
        for (const operator of new Set(sites.map(site=>site.operator))) {
          const locations = sites.filter(site=>site.operator===operator);
          const operatorHeading = element('h4','site-operator');
          operatorHeading.append(element('span','',operator),element('small','',locations.length+'곳'));
          list.append(operatorHeading,siteList(locations));
        }
      } else {
        list.append(siteList(sites));
      }
      content.append(list);
    }
  }
  function drawPanel() {
    const content = $('panel-content');
    const title = $('panel-title');
    const summary = $('panel-summary');
    const kicker = $('panel-kicker');
    const back = $('panel-back');
    back.hidden = !region && !selectedSite;
    back.textContent = region && selectedSite ? '지역 동향으로 돌아가기' : '세계로 돌아가기';
    content.replaceChildren();
    if (selectedSite) {
      const site = selectedSite;
      kicker.textContent = site.kind;
      title.textContent = site.title;
      summary.textContent = site.country+' · '+site.place;
      const details = element('div','site-facts');
      appendPairs(details,[['운영',site.operator],['주소',site.address],['지도 기준',site.precision ?? '도시·산업단지 단위 위치']]);
      appendSources(details,[site]);
      if (site.address) {
        const map = element('a','site-address-link','주소 지도에서 보기');
        const query = encodeURIComponent(site.mapQuery ?? site.address);
        map.href = site.region==='KR'
          ? 'https://map.naver.com/p/search/'+query
          : 'https://www.google.com/maps/search/?api=1&query='+query;
        map.target = '_blank';
        map.rel = 'noopener noreferrer';
        details.append(map);
      }
      content.append(details);
      if (site.region) {
        const reports = button('panel-jump','이 지역 자동차 뉴스·정책 보기',()=>{
          view = 'issues';
          reportRegion = site.region;
          issueKind = 'all';
          changeSector('mobility');
          $('view-heading').focus();
        });
        content.append(reports);
      }
      appendSiteLists(content);
      return;
    }
    appendMapMetric(content);
    appendSiteLists(content);
    if (!region) {
      kicker.textContent = '지역 탐색';
      title.textContent = sector ? '11월 지역별 동향' : '11월 중점 시장';
      summary.textContent = sector ? sectors[sector]+' 관련 지역 이슈와 정책' : '중국·미국·인도의 시장 지표와 현지 이슈';
      const pertinent = sector ? keys.filter(key=>{
        const match=scopeFor(key);
        return bySector([...match.news,...match.policies,...match.metrics],sector).length;
      }) : priorityRegions;
      const list = element('div','panel-list');
      for (const key of pertinent) {
        const b = button('region-card','',()=>selectMapRegion(key));
        const place = data.regions[key];
        b.append(element('b','',place.name));
        const scoped = scopeFor(key);
        const candidates = sector ? bySector(scoped.metrics,sector) : scoped.metrics;
        const metric = place.featureIds.map(id=>candidates.find(item=>item.id===id)).find(Boolean) ?? candidates[0];
        if (metric) {
          const line = element('span','market-figure');
          line.append(element('span','',metric.title),element('strong','',metric.valueText));
          b.append(line);
        }
        const localIssue = sector && bySector([...scoped.news,...scoped.policies],sector)
          .sort((a,b)=>(b.eventDate??"").localeCompare(a.eventDate??""))[0];
        b.append(element('small','',localIssue?.headline ?? place.lead));
        list.append(b);
      }
      content.append(list);
      return;
    }
    const country = data.regions[region];
    kicker.textContent = country.lead;
    title.textContent = country.name + ' 산업 동향';
    summary.textContent = sector ? sectors[sector] : '2026년 11월 · 산업별 뉴스와 정책';
    const countryKey = region;
    for (const [id,name] of visibleSectors()) {
      const events = bySector(country.events,id);
      if (!events.length) continue;
      const group = element("details","map-sector");
      const hasSelection = events.some(event=>event.id===currentEvent);
      group.open = Boolean(sector) || hasSelection || (!currentEvent && id==="mobility" && priorityRegions.includes(countryKey));
      const heading = element("summary");
      const kinds = [...new Set(events.map(event=>event.type))].sort();
      heading.append(element("strong","",name),element("small","",kinds.map(kind=>kindNames[kind]).join(" / ")));
      group.append(heading);
      for (const type of ["news","policy"]) {
        const rows = events.filter(e=>e.type===type);
        if (!rows.length) continue;
        const list = element("div","panel-list");
        list.append(element("h4","section-type "+type,kindNames[type]));
        for (const event of rows) {
          const b = button("event","",()=>selectMapRegion(countryKey,event.id));
          b.setAttribute("aria-pressed",String(currentEvent===event.id));
          b.append(element("small","",[event.date.slice(5).replace("-","."),event.stage].filter(Boolean).join(" · ")),element("b","",event.headline));
          list.append(b);
          if (currentEvent===event.id) list.append(eventDetail(event));
        }
        group.append(list);
      }
      content.append(group);
    }
    if (!content.querySelector('.map-sector:not(.site-list)')) content.append(element("p","source-intro","이 범위의 11월 뉴스·정책 수록 없음"));
    const open = button("panel-jump","이 지역의 뉴스·정책 전체 보기",()=>{
      view = "issues";
      reportRegion = countryKey;
      issueKind = "all";
      updateView();
      $('view-heading').focus();
    });
    content.append(open);
  }
  function eventDetail(event) {
    const detail = element("div","issue-detail");
    if (event.city) detail.append(element("p","eyebrow",event.city));
    appendPairs(detail,[["내용",event.fact],["파급",event.analysis],["추적",event.track]]);
    appendSources(detail,[event]);
    return detail;
  }
  $('load-status').hidden = true;
  $('asof').dateTime = report.asOf??report.cutoff;
  $('asof').textContent = $('asof').dateTime.replaceAll('-','.');
  $('month-judgment').textContent = report.headline;
  $('monthly-headline').hidden = !report.headline;
  $('view-heading').tabIndex = -1;
  for (const [id,name] of Object.entries(sectors)) {
    const brief = report.sectorBriefs?.[id];
    if (!brief) continue;
    const card = element("article","sector-card");
    card.append(element("h3","",name),element("p","",brief.judgment));
    const link = button("jump-metric","지표 보기",()=>showSector(id));
    link.setAttribute("aria-label",name+" 지표 보기");
    card.append(link);
    $('sector-cards').append(card);
  }
  for (const [id,label] of Object.entries(views)) {
    const b = button('',label,()=>{
      if (id==="map" && region!==(reportRegion||null)) {
        selectMapRegion(reportRegion||null);
      } else {
        view=id;
        updateView();
      }
    });
    b.dataset.view = id;
    $('top-menu').append(b);
  }
  for (const [id,label] of [["","전체 분야"],...Object.entries(sectors)]) {
    const b = button("",label,()=>changeSector(id));
    b.dataset.sector = id;
    $('sector-nav').append(b);
  }
  $('sector-nav').hidden=false;
  for (const [id,label] of Object.entries(kindNames)) {
    const b = button("",label,()=>{issueKind=id;updateView();});
    b.dataset.kind=id;
    $('issue-filters').append(b);
  }
  for (const [id,label] of [["","세계 (전체 지역)"],...keys.map(key=>[key,data.regions[key].name])]) {
    const option = element('option','',label);
    option.value = id;
    $('view-region').append(option);
  }
  $('view-region').addEventListener('change',event=>selectRegion(event.target.value));
  $('guide-world').addEventListener('click',()=>{
    $('place-search').value = "";
    $('guide-list').scrollTop = 0;
    selectRegion("");
  });
  $('place-search').addEventListener('input',()=>{
    $('guide-list').scrollTop=0;
    drawGuide();
  });
  for (const key of [null,...quickRegions]) {
    const b = button('',key ? data.regions[key].name : '세계',()=>selectMapRegion(key));
    buttonByRegion.set(key,b);
    $('regions').append(b);
  }
  for (const key of keys) {
    if (quickRegions.includes(key)) {
      const b = button(priorityRegions.includes(key)?'pin market-pin':'pin',data.regions[key].name,()=>selectMapRegion(key));
      b.dataset.region = key;
      flags.set(key,b);
      $('pins').append(b);
    }
    for (const issue of data.regions[key].events.filter(x=>x.point)) {
      const pin = button('pin',issue.city,()=>selectMapRegion(key,issue.id));
      pin.dataset.region = key;
      pin.setAttribute('aria-label', issue.city+' · '+issue.headline);
      eventsPins.set(issue.id,{pin,key,issue});
      $('pins').append(pin);
    }
  }
  for (const site of data.sites) {
    const pin = button('pin site-pin '+facilityClass(site),'',()=>selectMapSite(site));
    pin.setAttribute('aria-label',siteNames[site.group]+' · '+site.title);
    pin.title = site.title;
    const label = element('span','site-pin-label',site.label);
    label.setAttribute('aria-hidden','true');
    pin.append(facilityIcon(site),label);
    if (site.region) pin.dataset.region = site.region;
    pin.hidden = true;
    sitePins.set(site,{pin,label});
    $('pins').append(pin);
  }
  for (const toggle of document.querySelectorAll('[data-site-group]')) {
    const group = toggle.dataset.siteGroup;
    toggle.addEventListener('click',()=>{
      if (visibleSiteGroups.delete(group)) {
        if (selectedSite?.group===group) selectedSite = null;
      } else {
        visibleSiteGroups.add(group);
      }
      toggle.setAttribute('aria-pressed',String(visibleSiteGroups.has(group)));
      needsPaint = true;
      updateScreen();
    });
  }
  $('guide-toggle').addEventListener('click', event => {
    const toggle = event.currentTarget;
    toggle.setAttribute('aria-expanded',String(toggle.getAttribute('aria-expanded') === 'false'));
  });
  $('motion').addEventListener('click',() => {auto = !auto;updateScreen();});
  function updateMapFocus(scale, candidate) {
    if (scale <= worldZoom) {
      if (selectedSite || data.regions[region]?.bounds) focusMapRegion(null);
      return;
    }
    if (scale >= regionZoom && candidate && candidate !== region) focusMapRegion(candidate);
  }
  function zoomMap(factor, pointer, preferredRegion) {
    const target = pointer ? camera : flight?.to ?? camera;
    const scale = Math.min(maxZoom,Math.max(.72,target.scale * factor));
    if (scale === target.scale) return;
    if (!pointer) {
      beginFlight({...target,scale},230);
      updateMapFocus(scale,regionAt([target.lon,target.lat]));
      return;
    }
    const projection = globeProjection(camera,width,height);
    const anchor = projection.unproject(...pointer);
    const next = {...camera,scale};
    camera = anchor ? centerOnAnchor(next,width,height,anchor,...pointer) : next;
    flight = null;
    needsPaint = true;
    const candidate = preferredRegion ?? (anchor && regionAt(anchor)) ?? regionAt([camera.lon,camera.lat]);
    updateMapFocus(scale,candidate);
  }
  $('zoom-in').addEventListener('click',()=>zoomMap(1.28));
  $('zoom-out').addEventListener('click',()=>zoomMap(1 / 1.28));
  $('map-reset').addEventListener('click',()=>selectMapRegion(null));
  $('panel-back').addEventListener('click',()=>{
    if (selectedSite && region) focusMapRegion(region);
    else selectMapRegion(null);
    $('panel-title').focus({preventScroll:true});
  });
  $('map-shell').addEventListener('wheel',event=>{
    if (event.ctrlKey || event.metaKey || !event.deltaY) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : 1;
    const delta = Math.max(-160,Math.min(160,event.deltaY * unit));
    const bounds = canvas.getBoundingClientRect();
    const pointer = [event.clientX - bounds.left,event.clientY - bounds.top];
    zoomMap(Math.exp(-delta * .002),pointer,event.target.closest('.pin')?.dataset.region);
  },{passive:false});
  const resize = new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    density = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    needsPaint = true;
  });
  resize.observe(canvas);
  function beginDrag(pointerId, x, y) {
    const anchor = globeProjection(camera,width,height).unproject(x,y);
    drag = {x,y,anchor,pointerId};
  }
  function pinchGeometry() {
    const [a,b] = touches.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }
  function canvasPoint(event) {
    const bounds = canvas.getBoundingClientRect();
    return {x:event.clientX - bounds.left,y:event.clientY - bounds.top};
  }
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (event.pointerType !== 'touch' && !event.isPrimary)) return;
    if (touches.size >= 2) return;
    const point = canvasPoint(event);
    if (event.pointerType === 'touch') touches.set(event.pointerId,point);
    if (touches.size === 2) {
      const {x,y,distance} = pinchGeometry();
      const anchor = globeProjection(camera,width,height).unproject(x,y);
      pinch = {anchor,distance,scale:camera.scale};
      drag = null;
    } else {
      beginDrag(event.pointerId,point.x,point.y);
    }
    auto = false;
    flight = null;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
    $('motion').textContent = '회전 시작';
  });
  canvas.addEventListener('pointermove', event => {
    const {x,y} = canvasPoint(event);
    if (touches.has(event.pointerId)) touches.set(event.pointerId,{x,y});
    if (pinch && touches.has(event.pointerId)) {
      const center = pinchGeometry();
      const scale = Math.min(maxZoom,Math.max(.72,pinch.scale * center.distance / pinch.distance));
      const next = {...camera,scale};
      camera = pinch.anchor ? centerOnAnchor(next,width,height,pinch.anchor,center.x,center.y) : next;
      needsPaint = true;
      updateMapFocus(scale,(pinch.anchor && regionAt(pinch.anchor)) ?? regionAt([camera.lon,camera.lat]));
      return;
    }
    if (drag?.pointerId !== event.pointerId) return;
    const next = drag.anchor && centerOnAnchor(camera,width,height,drag.anchor,x,y);
    if (next && next !== camera) {
      camera = next;
    } else {
      const degreesPerPixel = 180 / (Math.PI * globeProjection(camera,width,height).radius);
      camera.lon = wrapLongitude(camera.lon - (x - drag.x) * degreesPerPixel);
      camera.lat = limitLatitude(camera.lat + (y - drag.y) * degreesPerPixel);
      drag.anchor = globeProjection(camera,width,height).unproject(x,y);
    }
    drag.x = x;
    drag.y = y;
    needsPaint = true;
    updateMapFocus(camera.scale,regionAt([camera.lon,camera.lat]));
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(type, event => {
      const endedTouch = touches.delete(event.pointerId);
      if (endedTouch && pinch) {
        pinch = null;
        const [[id, point]] = touches;
        beginDrag(id,point.x,point.y);
        return;
      }
      if (drag?.pointerId !== event.pointerId) return;
      drag = null;
      canvas.classList.remove('dragging');
    });
  }
  function nextFrame(now) {
    const dt = Math.min(now-last,48);
    last = now;
    if (flight) {
      const progress = Math.min(1,(now-flight.start)/flight.time);
      const eased = progress < .5 ? 4 * progress ** 3 : 1 - (-2*progress+2) ** 3/2;
      for (const key of ['lon','lat']) camera[key]=flight.from[key]+(flight.to[key]-flight.from[key])*eased;
      camera.scale = flight.from.scale * (flight.to.scale / flight.from.scale) ** eased;
      needsPaint = true;
      if (progress===1) {
        flight=null;
        camera.lon=wrapLongitude(camera.lon);
      }
    } else if (camera.scale <= worldZoom && !drag && !pinch && auto && view === 'map') {
      camera.lon = wrapLongitude(camera.lon + .0015 * dt);
      needsPaint = true;
    }
    if (needsPaint && width && height) {paint();needsPaint=false;}
    requestAnimationFrame(nextFrame);
  }
  function paint() {
    const {x:middleX,y:middleY,radius,project} = globeProjection(camera,width,height);
    ctx.setTransform(density,0,0,density,0,0);
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.beginPath();
    ctx.arc(middleX,middleY,radius,0,Math.PI * 2);
    const ocean = ctx.createRadialGradient(middleX-radius*.35,middleY-radius*.42,radius*.13,middleX,middleY,radius);
    ocean.addColorStop(0,'#e5eff3');
    ocean.addColorStop(.75,'#d2dfe6');
    ocean.addColorStop(1,'#b9cbd7');
    ctx.shadowColor='#7fa6bf5c';
    ctx.shadowBlur=25;
    ctx.fillStyle=ocean;
    ctx.fill();
    ctx.shadowBlur=0;
    ctx.strokeStyle='#a9becb';
    ctx.lineWidth=.75;
    ctx.stroke();
    ctx.clip();

    if (camera.scale < regionZoom) {
      for (let lat=-60;lat<=60;lat+=20) {
        ctx.beginPath();
        let drawing=false;
        for (let lon=-180;lon<=180;lon+=3) {
          const [x,y,depth]=project(lon,lat);
          if (depth<0) {
            drawing=false;
            continue;
          }
          if (drawing) ctx.lineTo(x,y);
          else ctx.moveTo(x,y);
          drawing=true;
        }
        ctx.strokeStyle='#96b0bf38';
        ctx.lineWidth=.55;
        ctx.stroke();
      }
    }

    const selected = data.regions[region]?.countries ?? [];
    function drawLand(features, states) {
      for (const [code,polygons] of features) {
        ctx.beginPath();
        for (const polygon of polygons) for (const ring of polygon) {
          const points=ring.map(([lon,lat])=>project(lon,lat));
          const hidden=points.findIndex(point=>point[2]<0);
          let drawing=false;
          for (let i=0;i<=points.length;i++) {
            const [x,y,depth]=points[((hidden<0?0:hidden)+i)%points.length];
            if (depth<0) {
              if (drawing) ctx.closePath();
              drawing=false;
              continue;
            }
            if (drawing) ctx.lineTo(x,y);
            else ctx.moveTo(x,y);
            drawing=true;
          }
          if (drawing) ctx.closePath();
        }
        const highlighted = highlightedCountries.has(code);
        ctx.fillStyle=states?'#dbe5ee':selected.includes(code)?'#c4d7e7':highlighted?'#b9cce0':'#f3f2ec';
        ctx.strokeStyle=states?'#8fa6bc':highlighted?'#6f8fb0':'#aab8b2';
        ctx.lineWidth=camera.scale>=regionZoom?.85:.65;
        ctx.fill('evenodd');
        ctx.stroke();
      }
    }
    drawLand(world,false);
    drawLand(data.states,true);
    const visibleAdministration = data.administration.regions.filter(item=>camera.scale>=item.minZoom);
    ctx.strokeStyle = '#8fa6bc';
    ctx.lineWidth = .85;
    for (const item of visibleAdministration) {
      ctx.beginPath();
      for (const line of item.lines) {
        let visible = false;
        for (const point of line) {
          const [x,y,depth] = project(...point);
          if (depth<0) {
            visible = false;
            continue;
          }
          if (visible) ctx.lineTo(x,y);
          else ctx.moveTo(x,y);
          visible = true;
        }
      }
      ctx.stroke();
    }

    const occupied = [];
    function placePin(pin, x, y, visible) {
      pin.hidden = !visible;
      position(pin,x,y);
      if (!visible) return;
      occupied.push([x-10,y-13,x+pin.offsetWidth,y+13]);
    }
    for (const [key,pin] of flags) {
      const [x,y,depth]=project(...data.regions[key].bounds);
      placePin(pin,x,y,camera.scale<2.25 && depth>=.19 && pinFits(x,y));
    }
    const countryMarkerCount = occupied.length;
    const visibleSites = [];
    const overlaps = (box,other)=>box[0]<other[2] && box[2]>other[0] && box[1]<other[3] && box[3]>other[1];
    const siteFootprint = (x,y)=>[x-14,y-14,x+14,y+14];
    const detailedSites = camera.scale >= siteLabelZoom;
    if (region==='KR') updateMapHelp();
    const domesticOverview = camera.scale < domesticSiteDetailZoom;
    const orderedSites = selectedSite ? [selectedSite,...data.sites.filter(site=>site!==selectedSite)] : data.sites;
    for (const site of orderedSites) {
      const {pin,label} = sitePins.get(site);
      const [x,y,depth] = project(...site.point);
      const isSelected = site===selectedSite;
      const overview = domesticOverview && site.region==='KR' && site.group==='yongsan' && !isSelected;
      pin.setAttribute('aria-pressed',String(isSelected));
      if ((overview && !site.overviewLabel) || !visibleSiteGroups.has(site.group)
        || depth<.16 || x<=15 || x>=width-15 || y<=64 || y>=height-48) {
        pin.hidden = true;
        continue;
      }
      const text = overview ? site.overviewLabel : site.label;
      if (label.textContent!==text) label.textContent = text;
      const offsets = detailedSites ? siteMarkerOffsets : [siteMarkerOffsets[0]];
      const offset = offsets.find(([dx,dy])=>{
        const left = x+dx;
        const top = y+dy;
        return left>15 && left<width-15 && top>64 && top<height-48
          && !occupied.some(other=>overlaps(siteFootprint(left,top),other));
      });
      pin.hidden = !offset;
      if (!offset) continue;
      const [dx,dy] = offset;
      const left = x+dx;
      const top = y+dy;
      if (dx || dy) {
        ctx.beginPath();
        ctx.moveTo(x,y);
        ctx.lineTo(left,top);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = site.group==='yongsan' ? '#994e29' : '#526e89';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x,y,2.1,0,2*Math.PI);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
      }
      position(pin,left,top);
      occupied.push(siteFootprint(left,top));
      visibleSites.push({site,label,x:left,y:top});
    }
    for (const {site,label,x,y} of visibleSites) {
      if (!detailedSites) {
        label.classList.remove('shown');
        continue;
      }
      const labelWidth = label.offsetWidth;
      const labelHeight = label.offsetHeight;
      const left = x-labelWidth/2;
      const top = y-labelHeight/2;
      const positions = [];
      for (const gap of [16,44,72]) {
        for (const shift of [0,18,-18,36,-36,54,-54]) {
          positions.push([x+gap,top+shift],[x-gap-labelWidth,top+shift],
            [left+shift,y-gap-labelHeight],[left+shift,y+gap]);
        }
      }
      const box = positions.map(([px,py])=>[px,py,px+labelWidth,py+labelHeight]);
      const fit = box.find(bounds=>bounds[0]>8 && bounds[2]<width-8 && bounds[1]>64 && bounds[3]<height-35
        && !occupied.some(other=>overlaps(bounds,other)));
      label.classList.toggle('shown',Boolean(fit));
      label.style.setProperty('--label-left',((fit?.[0] ?? x+16)-x+13)+'px');
      label.style.setProperty('--label-top',((fit?.[1] ?? top)-y+13)+'px');
      if (!fit) continue;
      occupied.push(fit);
      const endX = Math.max(fit[0], Math.min(x,fit[2]));
      const endY = Math.max(fit[1], Math.min(y,fit[3]));
      if (Math.hypot(endX-x,endY-y)>23) {
        ctx.beginPath();
        ctx.moveTo(x,y);
        ctx.lineTo(endX,endY);
        ctx.lineWidth = .8;
        ctx.strokeStyle = site.group==='yongsan' ? '#994e29' : '#526e89';
        ctx.stroke();
      }
    }

    const factoryAreas = occupied.slice(countryMarkerCount);
    for (const [id,{pin,issue}] of eventsPins) {
      const [x,y,depth] = project(...issue.point);
      const isSelected = currentEvent===id;
      let visible = camera.scale>=regionZoom && (!sector || issue.category===sector) && depth>=.19 && pinFits(x,y);
      if (visible && factoryAreas.length && !isSelected) {
        pin.hidden = false;
        const box = [x-10,y-13,x-10+pin.offsetWidth,y+13];
        visible = !factoryAreas.some(area=>overlaps(box,area));
      }
      pin.setAttribute('aria-pressed',String(isSelected));
      placePin(pin,x,y,visible);
    }

    if (camera.scale >= regionZoom) drawMapLabels(project,occupied,visibleAdministration);
    ctx.restore();
  }

  function drawMapLabels(project, occupied, administration) {
    const {countries,states,cities} = data.labels;
    const sources = [
      ["city", camera.scale>=4.4 ? cities : []],
      ["state", camera.scale>=2.05 ? [...states,...administration.flatMap(item=>item.labels)] : []],
      ["country", camera.scale>=2.25 && camera.scale<4.4 ? countries : []],
    ];
    const fonts = {
      city:[600,12,'#192d40'],
      state:[690,12,'#425d76'],
      country:[720,14,'#294961'],
    };
    const fontFamily = '"Pretendard Variable", Pretendard, "Noto Sans KR", sans-serif';
    for (const [type, labels] of sources) {
      const [weight,size,color] = fonts[type];
      const city = type === "city";
      ctx.font = `${weight} ${size}px ${fontFamily}`;
      ctx.textAlign = city ? 'left' : 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#ffffffe8';
      ctx.fillStyle = color;

      for (const label of labels) {
        const name = label[0];
        const [lon,lat,rank] = city ? label.slice(1) : label.slice(2);
        if (city && rank>1 && camera.scale<7.5) continue;
        if (type==="country" && rank>4 && camera.scale<5) continue;
        const [x,y,depth] = project(lon,lat);
        if (depth<.18 || x<12 || x>width-12 || y<62 || y>height-48) continue;
        const textWidth = ctx.measureText(name).width;
        const textX = city ? x+6 : x;
        const left = city ? x-4 : x-textWidth*.5-4;
        const box = [left,y-size*.65,textX+(city?textWidth:textWidth*.5)+4,y+size*.65];
        if (left<8 || box[2]>width-8 || occupied.some(other=>
          box[0]<other[2] && box[2]>other[0] && box[1]<other[3] && box[3]>other[1]
        )) continue;
        occupied.push(box);
        if (city) {
          ctx.beginPath();
          ctx.arc(x,y,2.35,0,Math.PI*2);
          ctx.fill();
        }
        ctx.strokeText(name,textX,y);
        ctx.fillText(name,textX,y);
      }
    }
  }
  function pinFits(x,y) { return x>=14 && y>=56 && x<=width-75 && y<=height-48; }
  function position(el,x,y){
    el.style.left=Math.round(x)+'px';
    el.style.top=Math.round(y)+'px';
  }
  updateScreen();
  requestAnimationFrame(nextFrame);
  archives.then(results=>{
    previousReports = results.flatMap(item=>item.status==="fulfilled"?[item.value]:[]);
    missingArchives = editions.filter((_,i)=>results[i].status==="rejected").map(([month])=>month);
    historyLoading=false;
    if (view==='metrics') {
      const opened = [...$('view-body').querySelectorAll("details[open][data-metric]")].map(row=>row.dataset.metric);
      renderReport();
      for (const row of $('view-body').querySelectorAll("details[data-metric]")) row.open=opened.includes(row.dataset.metric);
    }
  });
}
