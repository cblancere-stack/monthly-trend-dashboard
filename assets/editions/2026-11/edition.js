import { monthlySeries, observationMonth, recordedValues } from "./trends.js?v=1";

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
const featureMetrics = ["provided-m-4-2","provided-m-6-15","provided-m-6-17","provided-m-8-33"];
const localMetrics = {
  US:["provided-m-4-6","provided-m-4-7","nov-n-sdi"],
  CN:["provided-m-6-17","provided-m-8-28","nov-10-china-inventory"],
  KR:["provided-m-4-6","provided-m-6-15","provided-m-5-13"],
};

function regionData(locations, report) {
  const records = [...report.news,...report.policies];
  const regions = {};
  for (const [key,region] of Object.entries(locations)) {
    const events = region.events.flatMap(location=>{
      const record = records.find(item=>item.id===location.id);
      return record ? [{...record,...location,date:record.eventDate,fact:record.content??record.facts?.join(" ")}] : [];
    }).sort((a,b)=>b.date.localeCompare(a.date));
    const cards = localMetrics[key].flatMap(id=>{
      const metric = report.metrics.find(item=>item.id===id);
      if (metric) return [{metric}];
      const event = events.find(item=>item.id===id);
      if (!event) return [];
      const value = event.headline.match(/\d+(?:\.\d+)?\s*GWh/i)?.[0]
        ?? event.fact?.match(/\d+(?:\.\d+)?%/)?.[0];
      return value ? [{event,value}] : [];
    });
    regions[key] = {...region,events,cards};
  }
  return regions;
}

async function initialize() {
  const [report,geometry,locations] = await Promise.all([
    readJson("../../../data/summaries/2026-11.json"),
    readJson("geography.json?v=1"),
    readJson("locations.json?v=1"),
  ]);
  if (report.month!=="2026-11" || !Array.isArray(report.metrics)) throw new Error("11월호 데이터 형식");
  const archives = Promise.allSettled(editions.map(async ([month,path])=>{
    const archive = await readJson(path);
    if (!Array.isArray(archive.metrics)) throw new Error(`${month} 지표 형식`);
    return {...archive,month};
  }));
  start(report,{...geometry,regions:regionData(locations,report)},archives);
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
  const keys = ['US', 'CN', 'KR'];
  const views = {map:'지역 지도', metrics:'지표·비교', issues:'뉴스·정책', outlook:'시사점·일정', sources:'출처'};
  const sectors = {macro:'경제·사회·규제·정치',realestate:'부동산',mobility:'자동차',defense:'항공우주·방산',ai:'AI',robotics:'휴머노이드·로봇',battery:'2차전지',energy:'에너지·ESG'};
  const countryCodes = {US:'USA', CN:'CHN', KR:'KOR'};
  const globeCenters = {US:[-99,38.7], CN:[104.5,35.1], KR:[127.7,36.2]};
  let width, height, density;
  let region = null;
  let mapRegion = null;
  let currentEvent = null;
  let selectedMetric = null;
  let previousReports = [];
  let historyLoading = true;
  let missingArchives = [];
  let auto = !reduce;
  let camera = {lon:-158, lat:29, scale:1, blend:0};
  let duration = 760;
  let flight = null;
  let drag = null;
  let needsPaint = true;
  let view = 'map';
  let last = performance.now();
  const radians = Math.PI / 180;
  const world = data.world;
  const flags = new Map();
  const eventsPins = new Map();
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
  function sourceLink(source) {
    const link = element('a', 'source', source.name + ' 원문');
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function select(key, id = null) {
    const prior = region;
    const samePlace = prior === key;
    region = key;
    view = 'map';
    currentEvent = id;
    selectedMetric = null;
    if (region) {
      mapRegion = region;
      const country = data.regions[region];
      const event = country.events.find(item => item.id === id);
      const target = event?.point ?? globeCenters[region];
      const scale = event?.point ? (region === 'KR' ? 2 : 2.15) : 1;
      beginFlight(target[0], target[1], scale, 1, samePlace ? 450 : duration);
    } else {
      beginFlight(-158, 29, 1, 0, duration);
    }
    updateScreen();
  }
  function beginFlight(lon, lat, scale, blend, ms) {
    const turn = ((lon - camera.lon + 540) % 360) - 180;
    flight = {start:performance.now(), time:reduce ? 1 : ms, from:{...camera}, to:{lon:camera.lon + turn, lat, scale, blend}};
  }
  function updateScreen() {
    for (const [key,b] of buttonByRegion) b.setAttribute('aria-pressed', String(key === region));
    const motion = $('motion');
    motion.hidden = region !== null;
    motion.textContent = auto ? '회전 일시정지' : '회전 시작';
    $('map-label').textContent = region ? data.regions[region].name + ' 지역 지도' : '세계 지도';
    $('map-help').textContent = region ? '도시 핀을 선택하면 해당 이슈로 확대' : '지구본을 드래그하거나 국가를 선택하세요';
    drawKpis();
    drawPanel();
    drawGuide();
    updateView();
  }
  function drawGuide() {
    const query = $('place-search').value.toLocaleLowerCase().trim();
    const matches = text => text.toLocaleLowerCase().includes(query);
    const container = $('guide-list');
    container.replaceChildren();
    for (const key of keys) {
      const country = data.regions[key];
      const countryMatches = matches(country.name);
      const cities = country.events.filter(issue=>issue.point && (countryMatches || matches(issue.city+' '+issue.headline)));
      if (!countryMatches && !cities.length) continue;
      const group = element('div','guide-group');
      const countryButton = button('',country.name,()=>select(key));
      countryButton.setAttribute('aria-pressed',String(region===key && !currentEvent));
      group.append(countryButton);
      for (const issue of cities) {
        const city = button('city',issue.city,()=>select(key,issue.id));
        city.title = issue.headline;
        city.setAttribute('aria-pressed',String(currentEvent===issue.id));
        group.append(city);
      }
      container.append(group);
    }
    if (!container.childElementCount) container.append(element('p','','검색 결과가 없습니다.'));
  }
  function recordSources(record) {
    return [record.source,...(record.sources??[])].filter(s=>s?.url && /^https?:\/\//i.test(s.url));
  }
  function appendSources(container, records) {
    const sources = new Map();
    for (const record of records) for (const s of recordSources(record)) if (!sources.has(s.url)) sources.set(s.url,s);
    if (!sources.size) return;
    const list = element('div','source-list');
    for (const s of sources.values()) list.append(sourceLink(s));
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
      detail.append(chart,element("p","history-note",metric.history.change??metric.deltaText));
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
    $('view-sector').value = metric.category;
    updateView();
    $('view-body').querySelector("details[open] summary")?.focus();
  }
  function showSector(sector) {
    view = "metrics";
    selectedMetric = null;
    $('view-sector').value = sector;
    updateView();
    $('view-heading').focus();
  }
  function addGroup(container, title, rows) {
    if (!rows.length) return;
    const group = element('section','view-group');
    group.append(element('h3','',title),...rows);
    container.append(group);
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
  function renderReport() {
    const content = $('view-body');
    const sector = $('view-sector').value;
    const inSector = row => !sector || row.category===sector || row.categories?.includes(sector);
    const metrics = report.metrics.filter(inSector);
    const news = report.news.filter(inSector);
    const policies = report.policies.filter(inSector);
    const analysis = report.supplements.filter(inSector);
    const schedule = report.calendar.filter(inSector);
    content.replaceChildren();
    if (view==='metrics') {
      const brief = report.sectorBriefs?.[sector];
      if (brief) {
        const lead = element("div","sector-judgment");
        lead.append(element("h3","",brief.judgment));
        appendPairs(lead,[["근거",brief.evidence],["추적",brief.watch]]);
        content.append(lead);
      }
      for (const [id,name] of Object.entries(sectors)) {
        const group = metrics.filter(x=>x.category===id);
        const leadOrder = report.sectorBriefs?.[id]?.leadMetrics ?? [];
        const prioritized = [...leadOrder.flatMap(key=>group.filter(item=>item.id===key)),...group.filter(item=>!leadOrder.includes(item.id))];
        const rows = prioritized.map(m=>{
          const row = createRow(m.title,[['strong',m.valueText],['small',m.period]],m,[
          ['비교',m.deltaText],['집계 기준',m.basis],['발표일',m.published],['작성 기준일',m.asOf],['의미',m.meaning],['파급',m.impact],['참고',m.displayNote]
          ],detail=>configureMetric(detail,m));
          row.dataset.metric = m.id;
          row.open = m.id===selectedMetric;
          return row;
        });
        addGroup(content,name,rows);
      }
    }
    if (view==='issues') {
      const row = item=>createRow(item.headline,[['small',[item.eventDate?.slice(5).replace('-','.'),sectors[item.category],item.stage].filter(Boolean).join(' · ')]],item,[
        ['내용',item.content??item.facts?.join(' ')],['해석',item.analysis],['추적',item.track],['발표일',item.published]
      ]);
      addGroup(content,'주요 뉴스·현안',news.map(row));
      addGroup(content,'정부 정책',policies.map(row));
    }
    if (view==='outlook') {
      const analyses = analysis.map(item=>createRow(
        item.title,[['small',item.categories?.map(x=>sectors[x]).filter(Boolean).join(' · ')]],item,[],
        detail=>{
          for (const point of item.points??[]) detail.append(element('p','',point));
          const ids = item.metricIds ?? (item.metricId ? [item.metricId] : []);
          for (const id of ids) {
            const metric = report.metrics.find(m=>m.id===id);
            if (!metric) continue;
            const b = button("jump-metric",`${metric.title} · ${metric.valueText} · ${metric.period}`,()=>showMetric(metric));
            detail.append(b);
          }
        }
      ));
      addGroup(content,'심화 분석·사업기회',analyses);
      addGroup(content,'다음 달 주요 일정',schedule.map(item=>createRow(item.event,[['small',[item.date,item.stage].filter(Boolean).join(' · ')]],item,
        [['분야',item.sector],['확인 사항',item.watch],['확인일',item.checkedAt]])));
    }
    if (view==='sources') {
      content.append(element('p','source-intro','11월호 지표·이슈·정책·일정 원문입니다. 섹터를 선택하면 해당 분야만 볼 수 있습니다.'));
      appendSources(content,[...metrics,...news,...policies,...analysis,...schedule]);
    }
    if (!content.childElementCount) content.append(element('p','source-intro','이 섹터에 해당하는 항목이 없습니다.'));
  }
  function updateView() {
    const isMap = view==='map';
    $('map-shell').hidden = !isMap;
    $('map-detail').hidden = !isMap;
    $('sector-overview').hidden = !isMap || !$('sector-cards').childElementCount;
    $('report-view').hidden = isMap;
    for (const b of $('top-menu').children) b.setAttribute('aria-pressed',String(b.dataset.view===view));
    if (!isMap) {
      $('view-heading').textContent = views[view];
      renderReport();
    }
  }
  function drawKpis() {
    const regionKey = region;
    const items = regionKey ? data.regions[regionKey].cards : featureMetrics.flatMap(id=>{
      const metric = report.metrics.find(item=>item.id===id);
      return metric ? [{metric}] : [];
    });
    const buttons = items.map(({metric,event,value}) => {
      const countryRate = metric?.id==="provided-m-4-6" && regionKey;
      const usRate = countryRate && regionKey==="US" ? metric.valueText.match(/미국\s+([^·]+)/)?.[1]?.trim() : null;
      const krRate = countryRate && regionKey==="KR" ? metric.valueText.match(/한국\s+([^·]+)/)?.[1]?.trim() : null;
      const name = usRate ? "미 연준 정책금리" : krRate ? "한국은행 기준금리" : metric?.title ?? event.headline;
      const current = usRate ?? krRate ?? metric?.valueText ?? value;
      const context = countryRate ? "11월 말 정책금리" : metric ? [metric.period,metric.deltaText].filter(Boolean).join(" · ") : `${event.date} · ${event.stage}`;
      const el = button("kpi","",()=>metric ? showMetric(metric) : select(regionKey,event.id));
      el.setAttribute("aria-label", `${name} ${current} · ${metric ? "월별 변화 보기" : "이슈 상세 보기"}`);
      el.append(element("span","kpi-label",name),element("strong","kpi-value",current),element("small","",context));
      return el;
    });
    const kpis = $('kpis');
    kpis.dataset.local = String(region !== null);
    kpis.replaceChildren(...buttons);
  }
  function drawPanel() {
    const content = $('panel-content');
    const title = $('panel-title');
    const summary = $('panel-summary');
    const kicker = $('panel-kicker');
    const list = element('div','panel-list');
    content.replaceChildren();
    if (!region) {
      kicker.textContent = '지역 탐색';
      title.textContent = '11월 주요 시장';
      summary.textContent = '국가를 고르면 지도·핵심 지표·지역 이슈가 함께 전환됩니다.';
      const descriptions = {US:'LA 오토쇼 · ESS 공급계약', CN:'신에너지차 소매 · 광저우 모터쇼', KR:'기준금리 · 동해 데이터센터'};
      for (const key of keys) {
        const b = button('region-card','',()=>select(key));
        b.append(element('b','',data.regions[key].name), element('small','',descriptions[key]));
        list.append(b);
      }
      content.append(list);
      return;
    }
    const country = data.regions[region];
    kicker.textContent = country.lead;
    title.textContent = country.name + ' 산업 동향';
    summary.textContent = '2026년 11월 · 도시 핀과 이슈가 연결됩니다.';
    content.append(element('h3','','주요 이슈'));
    for (const e of country.events) {
      const b = button('event','',()=>select(region,e.id));
      b.setAttribute('aria-pressed', String(currentEvent === e.id));
      b.append(element('small','',[e.date.slice(5).replace('-','.'),sectors[e.category],e.stage].filter(Boolean).join(' · ')),element('b','',e.headline));
      list.append(b);
    }
    content.append(list);
    const selected = country.events.find(e=>e.id===currentEvent);
    if (!selected) return;
    const details = element('div','issue-detail');
    if (selected.city) details.append(element('div','eyebrow',selected.city));
    details.append(element('h3','',selected.headline));
    for (const [label,value] of [['내용',selected.fact],['파급',selected.analysis],['추적',selected.track]]) {
      if (!value) continue;
      const line = element('p');
      line.append(element('strong','',label+' '),document.createTextNode(value));
      details.append(line);
    }
    details.append(sourceLink(selected.source));
    content.append(details);
  }
  $('load-status').hidden = true;
  $('asof').textContent = (report.asOf??report.cutoff).replaceAll('-','.');
  $('month-judgment').textContent = report.headline;
  $('monthly-headline').hidden = !report.headline;
  $('view-heading').tabIndex = -1;
  for (const group of report.sectorSummaries??[]) {
    const card = element("article","sector-card");
    card.append(element("h3","",group.title),element("p","",group.message));
    for (const id of group.categories??[]) {
      if (sectors[id]) card.append(button("jump-metric",sectors[id],()=>showSector(id)));
    }
    $('sector-cards').append(card);
  }
  for (const [id,label] of Object.entries(views)) {
    const b = button('',label,()=>{view=id;updateView();});
    b.dataset.view = id;
    $('top-menu').append(b);
  }
  for (const [id,label] of [['','전체 분야'],...Object.entries(sectors)]) {
    const option = element('option','',label);
    option.value = id;
    $('view-sector').append(option);
  }
  $('view-sector').addEventListener('change',()=>{selectedMetric=null;renderReport();});
  $('place-search').addEventListener('input',drawGuide);
  for (const key of [null,...keys]) {
    const b = button('',key ? data.regions[key].name : '세계',()=>select(key));
    buttonByRegion.set(key,b);
    $('regions').append(b);
  }
  for (const key of keys) {
    const b = button('pin',data.regions[key].name,()=>select(key));
    flags.set(key,b);
    $('pins').append(b);
    for (const issue of data.regions[key].events.filter(x=>x.point)) {
      const pin = button('pin',issue.city,()=>select(key,issue.id));
      pin.setAttribute('aria-label', issue.city+' · '+issue.headline);
      eventsPins.set(issue.id,{pin,key,issue});
      $('pins').append(pin);
    }
  }
  $('motion').addEventListener('click',() => {auto = !auto;updateScreen();});
  const resize = new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    density = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    needsPaint = true;
  });
  resize.observe(canvas);
  canvas.addEventListener('pointerdown', event => {
    drag = {x:event.clientX, y:event.clientY};
    auto = false;
    flight = null;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
    $('motion').textContent = '회전 시작';
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) return;
    const speed = region ? (data.regions[region].bounds[2] / width) / camera.scale : .36;
    camera.lon -= (event.clientX - drag.x) * speed;
    camera.lat = Math.max(-72,Math.min(72,camera.lat+(event.clientY-drag.y)*speed));
    needsPaint = true;
    drag = {x:event.clientX,y:event.clientY};
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(type, () => {drag = null;canvas.classList.remove('dragging');});
  }
  function wrap(value) { return ((value + 540) % 360 + 360) % 360 - 180; }
  function nextFrame(now) {
    const dt = Math.min(now-last,48);
    last = now;
    if (flight) {
      const progress = Math.min(1,(now-flight.start)/flight.time);
      const eased = progress < .5 ? 4 * progress ** 3 : 1 - (-2*progress+2) ** 3/2;
      for (const key of ['lon','lat','scale','blend']) camera[key]=flight.from[key]+(flight.to[key]-flight.from[key])*eased;
      needsPaint = true;
      if (progress===1) {
        flight=null;
        camera.lon=wrap(camera.lon);
        if (!region) mapRegion = null;
      }
    } else if (!region && !drag && auto) {
      camera.lon = wrap(camera.lon + .008 * dt);
      needsPaint = true;
    }
    if (needsPaint && width && height) {paint();needsPaint=false;}
    requestAnimationFrame(nextFrame);
  }
  function paint() {
    const blend = camera.blend;
    const sinLat = Math.sin(camera.lat*radians);
    const cosLat = Math.cos(camera.lat*radians);
    const middleX = width*.5;
    const middleY = height*.54;
    const radius = Math.min(width*.416,height*.392) * (1+blend*.31);
    const flatScale = width / (mapRegion ? data.regions[mapRegion].bounds[2] : 116) * camera.scale;
    const flatLonScale = Math.max(.65,cosLat);
    function project(lon,lat) {
      const lo=wrap(lon-camera.lon)*radians, la=lat*radians;
      const cos=Math.cos(la), sin=Math.sin(la);
      return [middleX+radius*cos*Math.sin(lo),middleY+radius*(cos*sinLat*Math.cos(lo)-sin*cosLat),cos*cosLat*Math.cos(lo)+sin*sinLat];
    }
    function flat(lon,lat) {return [middleX+wrap(lon-camera.lon)*flatScale*flatLonScale,middleY+(camera.lat-lat)*flatScale];}
    ctx.setTransform(density,0,0,density,0,0);
    ctx.clearRect(0,0,width,height);
    if (blend < 1) {
      const sphere = ctx.createRadialGradient(middleX-radius*.35,middleY-radius*.42,radius*.13,middleX,middleY,radius);
      sphere.addColorStop(0,'#2f6681');sphere.addColorStop(.73,'#174260');sphere.addColorStop(1,'#0a2947');
      ctx.save();
      ctx.globalAlpha=1-blend;
      ctx.beginPath();ctx.arc(middleX,middleY,radius,0,Math.PI*2);
      ctx.shadowColor='#6cc1f260';ctx.shadowBlur=30;ctx.fillStyle=sphere;ctx.fill();
      ctx.shadowBlur=0;ctx.clip();
      for (let lat=-60;lat<=60;lat+=20) {
        ctx.beginPath();
        let drawing=false;
        for (let lon=-180;lon<=180;lon+=3) {
          const [x,y,z]=project(lon,lat);
          if(z<0){drawing=false;continue;}
          if(drawing)ctx.lineTo(x,y);else ctx.moveTo(x,y);
          drawing=true;
        }
        ctx.strokeStyle='#9bd1ef33';ctx.stroke();
      }
      for (const [code,polygons] of world) {
        ctx.beginPath();
        for (const polygon of polygons) for (const ring of polygon) {
          const points=ring.map(([lon,lat])=>project(lon,lat));
          const hidden=points.findIndex(p=>p[2]<0);
          let drawing=false;
          for(let i=0;i<=points.length;i++){
            const p=points[((hidden<0?0:hidden)+i)%points.length];
            if(p[2]<0){if(drawing)ctx.closePath();drawing=false;continue;}
            if(drawing)ctx.lineTo(p[0],p[1]);else ctx.moveTo(p[0],p[1]);
            drawing=true;
          }
          if(drawing)ctx.closePath();
        }
        ctx.fillStyle=Object.values(countryCodes).includes(code)?'#80c2d5':'#aac5cf';
        ctx.strokeStyle='#285269';ctx.lineWidth=.55;ctx.fill('evenodd');ctx.stroke();
      }
      ctx.restore();
    }
    if (blend > 0) {
      ctx.save();ctx.globalAlpha=blend;
      ctx.fillStyle='#193c58';ctx.fillRect(0,0,width,height);
      function paths(features,isState) {
        for (const [code,polygons] of features) {
          ctx.beginPath();
          for (const polygon of polygons) for (const ring of polygon) {
            const points=ring.map(([lon,lat])=>flat(lon,lat));
            const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
            if(Math.min(...xs)>width || Math.max(...xs)<0 || Math.min(...ys)>height || Math.max(...ys)<0 || Math.max(...xs)-Math.min(...xs)>180*flatScale*flatLonScale)continue;
            for (const [i,p] of points.entries()) i===0?ctx.moveTo(...p):ctx.lineTo(...p);
            ctx.closePath();
          }
          ctx.fillStyle=isState?'#457b93':code===countryCodes[mapRegion]?'#4e8aa2':'#2a5870';
          ctx.lineWidth=isState?.9:1.15;ctx.strokeStyle='#163b55';ctx.fill('evenodd');ctx.stroke();
        }
      }
      paths(world,false);
      if (mapRegion==='US') paths(data.states,true);
      ctx.restore();
    }
    for (const [key,pin] of flags) {
      const [x,y,z]=project(...globeCenters[key]);
      pin.hidden = region!==null || blend>.25 || z<.19;
      position(pin,x,y);
    }
    for (const [id,{pin,key,issue}] of eventsPins) {
      const [x,y]=flat(...issue.point);
      pin.hidden=region!==key || blend<.74 || x<16 || y<46 || x>width-68 || y>height-46;
      pin.setAttribute('aria-pressed',String(currentEvent===id));
      position(pin,x,y);
    }
  }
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
      for (const row of $('view-body').querySelectorAll("details[data-metric]")) if (opened.includes(row.dataset.metric)) row.open=true;
    }
  });
}
