"""Validate independently researched summaries; preserve other months on publication."""
import copy,json,re
from collections import Counter
from datetime import date,timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urlparse

def _source(item):
 source=item.get('source',{})
 u=urlparse(source.get('url',''))
 return bool(source.get('name') and u.scheme=='https' and u.hostname and not u.username and not u.password)

def _month_end_close(item,asof):
 """Only designated index closes may become available on the following KST day."""
 m=item.get('marketClose',{})
 series={
  'provided-m-7-25':('IAIQP',{'www.indxx.com'}),
  'provided-m-7-24':('ROBO_NTR',{'www.vettafi.com'}),
 }
 expected=series.get(item.get('id'))
 if not expected or m.get('cutoffPolicy')!='local_month_end_close':return False
 try:
  observed=date.fromisoformat(m['date']);published=date.fromisoformat(item['published'])
  last=(observed.replace(day=28)+timedelta(days=4)).replace(day=1)-timedelta(days=1)
  return (m.get('seriesCode')==expected[0] and urlparse(item.get('source',{}).get('url','')).hostname in expected[1]
   and m.get('currency')=='USD' and m.get('returnType')==('net_total' if item.get('id')=='provided-m-7-24' else 'price')
   and observed.isoformat()==item.get('period') and observed<=asof and last==asof
   and 0<=(last-observed).days<=7 and published==observed+timedelta(days=1))
 except (KeyError,ValueError,TypeError):return False

def _validate_component_share(metric):
 share=metric['componentShare']
 if (not share.get('label') or not share.get('unit')
     or share.get('period')!=metric.get('period') or not _source(share)):
  raise ValueError('Component share requires the metric period and a source: '+metric['id'])
 try:
  part=Decimal(str(share['part']))
  total=Decimal(str(share['total']))
  displayed=re.fullmatch(r'([\d,.]+)\s*'+re.escape(share['unit']),metric['valueText'])
  if (not displayed or not part.is_finite() or not total.is_finite()
      or not 0<=part<=total or total<=0
      or Decimal(displayed[1].replace(',',''))!=total):
   raise ValueError('Component share does not match the metric total: '+metric['id'])
 except (KeyError,InvalidOperation,TypeError) as exc:
  raise ValueError('Invalid component share: '+metric['id']) from exc

def _validate_current_edition(report,template,asof):
 month=report['month']
 start=date.fromisoformat(month+'-01')
 next_month=(start.replace(day=28)+timedelta(days=4)).replace(day=1)
 if report.get('cutoff')!=report['asOf'] or report.get('eventWindow',{}).get('statisticsAsOf')!=report['asOf']:
  raise ValueError('Statistics cutoff differs from asOf')
 window=report['eventWindow']
 if (window.get('from'),window.get('to'))!=(start.isoformat(),(next_month-timedelta(days=1)).isoformat()):
  raise ValueError('Event window differs from report month')
 metrics=report['metrics']
 slots={row['id']:row['category'] for row in template['requiredMetricSlots']}
 slot_ids=[m.get('replaces',m['id']) for m in metrics]
 by_id={m['id']:m for m in metrics}
 if len(by_id)!=len(metrics) or Counter(slot_ids)!=Counter(slots.keys()):
  raise ValueError('Each tracked metric slot must appear once')
 placeholder=re.compile(r'확인\s*중|미\s*확인|미\s*확보|검증\s*전')
 for m,slot in zip(metrics,slot_ids):
  if m['category']!=slots[slot] or m.get('asOf')!=report['asOf']:
   raise ValueError('Metric sector or asOf differs: '+m['id'])
  history=m.get('history',{})
  visible=[m.get(k,'') for k in ('valueText','basis','meaning','impact','deltaText','displayNote','observationLabel')]
  visible.extend(history.values())
  if any(placeholder.search(value) for value in visible):
   raise ValueError('Explain the concrete metric limitation: '+m['id'])
  if history and (m.get('comparisonStatus')!='same_series' or not all(history.get(k) for k in ('previousLabel','previousValue','currentLabel','change'))):
   raise ValueError('Metric history requires a same-series comparison: '+m['id'])
  if 'componentShare' in m:
   _validate_component_share(m)

 news_by_id={}
 for key in ('news','policies'):
  items=report[key]
  if len({item['id'] for item in items})!=len(items):
   raise ValueError('Duplicate IDs in '+key)
  for item in items:
   event=date.fromisoformat(item.get('eventDate',''))
   if not start<=event<next_month or event>asof:
    raise ValueError('Issue event outside report month: '+item['id'])
   if not item.get('stage'):
    raise ValueError('Issue stage required: '+item['id'])
   if key=='news':
    news_by_id[item['id']]=item
 counts={
  'news':Counter(item['category'] for item in report['news']),
  'policy':Counter(item['category'] for item in report['policies']),
  'calendar':Counter(cat for item in report['calendar'] for cat in item['categories']),
 }
 categories={s['id'] for s in template['sectors']}
 for item in report['calendar']:
  if (not item.get('categories') or not set(item['categories'])<=categories
      or len(set(item['categories']))!=len(item['categories'])
      or not all(item.get(k) for k in ('date','event','watch','stage','checkedAt'))):
   raise ValueError('Calendar requires sector, status and source check: '+item.get('event',''))
  if 'updatedAt' in report and date.fromisoformat(item['checkedAt'])>date.fromisoformat(report['updatedAt']):
   raise ValueError('Calendar check after revision: '+item['event'])
 for cat in categories:
  coverage=report['sectorCoverage'][cat]
  if (not coverage.get('notes') or not counts['calendar'][cat]
      or any(coverage.get(key)!=counter[cat] for key,counter in counts.items())):
   raise ValueError('Sector coverage does not match report sections: '+cat)
  brief=report.get('sectorBriefs',{}).get(cat,{})
  if not all(brief.get(k) for k in ('judgment','evidence','watch','leadMetrics','policyNote')):
   raise ValueError('Sector brief incomplete: '+cat)
  lead_news=brief.get('leadNews')
  if lead_news and news_by_id.get(lead_news,{}).get('category')!=cat:
   raise ValueError('Invalid sector lead news: '+cat)
  if brief.get('watchEvent') and not any(cat in item['categories'] and item['event']==brief['watchEvent'] for item in report['calendar']):
   raise ValueError('Sector follow-up is missing from its calendar: '+cat)
  _validate_metric_refs(brief['leadMetrics'],[cat],by_id)

 groups=Counter(tuple(g['categories']) for g in report['sectorSummaries'])
 if groups!=Counter(tuple(g['categories']) for g in template['overviewGroups']):
  raise ValueError('Overview sector groups differ from template')
 for group in report['sectorSummaries']:
  if not group.get('metricIds') or 'stats' in group:
   raise ValueError('Overview stats must reference metric IDs')
  _validate_metric_refs(group['metricIds'],group['categories'],by_id)
 for supplement in report['supplements']:
  if not supplement.get('points') or not (supplement.get('metricIds') or supplement.get('sources')):
   raise ValueError('Supplement analysis and evidence required: '+supplement['id'])
  _validate_metric_refs(supplement.get('metricIds',[]),supplement['categories'],by_id)
 for highlight in report.get('overviewHighlights',[]):
  if 'metricId' in highlight:
   _validate_metric_refs([highlight['metricId']],categories,by_id)

def _validate_metric_refs(ids,categories,metrics):
 if len(ids)!=len(set(ids)) or any(metrics.get(id,{}).get('category') not in categories for id in ids):
  raise ValueError('Invalid metric reference: '+', '.join(ids))

def validate_summary(report,template):
 if report.get('kind')!='summary' or report.get('origin')!='independent':raise ValueError('Independent summary required')
 if not re.fullmatch(r'\d{4}-\d{2}',report.get('month','')):raise ValueError('Report month required')
 date.fromisoformat(report['month']+'-01')
 asof=date.fromisoformat(report['asOf'])
 if report['month']>asof.strftime('%Y-%m'):raise ValueError('Future report')
 if not report.get('headline'):raise ValueError('Headline required')
 covered=set()
 for m in report['metrics']:
  covered.add(m.get('replaces',m.get('id')))
  for key in ['id','category','title','valueText','basis','meaning','impact','deltaText','frequency']:
   if not m.get(key):raise ValueError('Empty metric field: '+key)
  if m.get('dataStatus') in ('not_released','unavailable'):
   if not m.get('missingReason') or not m.get('checkedSources'):raise ValueError('Unexplained missing value')
  elif not _source(m) or not m.get('period') or not m.get('published'):raise ValueError('Metric source and dates required')
  elif date.fromisoformat(m['published'])>asof and not _month_end_close(m,asof):raise ValueError('Metric source after cutoff')
 required={m['id'] for m in template['requiredMetricSlots']}
 if not required.issubset(covered):raise ValueError('Missing tracked indicator slots')
 cats={s['id'] for s in template['sectors']}
 if not cats.issubset(set(report.get('sectorCoverage',{}))):raise ValueError('All sectors require coverage notes')
 for key,fields in [('news',['headline','facts','analysis','track']),('policies',['headline','content','analysis'])]:
  for item in report[key]:
   if item.get('category') not in cats or not _source(item):raise ValueError('Invalid issue category or source')
   if not all(item.get(field) for field in fields):raise ValueError('Empty issue summary')
   published=date.fromisoformat(item['published'])
   if published>asof:raise ValueError('Source after report cutoff')
 for key in ['supplements','calendar','sectorSummaries']:
  if not isinstance(report.get(key),list):raise ValueError('Missing section: '+key)
 if len(report['sectorSummaries'])!=5:raise ValueError('Five overview groups required')
 if any(not _source(item) for item in report['calendar']):raise ValueError('Calendar source required')
 # Nested citations and event announcements must respect the same cutoff.
 def check_dates(value):
  if isinstance(value,dict):
   if value.get('published') and date.fromisoformat(value['published'])>asof and not _month_end_close(value,asof):raise ValueError('Nested source after report cutoff')
   for child in value.values():check_dates(child)
  elif isinstance(value,list):
   for child in value:check_dates(child)
 for section in ['metrics','news','policies','supplements','calendar','references']:check_dates(report.get(section,[]))
 if report['month']>='2026-11':
  _validate_current_edition(report,template,asof)
 return report

def save_summary(root,report,today=None,*,historical=False):
 root=Path(root);today=today or date.today()
 template=json.loads((root/'data/report-template.json').read_text())
 draft=copy.deepcopy(report)
 previous_month=(today.replace(day=1)-timedelta(days=1)).strftime('%Y-%m')
 if draft.get('month')!=previous_month and not historical:raise ValueError('Only previous month may be published')
 if historical and draft.get('month','')>=today.strftime('%Y-%m'):raise ValueError('Historical publication requires a past month')
 if date.fromisoformat(draft['asOf'])>today:raise ValueError('Report cutoff cannot be in the future')
 if historical and not draft.get('revisionNote'):raise ValueError('Historical publication reason required')
 target=root/f"data/summaries/{draft['month']}.json"
 old=json.loads(target.read_text()) if target.exists() else None
 draft['phase']='initial' if historical else ('enriched' if today.day>=7 else 'initial')
 if historical:draft['publicationMode']='historical'
 draft['firstPublishedAt']=(old or {}).get('firstPublishedAt',today.isoformat())
 draft['updatedAt']=today.isoformat()
 draft['revisions']=(old or {}).get('revisions',[])+[{'date':today.isoformat(),'phase':draft['phase'],'note':draft.get('revisionNote','공식자료 반영')}]
 validate_summary(draft,template)
 index_path=root/'data/index.json';index=json.loads(index_path.read_text())
 month=draft['month'];year,number=map(int,month.split('-'))
 edition='기준일 재현' if historical else ('보강판' if draft['phase']=='enriched' else '1차')
 entry={'id':'summary-'+month,'month':month,'label':f"{year}년 {number}월 · {edition}",'path':f'data/summaries/{month}.json'}
 def entry_month(e):
  if e.get('month'):return e['month']
  match=re.search(r'\d{4}-\d{2}',e.get('id',''))
  return match[0] if match else ''
 index['summaryReports']=sorted([entry]+[e for e in index.get('summaryReports',[]) if entry_month(e)!=month],key=entry_month,reverse=True)
 target.parent.mkdir(parents=True,exist_ok=True)
 for path,data in [(target,draft),(index_path,index)]:
  temp=path.with_suffix('.json.tmp');temp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n');temp.replace(path)
 return target
