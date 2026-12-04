"""One-shot guest actions on an existing native reservation. No unlock, logout or power API."""
import os
import re
import time

from .services import ApiError
from .native_bookings import gizmo_timestamp, linked_users, overlaps, timestamp, utcnow


def number(value):
    # Bool, floats, ambiguous strings and missing identity aren't valid Gizmo IDs.
    if type(value) is int and value > 0:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal() and int(value) > 0:
        return int(value)
    return None


def session_relation(rows, host_number, host_id, uid):
    """idle, own, other, elsewhere, or unknown. Never move an existing account to this host."""
    own, other, elsewhere = 0, 0, 0
    for row in rows:
        if not isinstance(row, dict):
            return "unknown"
        hid, n, user = number(row.get("hostId")), number(row.get("hostNumber")), number(row.get("userId"))
        if hid is None and n is None:
            return "unknown"
        on_seat = hid == host_id or n == int(host_number)
        if on_seat and ((hid is not None and hid != host_id) or (n is not None and n != int(host_number))):
            return "unknown"
        if on_seat:
            if user is None:
                return "unknown"
            if user == uid:
                # The club's authoritative activeinfo identifies the physical seat by its number.
                if n != int(host_number):
                    return "unknown"
                own += 1
            else:
                other += 1
        elif user == uid:
            elsewhere += 1
        elif user is None:
            # There is no way to exclude this being the same account on a different seat.
            return "unknown"
    if own + other > 1 or own + elsewhere > 1:
        return "unknown"
    return "own" if own else "other" if other else "elsewhere" if elsewhere else "idle"


def bound(worker, job, row, host_id, inactive=False):
    """Reject manual, modified, paid, group and inconsistent records. Never touch another seat."""
    uid = job["gizmo_user_id"]
    if not isinstance(row, dict) or type(row.get("id")) is not int or row["id"] != job["gizmo_id"]:
        return False
    if any(v for k, v in row.items() if any(word in k.lower() for word in
           ("price", "deposit", "payment", "paid", "charge", "refund"))):
        return False
    if row.get("users") != [{"userId": uid}] or not isinstance(row.get("hosts"), list) or len(row["hosts"]) != 1:
        return False
    seat = row["hosts"][0]
    if not isinstance(seat, dict) or seat.get("hostId") != host_id or seat.get("preferedUserId") not in (None, 0, uid):
        return False
    if inactive:
        if row.get("status") != 1 - worker.active_status:
            return False
        row = dict(row, status=worker.active_status)
    return worker.verify(row, job, host_id)


def physical_id(worker, job):
    ids = [h.get("id") for h in worker.gizmo.hosts() if str(h.get("number")) == job["host_id"] and not h.get("isDeleted")]
    return ids[0] if len(ids) == 1 and type(ids[0]) is int and ids[0] > 0 else None


def guest_account(worker, uid):
    user = worker.gizmo.user(uid)
    if type(user.get("id")) is not int or user["id"] != uid or user.get("isDeleted") or user.get("isDisabled"):
        return False
    group = user.get("userGroupId")
    if type(group) is not int or group <= 0:
        return False
    if group == int(os.getenv("GUEST_USER_GROUP_ID", "3")):
        return True
    from .registration import adult_group
    return group == adult_group(worker.gizmo)


def free_now(worker, job, hid):
    host = worker.gizmo.host(hid)
    if (not isinstance(host, dict) or host.get("id") != hid or host.get("isDeleted")
            or str(host.get("number")) != job["host_id"] or host.get("state") != 0):
        return False
    return session_relation(worker.gizmo.sessions(), job["host_id"], hid, job["gizmo_user_id"]) == "idle"


def compatible(worker, job, hid):
    """Source-of-truth calendar includes manual reservations added after DB/UI last observed."""
    now = utcnow()
    target_end = timestamp(job["ends_at"])
    if target_end <= now:
        return False
    sampled, by_number, rows = worker.observe()
    if by_number.get(job["host_id"]) != hid or not any(h["host_id"] == job["host_id"] and
            h["status"] == "free" for h in sampled["hosts"]):
        return False
    own = [r for r in rows if r["id"] == job["gizmo_id"]]
    if len(own) != 1 or not bound(worker, job, own[0], hid):
        return False
    for r in rows:
        if r["id"] == job["gizmo_id"] or not r.get("hosts"):
            continue
        if overlaps(now, target_end, gizmo_timestamp(r["date"]), gizmo_timestamp(r["endDate"])) and (
            any(number(h.get("hostId")) == hid for h in r["hosts"]) or job["gizmo_user_id"] in linked_users(r)
        ):
            return False
    return True


def process_remote(worker, job):
    # Accept only configured gaming PCs. The server independently checks the hall, current
    # mapping, club switch, authenticated booking owner and fresh worker before permitting a call.
    if not isinstance(job.get("host_id"), str) or not re.fullmatch(r"1[1-5]|2[1-5]|10[1-6]|20[1-8]|30[1-4]|40[1-2]", job["host_id"]):
        return
    ref = {"id": job["id"], "token": job["token"]}
    permit = lambda op: worker.server(op, **ref).get("ok") is True
    path = f"reservations/{job['gizmo_id']}"
    phase = job["phase"]
    hid = physical_id(worker, job)
    if phase == "queued":
        # Errors here precede any mutation; a queued intent has a short independent server TTL.
        if (hid is None or not guest_account(worker, job["gizmo_user_id"]) or not compatible(worker, job, hid)
                or not free_now(worker, job, hid)):
            worker.server("remote_reject", **ref, message="ПК или аккаунт сейчас недоступен. Бронь сохранена")
            return
        started = time.monotonic()
        if not permit("remote_login_permit"):
            return
        # The durable intent is written BEFORE the only possible official login call. No automatic replay.
        if (not compatible(worker, job, hid) or not bound(worker, job, worker.gizmo.request("GET", path), hid) or not free_now(worker, job, hid)
                or timestamp(job["ends_at"]) <= utcnow() or time.monotonic() - started > 8):
            worker.server("remote_unsent", **ref, message="Статус изменился. Вход не отправлен, бронь сохранена")
            return
        worker.gizmo.login(job["gizmo_user_id"], hid)
        return  # Do not infer success from the HTTP status. Next poll publishes occupancy first.
    if hid is None or phase not in ("login_sent", "login_unknown", "remove_sent", "remove_unknown"):
        return
    row = worker.gizmo.request("GET", path)
    if phase in ("remove_sent", "remove_unknown"):
        # A lost response after the only status change: observe only. No repeated POST.
        if bound(worker, job, row, hid, inactive=True):
            permit("remote_done")
        return
    uid = job["gizmo_user_id"]
    if (not bound(worker, job, row, hid) or timestamp(job["ends_at"]) <= utcnow() or
            session_relation(worker.gizmo.sessions(), job["host_id"], hid, uid) != "own"):
        return
    started = time.monotonic()
    if not permit("remote_remove_permit"):
        return
    if (not bound(worker, job, worker.gizmo.request("GET", path), hid)
            or session_relation(worker.gizmo.sessions(), job["host_id"], hid, uid) != "own"
            or timestamp(job["ends_at"]) <= utcnow() or time.monotonic() - started > 8):
        return  # Cannot prove the previous attempt wasn't sent after restart: read-back only.
    worker.gizmo.request("POST", f"{path}/status/{1-worker.active_status}")
    if bound(worker, job, worker.gizmo.request("GET", path), hid, inactive=True):
        permit("remote_done")


def probe_cancel(worker, job):
    hid = physical_id(worker, job)
    if hid and bound(worker, job, worker.gizmo.request("GET", f"reservations/{job['gizmo_id']}"), hid, inactive=True):
        worker.server("self_cancel_done", id=job["id"], gizmo_id=job["gizmo_id"])


def cancel_owned(worker, job):
    # No reader error before the one-shot permit should force a person to repair a booking.
    try:
        return _cancel_owned(worker, job)
    except ApiError:
        return {"status": "confirmed", "message": "Нет связи с клубом. Бронь сохранена, попробуй отменить ещё раз"}


def _cancel_owned(worker, job):
    """Cancellation is a change to this reservation only, never a command to the PC."""
    hid = physical_id(worker, job)
    path = f"reservations/{job['gizmo_id']}"
    if hid is None:
        return {"status": "review", "message": "Привязка ПК изменилась. Статус брони не меняли"}
    row = worker.gizmo.request("GET", path)
    if bound(worker, job, row, hid, inactive=True):
        return {"status": "cancelled"}
    if not bound(worker, job, row, hid):
        return {"status": "review", "message": "Бронь изменилась в клубе. Статус не меняли"}
    if timestamp(job["ends_at"]) <= utcnow():
        return {"status": "confirmed", "message": "Время брони уже закончилось"}
    # Starting or cancelling somebody's play is never part of cancel. An unambiguously OTHER player
    # on the seat does not prevent dropping our own calendar entry.
    started = time.monotonic()
    if worker.server("permit", id=job["id"]).get("ok") is not True:
        raise ApiError("Устарела команда отмены")
    row = worker.gizmo.request("GET", path)
    if not bound(worker, job, row, hid):
        return {"status": "review", "message": "Бронь изменилась в клубе. Статус не меняли"}
    relation = session_relation(worker.gizmo.sessions(), job["host_id"], hid, job["gizmo_user_id"])
    if relation == "own":
        return {"status": "confirmed", "message": "Ты уже играешь на этом ПК. Отмена не завершает сеанс"}
    if relation == "unknown" or time.monotonic() - started > 8:
        return {"status": "confirmed", "message": "Не удалось уточнить статус ПК. Попробуй ещё раз"}
    # Lost permit/ack is ambiguous. Persist intent, make at most one official status change,
    # and keep the original reservation busy until we see it inactive.
    try:
        if worker.server("self_cancel_permit", id=job["id"], gizmo_id=job["gizmo_id"]).get("ok") is not True:
            return {"status": "review", "message": "Уточняем результат отмены в Gizmo"}
        if (time.monotonic() - started > 8 or not bound(worker, job, worker.gizmo.request("GET", path), hid)
                or session_relation(worker.gizmo.sessions(), job["host_id"], hid, job["gizmo_user_id"]) in ("own", "unknown")
                or timestamp(job["ends_at"]) <= utcnow() or time.monotonic() - started > 8):
            # We know no POST was attempted, so unrecord only this confirmed-not-sent intent.
            if worker.server("self_cancel_unsent", id=job["id"], gizmo_id=job["gizmo_id"]).get("ok") is True:
                return {"status": "confirmed", "message": "Статус изменился. Отмена не отправлена, бронь сохранена"}
            return {"status": "review", "message": "Уточняем результат отмены в Gizmo"}
        worker.gizmo.request("POST", f"{path}/status/{1-worker.active_status}")
        if bound(worker, job, worker.gizmo.request("GET", path), hid, inactive=True):
            return {"status": "cancelled"}
    except Exception:
        pass
    return {"status": "review", "message": "Уточняем результат отмены в Gizmo. Запрос не дублируем"}
