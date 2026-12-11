"""Read-only Gizmo package accounting. Private invoice linkage lives only during collection.

Sales cohort = invoice month in Moscow. Used seconds = lifetime snapshot at lookup,
never session use in the purchase month. Deposits, points, bundled components and
unattributable refunds are not certified cash purchases or complimentary awards.
"""
import math
import re
from collections import defaultdict
from datetime import timedelta, timezone
from decimal import Decimal
from .tbank import _date
from .kudrik_report import Cancelled

ZONES = ('standard', 'vip', 'unknown')
SIZES = ('1h','3h','5h','12h','morning','night','other')
ENUM = {z+'_'+s for z in ZONES for s in SIZES}
COUNT = ('paid_units','free_units','unknown_units','void_units','usage_rows')
MEASURES = ('face_minutes','used_paid_minutes','used_free_minutes','used_unknown_minutes','refund_rub','net_rub')
MAX_PAGES = 160
CASH_METHODS = frozenset(('cash','credit card','debit card','card','bank card','банковская карта','банковские карты',
                           'оплата картой','наличные','наличные деньги','карта','безналичный расчет','эквайринг','сбп','тинькофф','тинькофф банк','т-банк','tinkoff'))
MAX_NUM = 10**12


def valid_package(p):
    if not isinstance(p,dict) or set(p)!=set(COUNT+MEASURES+('tariff',)):return False
    if not isinstance(p['tariff'],str) or p['tariff'] not in ENUM:return False
    return (all(type(p[k]) is int and 0<=p[k]<=MAX_NUM for k in COUNT)
            and all(p[k] is None or (type(p[k]) in (int,float) and math.isfinite(p[k]) and 0<=p[k]<=MAX_NUM) for k in MEASURES))


def _n(v):
    if type(v) not in (int,float) or not math.isfinite(v) or not 0<=v<=MAX_NUM:return None
    return Decimal(str(v))


def _id(v):
    return v if type(v) is int and 0<v<=2**53-1 else None


def _norm(s):
    return ' '.join(s.casefold().replace('ё','е').split()) if isinstance(s,str) else ''


def _sku(s):
    # Return exclusively catalog-independent public labels. Never forward a source name.
    t=_norm(s)
    vip=bool(re.search(r'(?<![а-яa-z])(?:vip|вип)(?![а-яa-z])',t))
    std=bool(re.search(r'(?<![а-яa-z])(?:std|standard|standart|стандарт)(?![а-яa-z])',t))
    zone='vip' if vip and not std else 'standard' if std and not vip else 'unknown'
    if re.search(r'(?<![а-яa-z])(?:утро|morning)(?![а-яa-z])',t):size='morning'
    elif re.search(r'(?<![а-яa-z])(?:ночь|night)(?![а-яa-z])',t):size='night'
    else:
        hours=re.findall(r'(?<![0-9.,])([1-9]\d*)\s*(?:час(?:а|ов)?|ч\.?|hours?|hrs?|h)\b',t)
        size=hours[0]+'h' if len(hours)==1 and hours[0]+'h' in SIZES else 'other'
    return zone+'_'+size


def _page(get,path,params,check):
    cursor=None;seen=set()
    for _ in range(MAX_PAGES):
        check()
        q=dict(params,**{'Pagination.Limit':500})
        if cursor:q['Pagination.Cursor']=cursor
        v=get(path,q)
        if not isinstance(v,dict) or not isinstance(v.get('data'),list): raise ValueError('paged response missing')
        yield from v['data']
        cursor=v.get('nextCursor')
        if not cursor or not v['data']:return
        if not isinstance(cursor,str) or cursor in seen:raise ValueError('cursor invalid')
        seen.add(cursor)
    raise ValueError('page limit')


def _settled(inv,methods):
    total=_n(inv.get('total')); p=inv.get('invoicePayments')
    if total is None or total<=0 or _n(inv.get('outstanding'))!=0 or _n(inv.get('pointsTotal'))!=0 or not isinstance(p,list) or not p:return False
    s=Decimal(0)
    for row in p:
        if not isinstance(row,dict):return False
        val=_n(row.get('amount'))
        if val is None:return False
        if val and (type(row.get('paymentMethodId')) is not int or row['paymentMethodId'] not in methods):return False
        s+=val
    return abs(s-total)<=Decimal('.01')


def _bump(c,k,n=1):
    c[k]=c.get(k,0)+n


def _refund(inv):
    r=inv.get('invoiceRefunds')
    if not isinstance(r,list):return None
    vals=[];seen=set()
    for x in r:
        if not isinstance(x,dict):return None
        a=_n(x.get('amount'));key=_id(x.get('id'))
        if a is None or not key or key in seen:return None
        seen.add(key);vals.append(a)
    return sum(vals,Decimal(0))


def prepare(get,spans,c,check):
    """Build minimal local line index; dates server-filtered + rechecked. Failed months publish no packages."""
    catalog={};methods=set()
    try:
        products=get('products/time')
        if not isinstance(products,list):raise ValueError('catalog')
        for p in products:
            if isinstance(p,dict) and _id(p.get('id')):catalog[p['id']]=_sku(p.get('name'))
    except Cancelled:raise
    except Exception:pass  # explicit invoice.timeProduct below remains authoritative
    try:
        for p in _page(get,'v2.0/paymentmethods',{},check):
            if isinstance(p,dict) and type(p.get('id')) is int and _norm(p.get('name')) in CASH_METHODS:methods.add(p['id'])
    except Cancelled:raise
    except Exception:methods.clear()
    lines={}
    for start,end in spans:
        mon=start.strftime('%Y-%m');batch={};seen=set();bad=0
        q={'DateFrom':start.astimezone(timezone.utc).isoformat(),
           'DateTo':(end-timedelta(microseconds=1)).astimezone(timezone.utc).isoformat(),
           'Expand':['InvoiceLines','InvoicePayments','InvoiceRefunds']}
        try:
            for inv in _page(get,'v2.0/invoices',q,check):
                if not isinstance(inv,dict):bad+=1;continue
                ii=_id(inv.get('id'));at=_date(inv.get('date'))
                if not at or not ii:bad+=1;continue
                if not start<=at<end or ii in seen:continue
                seen.add(ii)
                ils=inv.get('invoiceLines')
                if not isinstance(ils,list):bad+=1;continue
                refund=_refund(inv);paid=_settled(inv,methods)
                for ln in ils:
                    if not isinstance(ln,dict):bad+=1;continue
                    time=ln.get('timeProduct')
                    p=time if isinstance(time,dict) else ln.get('product')
                    pid=_id(p.get('productId')) if isinstance(p,dict) else None
                    if not isinstance(time,dict) and pid not in catalog:continue
                    if not pid:bad+=1;continue
                    li=_id(ln.get('id'));qty=_n(ln.get('quantity'));amount=_n(ln.get('total'))
                    if not li or qty is None or not 0<qty<=100000 or qty!=int(qty):bad+=1;continue
                    key=(ii,li)
                    if key in batch:raise ValueError('duplicate line id')
                    sku=_sku(ln.get('productName'))
                    if sku=='unknown_other':sku=catalog.get(pid,sku)
                    void=inv.get('isVoided') is True or ln.get('isVoided') is True or ln.get('isDeleted') is True
                    evidence=inv.get('isVoided') is False and ln.get('bundleLineId') in (None,0) and _n(ln.get('pointsTotal'))==0
                    # An invoice-level refund with multiple invoice lines has no verifiable allocation.
                    rr=refund if len(ils)==1 or refund==0 else None
                    if rr is not None and (amount is None or rr>amount):rr=None
                    if void:kind='void'
                    elif not evidence or rr is None or rr>0:kind='unknown'
                    elif amount==0 and _n(ln.get('unitPrice'))==0:kind='free'
                    elif amount and paid:kind='paid'
                    else:kind='unknown'
                    net=None
                    if not void and rr is not None and amount is not None and (paid or kind=='free'):net=amount-rr
                    batch[key]=dict(month=mon,sku=sku,uid=_id(inv.get('userId')),kind=kind,qty=int(qty),
                                    refund=rr if not void else None,net=net,usage=None,conflict=False)
            lines.update(batch)
        except Cancelled:raise
        except Exception:_bump(c,'invoice_months_failed')
        _bump(c,'invoice_rows_unusable',bad)
    return lines


def observe(lines,uid,times):
    """Join locally by both invoice and invoice line *and* purchasing account. No fuzzy matching."""
    if not isinstance(times,list):return
    for t in times:
        if not isinstance(t,dict):continue
        row=lines.get((_id(t.get('invoiceId')),_id(t.get('invoiceLineId'))))
        if not row or not uid or row['uid']!=uid or row['kind']=='void':continue
        # The API does not expose a primary key per entitlement. Duplicate join results may
        # be distinct grants on a quantity>1 line: do not guess or silently count twice.
        if row['usage'] is not None:row['conflict']=True;continue
        if t.get('isDeleted') is not False or t.get('isVoided') is not False:row['conflict']=True;continue
        face=_n(t.get('totalSeconds'));used=_n(t.get('usedSeconds'))
        if face is None or used is None or used>face or row['qty']!=1:row['conflict']=True;continue
        row['usage']=(face/60,used/60)


def finish(lines,months,c):
    acc=defaultdict(list)
    for r in lines.values():acc[(r['month'],r['sku'])].append(r)
    for (mon,sku),rs in sorted(acc.items()):
        row={'tariff':sku}
        for kind in ('paid','free','unknown','void'):
            row[kind+'_units']=sum(r['qty'] for r in rs if r['kind']==kind)
        active=[r for r in rs if r['kind']!='void']
        def ok(r):return r['usage'] is not None and not r['conflict']
        covered=[r for r in active if ok(r)]
        row['usage_rows']=len(covered)
        _bump(c,'package_rows_unmatched',len(active)-len(covered))
        _bump(c,'package_usage_conflicts',sum(bool(r['conflict']) for r in active))
        def total(vals):
            vals=list(vals)
            return round(float(sum(vals,Decimal(0))),2) if all(x is not None for x in vals) else None
        # Face minutes are actual entitlement values, not today's catalog guessed backwards.
        row['face_minutes']=total(r['usage'][0] if ok(r) else None for r in active)
        for k in ('paid','free','unknown'):
            row['used_'+k+'_minutes']=total(r['usage'][1] if ok(r) else None for r in active if r['kind']==k)
        row['refund_rub']=total(r['refund'] for r in active)
        row['net_rub']=total(r['net'] for r in active)
        months[mon]['packages'].append(row)
