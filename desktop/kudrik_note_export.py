"""Local-only, in-memory review of masked guest-note wording. No cloud, filesystem, or logs.
The bridge must restrict *all* methods to the trusted station. The caller chooses a local
file after explicit review. Masking catches common patterns; it is not anonymisation.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
import hashlib
import json
import re
import secrets
import threading
import unicodedata

from .club_stats import GUEST_GROUPS
from .tbank import MSK, _date

FIRST = date(2026, 4, 1)
PAGE_SIZE = 25
MAX_ACCOUNTS = 50000
MAX_NOTES = 100000
MAX_BYTES = 15 * 1024 * 1024
MAX_NOTE = 10000
MAX_ACTIVE_SECONDS = 60 * 45
MASK = '[скрыто]'
COVER = ('account_sets_failed','accounts_total','accounts_read','accounts_failed','accounts_skipped',
         'notes_invalid','notes_deleted','notes_outside','notes_automatic_excluded','notes_duplicates',
         'notes_conflicting','notes_oversize','notes_masked','notes_capacity_skipped')
PARTIAL = ('account_sets_failed','accounts_failed','accounts_skipped','notes_invalid','notes_conflicting',
           'notes_oversize','notes_capacity_skipped')

# A password or private key can span multiple words/lines. Hide that record rather than
# trying to guess where its secret ends. URL credentials/fragments are never kept.
SENSITIVE = re.compile(r'(?i)\b(?:парол\w*|password\w*|passw[do]\w*|pin(?:\s*[- ]?код)?|пин(?:\s*[- ]?код)?|'
    r'токен\w*|access[_ -]?token|refresh[_ -]?token|api[_ -]?(?:key|token)|client[_ -]?secret|secret[_ -]?key|'
    r'\w*secret\b(?=\s*[:=])|(?:token|pass|cookie|pwd)\b(?=\s*[:=])|authorization|bearer|otp|2fa|ключ\s+(?:доступа|api)|'
    r'код\s+(?:входа|доступа|подтверждения|из\s+смс)|(?:смс|sms)[- ]?код|seed\s+phrase|private\s+key)\b')
PATTERNS = tuple(re.compile(x,re.I) for x in (
    r'(?<![\w.!#$%&\x27*+/=?^`{|}~-])[\w.!#$%&\x27*+/=?^`{|}~-]{1,160}@[\w.-]{1,240}\.[\w-]{2,24}',
    r'(?:[a-z][a-z0-9+.-]*://|mailto:|tel:|www\.|(?:t|vk|wa)\.me/|телеграм\.рф/)[^\s<>«»\"\x27]+',
    r'(?<![\w/])(?:(?:[\w-]{1,63}\.){1,8}[a-zа-яё]{2,24})(?::\d+)?(?:/[^\s<>«»\"\x27]*)?(?!\w)',
    r'(?<!\w)(?:[A-Za-z]:\\|\\\\[^\\\s]+\\|/(?:Users|home|var|private|workspace)/)[^\s\r\n;«»]+',
    r'\b(?:STEAM_[0-5]:[01]:\d{1,15}|STEAMID(?:64)?\s*[:=]?\s*\d+|steam:\w{7,}|vk\.com/\w+|id\d{5,})\b',
    r'(?<!\w)@[\w.\-]{2,64}', r'(?<!\w)\{?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}?(?!\w)',
    r'(?<!\w)(?:\d{1,3}\.){3}\d{1,3}(?!\w)', r'(?<!\w)(?:[\da-f]{2}[:-]){5}[\da-f]{2}(?!\w)',
    r'\b(?:sk[-_](?:live[-_])?|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)[\w.=-]{8,}',
    r'(?<!\w)\d{6,16}:[\w-]{16,}',
    r'(?<!\w)(?:\+\d(?:[ \u00a0.()-]{0,4}\d){6,16}|\(?\d(?:[ \u00a0.()-]{0,4}\d){9,18}|\d{3}[- ]\d{2}[- ]\d{2})(?!\d)',
    r'(?<!\w)\d{7,}(?!\w)', r'(?<!\w)#[\da-zа-я_\-]*\d[\da-zа-я_\-]*(?!\w)',
    r'\b(?:user[_ -]?id|guest[_ -]?id|profile[_ -]?id|account[_ -]?id|id|uid|айди|идентификатор|'
    r'логин|login|username|ник(?:нейм)?|почта|e-?mail|телефон|тел\.)\s*[:=#№ -]*[\w@.+\-]{1,120}',
    r'\b(?:паспорт\w*|снилс|инн|фио|адрес|address|iban|номер\s+(?:карты|сч[её]та|паспорта))\s*[:=№#]\s*[^\r\n;]{1,240}',
    r'(?<!\w)[a-z0-9_/+=-]{24,}(?!\w)',
))

def _mask(s, aliases):
    original=s
    # Remove control/format characters (including bidi controls) that disguise fields or
    # links. Do not normalize spacing, spelling, punctuation, or line breaks otherwise.
    s=''.join(c for c in s if c in '\n\r\t' or unicodedata.category(c) not in ('Cc','Cf','Cs'))
    secret=SENSITIVE.search(s)
    if secret:
        # Keep the preceding genuine staff wording only for an unambiguous "label: value"
        # field. For bare mentions, a key or password might have appeared *before* the label.
        if not re.match(r'[ \t]*[:=]',s[secret.end():]):return MASK,True
        s=s[:secret.start()]+MASK
    for rx in PATTERNS: s=rx.sub(MASK,s)
    if aliases:
        pattern='|'.join(re.escape(a) for a in aliases)
        s=re.sub(r'(?<!\w)(?:'+pattern+r')(?!\w)',MASK,s,flags=re.I)
    return s,s!=original

def _aliases(row):
    fields=('username','firstName','lastName','middleName','email','mobilePhone','phone')
    return {v.strip() for key in fields if isinstance((v:=row.get(key)),str) and 2<=len(v.strip())<=200}

def _rows(data,key):
    if isinstance(data,dict):
        if data.get('nextCursor') or data.get('hasMore') is True:raise ValueError('incomplete')
        data=data.get(key,data.get('data',data.get('result')))
    if not isinstance(data,list):raise ValueError('rows')
    return data

def _day(v):
    if not isinstance(v,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',v):raise ValueError('date')
    return date.fromisoformat(v)

def _okid(v):return type(v) is int and v>0

class _Cancelled(Exception):pass

class NotesExport:
    def __init__(self,gizmo,stopping=lambda:False):
        self._g=gizmo;self._stopping=stopping;self._lock=threading.RLock()
        self._generation=0;self._thread=None;self._timer=None
        self._reset()

    def _reset(self,phase='idle'):
        if self._timer:self._timer.cancel();self._timer=None
        self._rows=[];self._reviewed=set();self._token='';self._phase=phase;self._error='';self._done=0;self._total=0
        self._from='';self._through='';self._auto=True;self._cover=dict.fromkeys(COVER,0)

    def _expire(self,gen):
        with self._lock:
            if self._generation==gen and self._phase=='ready':
                self._generation+=1;self._reset('idle')

    def state(self):
        with self._lock:
            return dict(phase=self._phase,token=self._token,done=self._done,total=self._total,
                from_date=self._from,through=self._through,include_auto=self._auto,count=len(self._rows),
                pages=(len(self._rows)+PAGE_SIZE-1)//PAGE_SIZE,page_size=PAGE_SIZE,
                partial=any(self._cover[k] for k in PARTIAL),coverage=dict(self._cover),error=self._error)

    def clear(self):
        with self._lock:self._generation+=1;self._reset()
        return {'ok':True}

    def cancel(self):
        with self._lock:
            if self._phase=='collecting':self._generation+=1;self._reset('cancelled')
        return {'ok':True}

    def prepare(self,from_date,through,include_auto=True):
        try:
            fr,to=_day(from_date),_day(through)
            if not (FIRST<=fr<=to<datetime.now(MSK).date()) or type(include_auto) is not bool:raise ValueError('date')
        except (ValueError,TypeError):return {'error':'Выберите завершённые дни начиная с 1 апреля 2026 (МСК).'}
        with self._lock:
            if self._thread and self._thread.is_alive():return {'error':'Предыдущий сбор ещё завершается.'}
            self._generation+=1;gen=self._generation;self._reset('collecting')
            self._from=from_date;self._through=through;self._auto=include_auto
            self._thread=threading.Thread(target=self._collect,args=(gen,fr,to,include_auto),daemon=True);self._thread.start()
        return {'ok':True}

    def _collect(self,gen,fr,to,auto):
        def check():
            if self._stopping() or self._generation!=gen:raise _Cancelled()
        def get(path,key,params=None):
            check()
            return _rows(self._g.request('GET',path,params=params or {},timeout=(3,25)),key)
        cov=dict.fromkeys(COVER,0)
        try:
            groups={r['id'] for r in get('usergroups','groups') if isinstance(r,dict) and _okid(r.get('id'))
                    and str(r.get('name','')).strip().casefold() in GUEST_GROUPS}
            if not groups:raise ValueError('no guest groups')
            aliases={};blocked=set()
            for deleted in ('false','true'):
                try:
                    directory=get('users','users',{'IsDeleted':deleted})
                    for u in directory:
                        if not isinstance(u,dict) or not _okid(u.get('id')) or not _okid(u.get('userGroupId')):
                            cov['accounts_skipped']+=1;continue
                        uid=u['id']
                        if u['userGroupId'] not in groups:blocked.add(uid);continue
                        aliases.setdefault(uid,set()).update(_aliases(u))
                    del directory
                except _Cancelled:raise
                except Exception:cov['account_sets_failed']+=1
            if cov['account_sets_failed']==2:raise ValueError('no directory')
            for uid in blocked:aliases.pop(uid,None)
            uids=sorted(aliases);cov['accounts_total']=len(uids)
            cov['accounts_skipped']+=max(0,len(uids)-MAX_ACCOUNTS);uids=uids[:MAX_ACCOUNTS]
            with self._lock:
                check();self._total=len(uids);self._cover=cov.copy()
            result=[];bytes_used=0
            def run(uid):
                try:notes=get('users/%d/note'%uid,'notes')
                except _Cancelled:raise
                except Exception:return None
                local=dict.fromkeys(COVER,0);seen={};ignored=set();kept_bytes=0
                if len(notes)>50000:
                    local['notes_capacity_skipped']=len(notes);return [],local
                aliases_for_uid=sorted(aliases.get(uid,()),key=len,reverse=True)
                for n in notes:
                    check()
                    if (not isinstance(n,dict) or not _okid(n.get('id')) or
                        n.get('userId') is not None and (not _okid(n['userId']) or n['userId']!=uid)):
                        local['notes_invalid']+=1;continue
                    nid=n['id']
                    if n.get('isDeleted'):
                        local['notes_deleted']+=1;ignored.add(nid);seen.pop(nid,None);continue
                    if nid in ignored:continue
                    txt=n.get('text')
                    if not isinstance(txt,str) or not txt.strip():local['notes_invalid']+=1;continue
                    if len(txt)>MAX_NOTE:local['notes_oversize']+=1;ignored.add(nid);seen.pop(nid,None);continue
                    at=None
                    try:at=_date(n.get('createdTime'))
                    except (OverflowError,ValueError,TypeError):pass
                    if not at:local['notes_invalid']+=1;continue
                    if not (fr<=at.date()<=to):local['notes_outside']+=1;continue
                    if not auto and txt.lstrip().casefold().startswith('автоматически (1shot desk):'):
                        local['notes_automatic_excluded']+=1;continue
                    sig=hashlib.sha256((at.isoformat()+'\x00'+txt).encode('utf-8','surrogatepass')).digest()
                    if nid in seen:
                        local['notes_duplicates']+=1
                        if seen[nid][0]!=sig:
                            local['notes_conflicting']+=1;ignored.add(nid);seen.pop(nid,None)
                        continue
                    s,masked=_mask(txt,aliases_for_uid)
                    if not s.strip():local['notes_invalid']+=1;continue
                    kept_bytes+=len(s.encode('utf-8'))+70
                    if kept_bytes>MAX_BYTES:
                        local['notes_capacity_skipped']+=1;continue
                    seen[nid]=(sig,at.date().isoformat(),s,masked)
                return [(v[1],v[2],v[3]) for v in seen.values()],local
            # Only four in-flight GETs; state holds no raw note or guest identifier.
            with ThreadPoolExecutor(max_workers=4) as pool:
                for start in range(0,len(uids),4):
                    check()
                    for i,res in enumerate(pool.map(run,uids[start:start+4]),start+1):
                        check()
                        if res is None:cov['accounts_failed']+=1
                        else:
                            cov['accounts_read']+=1
                            records,local=res
                            for k,n in local.items():cov[k]+=n
                            for day,txt,masked in records:
                                size=len(txt.encode('utf-8'))+70
                                if len(result)>=MAX_NOTES or bytes_used+size>MAX_BYTES:
                                    cov['notes_capacity_skipped']+=1;continue
                                result.append((day,txt,masked));bytes_used+=size;cov['notes_masked']+=int(masked)
                        with self._lock:
                            check();self._done=i;self._cover=cov.copy()
            if uids and cov['accounts_read']==0:raise ValueError('no notes reachable')
            # Within a date ordering must not leak grouping by source account.
            result.sort(key=lambda r:(r[0],r[1]),reverse=True)
            with self._lock:
                check();self._rows=result;self._cover=cov;self._token=secrets.token_urlsafe(24);self._phase='ready'
                self._timer=threading.Timer(MAX_ACTIVE_SECONDS,self._expire,args=(gen,));self._timer.daemon=True;self._timer.start()
        except _Cancelled:
            with self._lock:
                if self._generation==gen:self._reset('cancelled')
        except Exception:
            with self._lock:
                if self._generation==gen:
                    self._rows=[];self._reviewed=set();self._token='';self._cover=cov;self._phase='error'
                    self._error='Не удалось прочитать группы гостей или их заметки. Проверьте подключение к Gizmo.'

    def _valid(self,token):
        return self._phase=='ready' and isinstance(token,str) and bool(self._token) and token.isascii() and len(token)==len(self._token) and secrets.compare_digest(token,self._token)

    def page(self,token,page_number):
        with self._lock:
            n=(len(self._rows)+PAGE_SIZE-1)//PAGE_SIZE
            if not self._valid(token) or type(page_number) is not int or not 0<=page_number<max(1,n):
                return {'error':'Просмотр устарел. Соберите заметки ещё раз.'}
            start=page_number*PAGE_SIZE
            self._reviewed.add(page_number)
            return {'page':page_number,'pages':n,'rows':[dict(index=i,date=d,text=s,masked=m)
                    for i,(d,s,m) in enumerate(self._rows[start:start+PAGE_SIZE],start)]}

    def freeze(self,token,selected_indices):
        with self._lock:
            if not self._valid(token):raise ValueError('Просмотр устарел. Соберите заметки ещё раз.')
            if (not isinstance(selected_indices,list) or not 0<len(selected_indices)<=len(self._rows) or
                any(type(i) is not int or not 0<=i<len(self._rows) or i//PAGE_SIZE not in self._reviewed for i in selected_indices) or
                len(set(selected_indices))!=len(selected_indices)):
                raise ValueError('Выберите проверенные заметки в текущем просмотре.')
            subset=[]
            for i in sorted(selected_indices):
                d,s,_=self._rows[i];subset.append({'date':d,'text':s})
            payload={'period':{'from':self._from,'through':self._through,'timezone':'Europe/Moscow','include_marked_automatic':self._auto},
                     'coverage':dict(self._cover),'partial':any(self._cover[k] for k in PARTIAL),
                     'available':len(self._rows),'selected':len(subset),'notes':subset}
            blob=json.dumps(payload,ensure_ascii=False,indent=2).encode('utf-8')
            if len(blob)>MAX_BYTES:raise ValueError('Файл больше 15 МБ. Выберите меньше записей или сократите период.')
            return blob
