"""Reception-created native reservations. No legacy holds or seat/session control."""
import re
import uuid
from datetime import timedelta

from .native_bookings import GIZMO_TIMEZONE, gizmo_timestamp, linked_users, overlaps, timestamp, utcnow
from .services import ApiError

HALL_PC = re.compile(r"(?:1[1-5]|2[1-5]|10[1-6]|20[1-8]|30[1-4]|40[1-2])")
MARKER = re.compile(r"^1SHOT Desk request=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?: · (.{1,60}))?$")
REVIEW = 'Gizmo не подтвердил результат. Не создавайте повторно: проверьте бронь в Gizmo Manager.'
JOURNAL = "native-manual-intents-v1"


def note_details(note):
    found = MARKER.fullmatch(str(note or ''))
    return (found[1], found[2] or 'Гость') if found else (None, None)


def valid_receipt_id(value):
    if type(value) is str and value.isdecimal() and len(value)<=11:
        value = int(value)
    return value if type(value) is int and value > 0 else None


class ManualNativeBookings:
    def __init__(self, native, store, guard):
        self.native, self.store, self.guard = native, store, guard
        self.gizmo = native.gizmo

    def _active(self):
        self.guard()
        if self.native.server("mode").get("enabled") is not True:
            raise ApiError('Расписание Gizmo недоступно на этом Desk')
        self.guard()

    def _journal(self):
        # Retain unresolved writes until their scheduled end, and receipts for recent retries.
        current = self.store.get(JOURNAL,{})
        cutoff = utcnow() - timedelta(days=1)
        return {key:value for key,value in current.items() if timestamp(value["end"])>cutoff}

    @staticmethod
    def _shape(row, entry, status, *, linked=True):
        if not isinstance(row, dict) or row.get("status") != status or row.get("note") != entry["note"]:
            return False
        phone = re.sub(r"[^+0-9]","", str(row.get("contactPhone") or ""))
        if entry["phone"] and phone != entry["phone"]:
            return False
        uid = entry["uid"]
        row_owner = row.get("userId") or None
        users = {u.get("userId") for u in row.get("users") or []} - {None,0}
        seats = row.get("hosts")
        allowed = {uid} if uid else set()
        if row_owner != uid or users - allowed or (linked and users != allowed):
            return False
        return (
            isinstance(seats,list) and len(seats)==1 and seats[0].get("hostId")==entry["physical"] and
            seats[0].get("preferedUserId") in (0,None,uid) and gizmo_timestamp(row["date"])==timestamp(entry["start"]) and
            gizmo_timestamp(row["endDate"])==timestamp(entry["end"]))

    def _conflict(self, entry, rows, own_id=None):
        for row in rows:
            if row["id"] == own_id or not row.get("hosts"):
                continue
            if (entry["physical"] in [h["hostId"] for h in row["hosts"]] or entry["uid"] and entry["uid"] in linked_users(row)) and overlaps(
                timestamp(entry["start"]),timestamp(entry["end"]),gizmo_timestamp(row["date"]),gizmo_timestamp(row["endDate"])):
                return True
        return False

    def create(self, host, starts_at, guest_name, request_id, ends_at=None, uid=None, phone=None):
        """One irreversible request per UUID. After ambiguous responses we read, never re-send."""
        key = str(uuid.UUID(str(request_id)))
        if not isinstance(host,str) or not HALL_PC.fullmatch(host):
            raise ValueError('Выберите игровой ПК, а не PS5')
        start=timestamp(starts_at)
        end=timestamp(ends_at) if ends_at else start+timedelta(hours=1)
        if not timedelta(minutes=30)<=end-start<=timedelta(hours=6) or start.second or start.microsecond or end.second or end.microsecond:
            raise ValueError('Укажите длительность от 30 минут до 6 часов')
        if uid is not None and (type(uid) is not int or uid<1):
            raise ValueError('Выберите действительный аккаунт гостя')
        name=' '.join(str(guest_name or '').split()).strip()[:60] or 'Гость'
        contact=re.sub(r"[() \-]","",str(phone or '').strip())
        if contact and not re.fullmatch(r"\+?[0-9]{7,15}",contact):
            raise ValueError('Введите телефон гостя или оставьте поле пустым')
        entry=dict(host=host,start=start.isoformat(),end=end.isoformat(),uid=uid,phone=contact,note='1SHOT Desk request='+key+' · '+name)
        with self.native.action_lock:
            self._active()
            journal=self._journal()
            earlier=journal.get(key)
            if earlier and any(earlier.get(f)!=v for f,v in entry.items()):
                raise ValueError('Запрос уже использован для другой брони')
            if earlier:
                # The verified receipt may later be cancelled: do not resurrect that booking.
                if earlier.get("status")=="confirmed":
                    return dict(ok=True,booking_id=earlier["gizmo_id"],already_submitted=True)
                entry=earlier
            else:
                now=utcnow()
                if not now<start<=now+timedelta(days=7):
                    raise ValueError('Выберите будущий интервал в ближайшие 7 дней')
                if any(old.get("status")=="uncertain" and (old["host"]==host or uid and old["uid"]==uid)
                       and overlaps(start,end,timestamp(old["start"]),timestamp(old["end"])) for old in journal.values()):
                    return dict(ok=False,error=REVIEW,review=True)
                if len(journal)>=4000:
                    raise ApiError('Журнал броней заполнен. Проверьте незавершённые заявки')
            snapshot, ids, rows=self.native.observe()
            physical=ids.get(host)
            if earlier:
                existing=[r for r in rows if r.get("note")==entry["note"] and self._shape(r,entry,self.native.active_status)]
                if len(existing)==1 and not self._conflict(entry,rows,existing[0]["id"]):
                    return self._confirm(key,journal,entry,existing[0]["id"])
                return dict(ok=False,error=REVIEW,review=True)
            seat=next((x for x in snapshot["hosts"] if x["host_id"]==host),None)
            if physical is None or seat is None or seat["status"]!="free":
                raise ValueError('ПК сейчас занят или недоступен. Выберите свободный ПК')
            entry["physical"]=physical
            if self._conflict(entry,rows):
                raise ValueError('В это время уже есть бронь на ПК или аккаунт')
            if uid:
                user=self.gizmo.user(uid)
                if user.get("isDisabled") or user.get("isDeleted"):
                    raise ValueError('Аккаунт гостя отключён')
            if start<=utcnow():
                raise ValueError('Время начала уже прошло')
            self.guard()
            live=self.gizmo.host(physical)
            players,restarting=self.native.bridge.players_and_restarting()
            if live.get("state")!=0 or live.get("isDeleted") or str(live.get("number"))!=host or host in players or host in restarting:
                raise ValueError('ПК только что заняли или он недоступен')
            self.guard()
            entry.update(status="uncertain",sent_at=utcnow().isoformat())
            journal[key]=entry
            self.store.set(JOURNAL,journal)  # Durable before the only Gizmo write.
            try:
                payload={"Date":start.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(timespec="seconds"),
                    "Duration":int((end-start).total_seconds())//self.native.unit_seconds,
                    "Hosts[0].HostId":physical,"Note":entry["note"]}
                if contact:payload["ContactPhone"]=contact
                if uid:payload["UserId"]=uid;payload["Users[0].UserId"]=uid
                raw=self.gizmo.request("PUT","reservations",params=payload)
                rid=valid_receipt_id(raw.get("id") if isinstance(raw,dict) else raw)
                if not rid:return dict(ok=False,error=REVIEW,review=True)
                path=f"reservations/{rid}"
                row=self.gizmo.request("GET",path)
                if row.get("id")!=rid:return dict(ok=False,error=REVIEW,review=True)
                if uid and self._shape(row,entry,self.native.active_status,linked=False) and not self._shape(row,entry,self.native.active_status):
                    self.guard()
                    self.gizmo.request("PUT",f"{path}/users/{uid}")
                    row=self.gizmo.request("GET",path)
                if row.get("id")!=rid or not self._shape(row,entry,self.native.active_status):
                    return dict(ok=False,error=REVIEW,review=True)
                _,_,observed=self.native.observe()
                if self._conflict(entry,observed,rid):
                    return dict(ok=False,error=REVIEW,review=True)
                return self._confirm(key,journal,entry,rid)
            except Exception:
                return dict(ok=False,error=REVIEW,review=True)

    def reviews(self):
        rows=[]
        for key,row in self._journal().items():
            if row["status"]!="uncertain" and not row.get("resolved_at"):
                continue
            rows.append(dict(id=key,host_id=row["host"],starts_at=row["start"],ends_at=row["end"],
                source="desk_manual",status="resolved" if row.get("resolved_at") else "review",
                reason="Не подтверждено создание брони со стойки",evidence=row.get("evidence"),
                evidence_at=row.get("evidence_at"),updated_at=row.get("updated_at",row.get("sent_at")),
                assignee=row.get("assignee"),history=row.get("history",[]),
                resolved_at=row.get("resolved_at"),resolution=row.get("resolution")))
        return sorted(rows,key=lambda x:(x["status"]=="resolved",x.get("updated_at") or ""),reverse=False)

    def review_action(self,key,action,assignee="",comment=""):
        with self.native.action_lock:
            journal=self._journal()
            original=journal.get(key)
            if not original or original.get("status")!="uncertain":
                return None  # It belongs to the cloud queue, or was already closed.
            row=dict(original)
            now=utcnow()
            at=now.isoformat()
            if action=="assign":
                assignee=" ".join(str(assignee).split())[:60]
                if not assignee:return dict(error="Укажите ответственного")
                row["assignee"]=assignee
                detail="Ответственный: "+assignee
            elif action=="check":
                self._active()
                _,_,observed=self.native.observe()
                exact=[r for r in observed if self._shape(r,row,self.native.active_status)]
                rid=exact[0]["id"] if len(exact)==1 else None
                if rid and not self._conflict(row,observed,rid):
                    code="active"
                    detail="В Gizmo найдена точная действующая запись"
                    row["gizmo_id"]=rid
                else:
                    code="ambiguous"
                    detail="Точная запись не подтверждена. Повторно бронь не отправляем"
                row.update(evidence=detail,evidence_code=code,evidence_at=at)
            elif action=="resolve":
                comment=" ".join(str(comment).split())[:160]
                if not row.get("assignee") or not comment or row.get("evidence_code")!="active" or not row.get("evidence_at") or now-timestamp(row["evidence_at"])>timedelta(minutes=10):
                    return dict(error="Нужны ответственный, свежая сверка точной записи и результат")
                self._active()
                _,_,observed=self.native.observe()
                matching=[r for r in observed if r["id"]==row.get("gizmo_id") and self._shape(r,row,self.native.active_status)]
                if len(matching)!=1 or self._conflict(row,observed,row["gizmo_id"]):
                    return dict(error="Запись изменилась. Сначала обновите сверку")
                row.update(status="confirmed",resolution=comment,resolved_at=at)
                detail=comment
            else:
                return dict(error="Неизвестная операция")
            row["updated_at"]=at
            row["history"]=[*row.get("history",[])[-19:],dict(action=action,at=at,comment=detail)]
            journal[key]=row
            self.store.set(JOURNAL,journal)
            return dict(ok=True,message=detail)

    def _confirm(self,key,journal,entry,rid):
        journal[key]={**entry,"status":"confirmed","gizmo_id":rid}
        self.store.set(JOURNAL,journal)
        return dict(ok=True,booking_id=rid)

    def cancel(self,rid,host,starts_at,ends_at):
        """Only Desk-created, single-seat reservations. Non-Desk rows stay on their original path."""
        if type(rid) is not int or rid<1:
            raise ValueError('Некорректный номер брони')
        with self.native.action_lock:
            self._active()
            path=f"reservations/{rid}"
            row=self.gizmo.request("GET",path)
            key,_=note_details(row.get("note"))
            if not key:return None
            if row.get("id")!=rid or not HALL_PC.fullmatch(str(host)) or any(
                v for k,v in row.items() if any(word in k.lower() for word in ("price","deposit","payment","paid","refund","charge"))):
                return dict(ok=False,error='Запись изменилась. Проверьте её в Gizmo Manager')
            matches=[x for x in self.gizmo.hosts() if str(x.get("number"))==host and not x.get("isDeleted")]
            if len(matches)!=1:
                return dict(ok=False,error='ПК изменился. Проверьте бронь в Gizmo Manager')
            uid=row.get("userId") or None
            entry=dict(note=row["note"],uid=uid,phone="",physical=matches[0]["id"],start=starts_at,end=ends_at)
            inactive=1-self.native.active_status
            if self._shape(row,entry,inactive):return dict(ok=True)
            if not self._shape(row,entry,self.native.active_status) or timestamp(ends_at)<=utcnow():
                return dict(ok=False,error='Состояние брони изменилось. Ничего не отменяли')
            if uid:
                from .native_guest_actions import session_relation
                if session_relation(self.gizmo.sessions(),host,entry["physical"],uid) in ("own","unknown"):
                    return dict(ok=False,error='Идёт сеанс гостя или статус неясен. Ничего не отменяли')
            cancel_key="native-manual-cancel:"+str(rid)
            if self.store.get(cancel_key):return dict(ok=False,error=REVIEW,review=True)
            self.guard()
            self.store.set(cancel_key,True)
            try:
                self.gizmo.request("POST",f"{path}/status/{inactive}")
                row=self.gizmo.request("GET",path)
                if row.get("id")==rid and self._shape(row,entry,inactive):
                    return dict(ok=True)
            except Exception:pass
            return dict(ok=False,error=REVIEW,review=True)
