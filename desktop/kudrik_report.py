"""Private, explicitly requested Desk analytics. No free text or customer identifiers in the cache/upload."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import math
import re
import threading

from .tbank import MSK, _date

KIND = 'kudrik_analytics'  # club_desk_reports.kind: lowercase letters / underscores only
SINCE = datetime(2026, 4, 1, tzinfo=MSK)
MAX_USERS = 50000
LIMIT = 300000  # below DB's 500k jsonb ceiling, including postgres whitespace
CATEGORIES = ('deposit','review','telegram','referral','promo_code','gift','compensation','lottery','other_grant','other_note','ambiguous')
RULES = (
    ('deposit',r'пополн|депозит'), ('review',r'отзыв'), ('telegram',r'подписк|телеграм|telegram|\bтг\b'),
    ('referral',r'прив[её]л|реферал|за друга'), ('promo_code',r'промокод|levelup|respawn|headshot'),
    ('gift',r'подар|день рожден|дня рожден'), ('compensation',r'компенс|технич|техработ|сбой'),
    ('lottery',r'лототрон|выигрыш|скретч'))
DONE = re.compile(r'\b(?:выда(?:н[аоы]?|л[аи]?)|начисл(?:ен[аоы]?|ил[аи]?)|добав(?:лен[аоы]?|ил[аи]?)|подар(?:ен[аоы]?|ил[аи]?)|получ(?:ил[аи]?|ен[аоы]?))\b')
UNCERTAIN = re.compile(r'\?|(?:\bне\b|\bнет\b|отмен|провер|возмож|услов|долж|надо|нужно|тест|просьб|запрос|\bесли\b|снять|списан|вернул|будет|начислить|выдать)')
DURATION = re.compile(r'(?<![\w\d.,-])(\d{1,4}(?:[.,]\d{1,2})?)\s*(минут[а-я]*|мин\.?|час[а-я]*|ч\.?)\b',re.I)
COVER = ('accounts_total','accounts_read','accounts_failed','accounts_excluded_by_cap','account_sets_failed','duplicate_notes',
         'notes_invalid','notes_deleted','notes_outside','notes_unkeyed','notes_conflicting','notes_automatic','sale_months_failed','session_months_failed',
         'session_rows_skipped','invoice_months_failed','time_accounts_failed','invoice_rows_unusable','package_rows_unmatched','package_usage_conflicts','overview_months_failed')
NUMS = ('gizmo_revenue_rub','unique_members','average_utilization_pct','products_sales_rub','fixed_time_sales_rub','visit_days','played_minutes','paid_played_minutes','free_played_minutes','unknown_played_minutes','sold_metered_minutes',
        'notes','grant_mentions','grant_minutes','unquantified_grants','manual_or_unmarked_notes','auto_notes')
def number(v):return type(v) in (float,int) and math.isfinite(v) and 0<=v<=1e12
def whole(v): return type(v) is int and 0<=v<=10**12
def rows(value,key):
    if isinstance(value,dict):
        if value.get('nextCursor'): raise ValueError('unsupported cursor')
        value=value.get(key,value.get('data',value.get('result')))
    if not isinstance(value,list):raise ValueError('unrecognized rows')
    return value

def category(text):
    """Category describes what note mentions. Only explicit positive, unambiguous grant counts towards minutes."""
    s=' '.join(text.lower().replace('ё','е').split())
    hits=[k for k,p in RULES if re.search(p,s)]
    amount=list(DURATION.finditer(s))
    action=DONE.search(s)
    if UNCERTAIN.search(s) and (hits or amount or action):return 'ambiguous',False,0
    if len(hits)>1:return 'ambiguous',False,0
    key=hits[0] if hits else ('other_grant' if action and amount else 'other_note')
    # Never apply e.g. «выдал напиток, играл 3 часа» as a grant of three hours.
    bound=False
    if len(amount)==1 and action:
        gap=s[min(action.end(),amount[0].end()):max(action.start(),amount[0].start())].strip(' +:=-')
        bound=not gap or gap in ('ему','ей','гостю','бонус','бонусные','бесплатные','в подарок','подарочные','бонусом')
    elif amount and not action and not UNCERTAIN.search(s):
        # Common staff shorthand: "+1 час за отзыв", not merely a time printed in the note.
        bound=len(amount)==1 and amount[0].start()>0 and s[:amount[0].start()].rstrip().endswith('+')
    if not bound:
        if action and amount:return 'ambiguous',False,0
        # A note can confirm granting time without quantifying how much.
        if action and not amount and re.search(r'\b(?:выдан[аоы]?|начислен[аоы]?|добавил[аи]?|начислил[аи]?)\s+(?:бонусн[а-я]+\s+)?(?:время|часы|минуты)\b',s):
            return (key if key not in ('other_note','ambiguous') else 'other_grant'),True,0
        return key,False,0
    m=amount[0]; n=float(m[1].replace(',','.'))*(1 if m[2].startswith('мин') else 60)
    if n<=0 or n>1440 or n!=int(n):return 'ambiguous',False,0
    return (key if key!='other_note' else 'other_grant'),True,int(n)

def month_rows(end):
    start=SINCE
    while start<end:
        nxt=min((start.replace(day=28)+timedelta(days=4)).replace(day=1),end)
        yield start,nxt
        start=nxt

def new_month(start):
    m={k:None for k in NUMS}
    m.update(month=start.strftime('%Y-%m'),notes=0,grant_mentions=0,grant_minutes=0,unquantified_grants=0,
             manual_or_unmarked_notes=0,auto_notes=0,categories={},packages=[])
    return m

def add_notes(report,uid,items,start,end,months):
    c=report['coverage']; indexed={}
    for n in items:
        if not isinstance(n,dict) or (n.get('userId') is not None and n.get('userId')!=uid):c['notes_invalid']+=1;continue
        if n.get('isDeleted') is True:c['notes_deleted']+=1;continue
        at=_date(n.get('createdTime')); v=n.get('text')
        if at is None or not isinstance(v,str):c['notes_invalid']+=1;continue
        if not (start<=at<end):c['notes_outside']+=1;continue
        id_=n.get('id'); sig=(at,v)
        if not whole(id_) or not id_:c['notes_unkeyed']+=1;continue
        if id_ in indexed:
            c['duplicate_notes']+=1
            if indexed[id_] is not None and indexed[id_]!=sig:c['notes_conflicting']+=1;indexed[id_]=None
        else:indexed[id_]=sig
    for sig in indexed.values():
        if sig is None:continue
        at,v=sig; row=months[at.strftime('%Y-%m')]; key,grant,mins=category(v)
        cell=row['categories'].setdefault(key,{'notes':0,'minutes':0})
        cell['notes']+=1;cell['minutes']+=mins
        row['notes']+=1;row['grant_minutes']+=mins;row['grant_mentions']+=int(grant)
        if grant and not mins:row['unquantified_grants']+=1
        auto=v.lstrip().casefold().startswith('автоматически (1shot desk):')
        row['auto_notes' if auto else 'manual_or_unmarked_notes']+=1
        c['notes_automatic']+=int(auto)

def iso(z):return z.astimezone(timezone.utc).isoformat()
def _sessions(items,start,end,cutoff):
    active=set();seen=set(); mins=0;bad=0
    for row in items:
        if not isinstance(row,dict):bad+=1;continue
        at=_date(row.get('startTime'));uid=row.get('userId'); sid=row.get('id')
        if not at:bad+=1;continue
        if not (start <= at < end) or row.get('userIsGuest') is True:continue
        if not whole(uid) or uid<=0 or not whole(sid) or sid<=0:bad+=1;continue
        if sid in seen:continue
        seen.add(sid)
        finish=_date(row.get('endTime'))
        if finish is None or finish<=at:bad+=1;continue
        value=row.get('totalMinutes')
        if finish>cutoff:value=(cutoff-at).total_seconds()/60
        elif not number(value):value=(finish-at).total_seconds()/60
        if not number(value):bad+=1;continue
        mins+=value;active.add((uid,at.date()))
    return len(active),round(mins,2),bad

class Cancelled(Exception):pass
def collect(g,now,progress,stop):
    from . import kudrik_tariffs as tariff
    end=now.astimezone(MSK).replace(hour=0,minute=0,second=0,microsecond=0)
    if end<=SINCE or (end-SINCE).days>366*12:raise ValueError('range')
    spans=list(month_rows(end))
    months={a.strftime('%Y-%m'):new_month(a) for a,b in spans}
    c={k:0 for k in COVER}
    report={'version':1,'period_from':SINCE.date().isoformat(),'period_until':end.date().isoformat(),'as_of':now.isoformat(),'months':list(months.values()),'coverage':c}
    def check():
        if stop():raise Cancelled()
    def get(path,params=None):
        check()
        return g.request('GET',path,params=params or {},timeout=(3,35))
    for a,b in spans:
        check();m=months[a.strftime('%Y-%m')];span={'DateFrom':iso(a),'DateTo':iso(b-timedelta(microseconds=1))}
        try:
            sessions=rows(get('reports/sessionslog',span),'sessions')
            visits,total,bad=_sessions(sessions,a,b,end)
            m.update(visit_days=visits,played_minutes=total,unknown_played_minutes=total)
            c['session_rows_skipped']+=bad
        except Cancelled:raise
        except Exception:c['session_months_failed']+=1
        try:
            ov=get('reports/overview',span)
            if not isinstance(ov,dict) or not number(ov.get('totalRevenue')):raise ValueError('unknown')
            for dest,src in (('gizmo_revenue_rub','totalRevenue'),('unique_members','uniqueMembersLogins'),('average_utilization_pct','averageUtilizationPercentage')):
                val=ov.get(src)
                if number(val):m[dest]=round(val,2)
        except Cancelled:raise
        except Exception:c['overview_months_failed']+=1
        try:
            o=get('reports/sale',{'start':iso(a),'end':iso(b-timedelta(microseconds=1))})
            v=o.get('sessionTimeMinutes') if isinstance(o,dict) else None
            if not number(v):raise ValueError('unknown')
            m['sold_metered_minutes']=round(v,2)
            for dest,src in (('products_sales_rub','productTotal'),('fixed_time_sales_rub','fixedTimeTotal')):
                if number(o.get(src)):m[dest]=round(o[src],2)
        except Cancelled:raise
        except Exception:c['sale_months_failed']+=1
    # Tariff ledger is kept only in this process, keyed internally for cohort matching.
    tariffs=tariff.prepare(get,spans,c,check)
    users=set()
    for flag in (False,True):
        try:
            for u in rows(get('users',{'IsDeleted':str(flag).lower()}),'users'):
                if isinstance(u,dict) and type(u.get('id')) is int and u['id']>0:users.add(u['id'])
        except Cancelled:raise
        except Exception:c['account_sets_failed']+=1
    ids=sorted(users);c['accounts_total']=len(ids);c['accounts_excluded_by_cap']=max(0,len(ids)-MAX_USERS);ids=ids[:MAX_USERS]
    def per_profile(uid):
        result=[]
        for path,key in [('note','notes'),('producttimeextended','data')]:
            try:result.append(rows(get(f'users/{uid}/{path}'),key))
            except Cancelled:raise
            except Exception:result.append(None)
        return uid,*result
    progress(0,len(ids))
    with ThreadPoolExecutor(max_workers=4) as pool:
        for i in range(0,len(ids),32):
            check()
            for idx,(uid,notes,times) in enumerate(pool.map(per_profile,ids[i:i+32]),i+1):
                check()
                if notes is None:c['accounts_failed']+=1
                else:c['accounts_read']+=1;add_notes(report,uid,notes,SINCE,end,months)
                if times is None:c['time_accounts_failed']+=1
                else:tariff.observe(tariffs,uid,times)
                progress(idx,len(ids))
    tariff.finish(tariffs,months,c)
    if c['account_sets_failed']==2 or c['accounts_read']==0:
        for m in months.values():
            for k in ('notes','grant_mentions','grant_minutes','unquantified_grants','manual_or_unmarked_notes','auto_notes'):m[k]=None
    return report

def _safe_report(raw):
    """Reject rather than forward out-of-schema fields, even if an old local cache is malformed."""
    from .kudrik_tariffs import valid_package
    if not isinstance(raw,dict) or set(raw)!={'version','as_of','period_from','period_until','coverage','months'} or type(raw['version'])!=int or raw['version']!=1:return None
    if raw['period_from']!='2026-04-01' or not isinstance(raw['period_until'],str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',raw['period_until']):return None
    if not isinstance(raw['as_of'],str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?\+03:00',raw['as_of']):return None
    if not isinstance(raw['coverage'],dict) or set(raw['coverage'])!=set(COVER) or not all(whole(x) for x in raw['coverage'].values()):return None
    if not isinstance(raw['months'],list) or not 1<=len(raw['months'])<=145:return None
    for m in raw['months']:
        if not isinstance(m,dict) or set(m)!=set(NUMS)|{'month','categories','packages'}:return None
        if not isinstance(m['month'],str) or not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])',m['month']):return None
        if not all(m[k] is None or number(m[k]) for k in NUMS):return None
        if not isinstance(m['categories'],dict) or not set(m['categories']).issubset(CATEGORIES):return None
        for co in m['categories'].values():
            if not isinstance(co,dict) or set(co)!={'notes','minutes'} or not all(whole(n) for n in co.values()):return None
        if not isinstance(m['packages'],list) or len(m['packages'])>100 or not all(valid_package(p) for p in m['packages']):return None
    return raw if len(json.dumps(raw,allow_nan=False).encode())<=LIMIT else None

class KudrikReport:
    def __init__(self,gizmo,cloud,store,stopping=lambda:False):
        self.g,self.cloud,self.store,self.stopping=gizmo,cloud,store,stopping
        self.lock=threading.RLock();self.phase='idle';self.done=self.total=0;self.error='';self.cancel_event=threading.Event()
        self.report=_safe_report(store.get(KIND));self.receipt=None
        if self.report:self.phase='ready'
    def snapshot(self):
        with self.lock:
            return dict(busy=self.phase in ('collecting','sending'),phase=self.phase,done=self.done,total=self.total,error=self.error,
                        report=deepcopy(self.report),receipt=deepcopy(self.receipt))
    def prepare(self):
        with self.lock:
            if self.phase in ('collecting','sending'):return {'error':'Дождитесь окончания операции'}
            self.cancel_event.clear();self.phase='collecting';self.done=self.total=0;self.error='';self.receipt=None
        threading.Thread(target=self._collect,daemon=True).start()
        return {'ok':True}
    def _collect(self):
        def progress(d,t):
            with self.lock:self.done,self.total=d,t
        try:
            report=collect(self.g,datetime.now(MSK),progress,lambda:self.cancel_event.is_set() or self.stopping())
            c=report['coverage']; n=len(report['months'])
            if c['account_sets_failed']==2 and all(c[k]>=n for k in ('sale_months_failed','overview_months_failed','session_months_failed','invoice_months_failed')):
                raise ValueError('Gizmo unavailable')
            if not _safe_report(report):raise ValueError('invalid report')
            with self.lock:
                if self.cancel_event.is_set():raise Cancelled()
                self.store.set(KIND,report);self.report=report;self.phase='ready'
        except Cancelled:
            with self.lock:self.phase='cancelled';self.error='Сбор отменён. Новый отчёт не отправлялся.'
        except Exception:
            with self.lock:self.phase='error';self.error='Не удалось собрать сводку. Проверьте подключение к Gizmo.'
    def cancel(self):
        with self.lock:
            if self.phase=='collecting':self.cancel_event.set()
        return {'ok':True}
    def send(self,confirmed=False):
        with self.lock:
            if confirmed is not True:return {'error':'Подтвердите отправку обезличенной сводки'}
            if self.phase not in ('ready','sent','send_error') or not self.report:return {'error':'Сначала подготовьте сводку'}
            if self.phase=='sent' and self.receipt:return {'ok':True,'receipt':dict(self.receipt)}
            data=_safe_report(deepcopy(self.report))
            if not data:return {'error':'Формат сводки не прошёл проверку'}
            self.phase='sending';self.error=''
        try:
            accepted=self.cloud.desk('report',kind=KIND,data=data)
            if not isinstance(accepted,dict) or accepted.get('ok') is not True:raise ValueError('not acknowledged')
            with self.lock:
                self.phase='sent';self.receipt={'at':datetime.now(MSK).isoformat(),'kind':KIND}
                return {'ok':True,'receipt':dict(self.receipt)}
        except Exception:
            with self.lock:self.phase='send_error';self.error='База не подтвердила приём. Сводка сохранена на этом ПК.'
            return {'error':self.error}
