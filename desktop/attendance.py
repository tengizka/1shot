"""Consume only a proven, zero-cost app booking. Never send a host/session command."""
import time
from datetime import timedelta
from .native_guest_actions import bound, number, session_relation
from .native_bookings import timestamp, utcnow
from .services import ApiError

def instant(value):
    # Unknown timezone is not safe evidence for a destructive historical match.
    if not isinstance(value, str): return None
    try:
        from datetime import datetime
        t = datetime.fromisoformat(value.replace('Z','+00:00'))
        return t if t.tzinfo else None
    except ValueError: return None

def matching_start(row, job, hid, live):
    if not isinstance(row,dict) or number(row.get('userId')) != job['gizmo_user_id']:
        return None
    n, h = number(row.get('hostNumber')), number(row.get('hostId'))
    if (n is None and h is None or 'hostNumber' in row and row['hostNumber'] is not None and n != int(job['host_id'])
            or 'hostId' in row and row['hostId'] is not None and h != hid):
        return None
    when = instant(row.get('startTime') or (row.get('lastLogin') if live else None))
    now=utcnow()
    if not when or not timestamp(job['starts_at']) <= when < timestamp(job['ends_at']) or when > now:
        return None
    if not live:
        end=instant(row.get('endTime'))
        if not end or not when < end <= now: return None
    return when

def history(worker, job, hid):
    # One targeted read; the report can include other guests despite the filter. Inspect locally.
    params={'UserId':job['gizmo_user_id'],'DateFrom':job['starts_at'],'DateTo':min(timestamp(job['ends_at']),utcnow()).isoformat()}
    data=worker.gizmo.request('GET','reports/sessionslog',params=params,timeout=(2,3))
    if isinstance(data,dict):
        if data.get('nextCursor'): return None
        data=data.get('sessions')
    if not isinstance(data,list) or len(data)>1000: return None
    return next((t for row in data if (t:=matching_start(row,job,hid,False))),None)

def consume(worker, job, hid, seen, allow_history, witnessed=None):
    if type(hid) is not int or hid<=0: return
    path=f"reservations/{job['gizmo_id']}"
    ref={'id':job['id'],'gizmo_id':job['gizmo_id']}
    if job.get('pending'):
        if bound(worker,job,worker.gizmo.request('GET',path),hid,inactive=True):
            worker.server('attend_done',**ref)
        return
    proof=None
    if seen is not None and session_relation(seen,job['host_id'],hid,job['gizmo_user_id'])=='own':
        proof=next((t for row in seen if (t:=matching_start(row,job,hid,True))),None)
    if not proof and witnessed is not None:
        proof=witnessed
    if not proof and allow_history:
        proof=history(worker,job,hid)
    if proof is None: return
    # Evidence is about an actual start, not current occupancy. A logout between reads is OK.
    if not bound(worker,job,worker.gizmo.request('GET',path),hid): return
    started=time.monotonic()
    if worker.server('attend_claim',**ref,played_at=proof.isoformat()).get('ok') is not True: return
    row=worker.gizmo.request('GET',path)
    if not bound(worker,job,row,hid) or time.monotonic()-started>8:
        # Definitively no Gizmo write was attempted; only the claimant can release the intent.
        worker.server('attend_unsent',**ref); return
    worker.gizmo.request('POST',f'{path}/status/{1-worker.active_status}')
    if bound(worker,job,worker.gizmo.request('GET',path),hid,inactive=True):
        worker.server('attend_done',**ref)

def poll(worker, jobs, host_ids):
    if not jobs: return
    try: seen=worker.gizmo.sessions()
    except ApiError: seen=None
    # History rotates instead of scanning the club report on every five-second worker tick.
    due=time.monotonic()>=getattr(worker,'_next_attendance_history',0)
    candidates=sorted((j['id'] for j in jobs if not j.get('pending')))
    cursor=getattr(worker,'_last_attendance_id','')
    target=(next((x for x in candidates if x>cursor),candidates[0]) if candidates and due else None)
    if target:
        worker._last_attendance_id=target
        worker._next_attendance_history=time.monotonic()+25
    # No timestamp in activeinfo? Two consecutive same-slot polls can still witness a
    # change from empty to this guest. Never infer arrival from a single snapshot.
    previous=getattr(worker,'_last_attendance_seats',{})
    worker._last_attendance_seats={}
    now=utcnow()
    for job in jobs:
        try:
            hid=host_ids.get(job['host_id']); key=(job['id'],job['gizmo_user_id'],job['host_id'],hid)
            relation=session_relation(seen,job['host_id'],hid,job['gizmo_user_id']) if seen is not None and hid else 'unknown'
            witnessed=None
            if not job.get('pending') and timestamp(job['starts_at'])<=now<timestamp(job['ends_at']):
                was,before=previous.get(key,('unknown',now))
                if relation=='own' and was=='idle' and timedelta(0)<now-before<=timedelta(seconds=15):
                    witnessed=now
                worker._last_attendance_seats[key]=(relation,now)
            consume(worker,job,hid,seen,job['id']==target,witnessed)
        except (ApiError,ValueError,TypeError,KeyError):
            worker.error='Не удалось подтвердить снятие брони в Gizmo; повторно команду не отправляем'
