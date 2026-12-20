"""Read Gizmo's reservation calendar and process native booking jobs on the club network."""

import re
import threading
import time
from datetime import datetime, timedelta, timezone

from .services import ApiError


# The club uses Moscow wall time in Gizmo Manager and in offset-free reservation fields.
GIZMO_TIMEZONE = timezone(timedelta(hours=3), "Europe/Moscow")


def utcnow():
    return datetime.now(timezone.utc)


def timestamp(value, default_zone=timezone.utc):
    when = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return when if when.tzinfo else when.replace(tzinfo=default_zone)


def gizmo_timestamp(value):
    return timestamp(value, GIZMO_TIMEZONE)


def overlaps(start, end, other_start, other_end):
    return start < other_end and other_start < end


def linked_users(row):
    return {row.get("userId"), *(user["userId"] for user in row.get("users") or [])}


class NativeBookings:
    def __init__(self, gizmo, cloud, bridge, active_status, unit_seconds, *, release_on_arrival=False, arrival_pilot_pc=None, attendance_hall=False):
        if active_status not in (0, 1) or unit_seconds not in (1, 60):
            raise ValueError("Проверьте GIZMO_RESERVATION_ACTIVE_STATUS и GIZMO_RESERVATION_UNIT_SECONDS")
        self.gizmo = gizmo
        self.cloud = cloud
        self.bridge = bridge
        self.active_status = active_status
        self.unit_seconds = unit_seconds
        self.attendance_hall = attendance_hall is True
        self.arrival_pilot_pc = arrival_pilot_pc
        self.release_on_arrival = release_on_arrival is True and bool(arrival_pilot_pc)
        self.error = ""
        self.outcome = None
        self.calendar = []
        self.calendar_at = None
        self.guest_names = {}
        self.action_lock = threading.RLock()

    def server(self, operation, **data):
        return self.cloud.desk("native_bookings", operation=operation, data=data)

    def active_reservations(self):
        # Gizmo applies LINQ Skip to an unordered query. Even Skip=0 fails on the club server.
        limit = 3000
        try:
            rows = self.gizmo.request("GET", "reservations", params={
                "Status": self.active_status, "Take": limit,
            })
        except ApiError as error:
            raise ApiError(f"GET /reservations: {error}") from error
        if not isinstance(rows, list) or len(rows) >= limit:
            raise ApiError("Gizmo: список броней неполный или некорректный")
        ids = set()
        for row in rows:
            if (not isinstance(row, dict) or row.get("status") != self.active_status
                    or type(row.get("id")) is not int or row["id"] <= 0 or row["id"] in ids):
                raise ApiError("Gizmo: список броней некорректный или фильтр не поддерживается")
            ids.add(row["id"])
        return rows

    def observe(self):
        observed_at = utcnow()
        hosts = {}
        by_number = {}
        available_ids = {}
        for host in self.gizmo.hosts():
            number = str(host["number"])
            if int(host["id"]) in hosts:
                raise ApiError("Gizmo: повторяющийся внутренний ID ПК")
            hosts[int(host["id"])] = number
            if host.get("isDeleted") or not re.fullmatch(r"[0-9]{2,4}", number):
                continue
            if number in by_number:
                raise ApiError("Gizmo: несколько ПК с одинаковым номером")
            available_ids[number] = int(host["id"])
            by_number[number] = {
                "host_id": number,
                "status": "free" if host.get("state") == 0 else "unavailable",
                "availability_state": "free" if host.get("state") == 0 else "unavailable",
            }
        players, restarting = self.bridge.players_and_restarting()
        for number in players.keys() | restarting.keys():
            host = by_number.get(number)
            if host:
                host["availability_state"] = "playing" if number in players else "restarting"
                if host["status"] == "free":
                    host["status"] = "busy"

        intervals = []
        reservations = self.active_reservations()
        for row in reservations:
            start, end = gizmo_timestamp(row["date"]), gizmo_timestamp(row["endDate"])
            if end <= observed_at:
                continue
            # v1 keeps the attended reservation for history after the last seat is detached.
            # Only a well-formed, explicitly empty seat array on our own record is expected.
            if (end > start and row.get("hosts") == [] and
                    re.fullmatch(r"1SHOT app request=[0-9a-fA-F-]{36}", str(row.get("note") or ""))):
                continue
            if end <= start or not row.get("hosts"):
                raise ApiError("Gizmo: некорректный интервал или ПК в расписании")
            for seat in row["hosts"]:
                number = hosts.get(int(seat["hostId"]))
                if number in by_number:
                    intervals.append({
                        "gizmo_id": row["id"], "host_id": number,
                        "starts_at": start.isoformat(), "ends_at": end.isoformat(),
                    })
                elif number is None:
                    raise ApiError("Gizmo: бронь с неизвестным внутренним ID ПК")
        snapshot = {
            "observed_at": observed_at.isoformat(), "hosts": list(by_number.values()),
            "reservations": intervals,
        }
        if utcnow() - observed_at > timedelta(seconds=20):
            raise ApiError("Gizmo: расписание обновлялось слишком долго")
        return snapshot, available_ids, reservations

    def verify(self, row, job, host_id):
        start, end = timestamp(job["starts_at"]), timestamp(job["ends_at"])
        return (row.get("status") == self.active_status
                and row.get("note") == "1SHOT app request=" + job["id"]
                and row.get("userId") == job["gizmo_user_id"]
                and row.get("hosts") is not None
                and [int(seat["hostId"]) for seat in row["hosts"]] == [host_id]
                and gizmo_timestamp(row["date"]) == start and gizmo_timestamp(row["endDate"]) == end)

    def create(self, job):
        started, end = timestamp(job["starts_at"]), timestamp(job["ends_at"])
        user = job["gizmo_user_id"]
        self.gizmo.user(user)
        snapshot, hosts, reservations = self.observe()
        host = next((h for h in snapshot["hosts"] if h["host_id"] == job["host_id"]), None)
        if started <= utcnow() or not host or host["status"] != "free":
            return {"status": "failed", "message": "ПК недоступен на выбранное время"}
        number = host["host_id"]
        host_id = hosts[number]
        if any(r["host_id"] == number and overlaps(started, end, timestamp(r["starts_at"]), timestamp(r["ends_at"]))
               for r in snapshot["reservations"]) or any(
                   r.get("hosts") and user in linked_users(r) and overlaps(started, end, gizmo_timestamp(r["date"]), gizmo_timestamp(r["endDate"]))
                   for r in reservations):
            return {"status": "failed", "message": "Интервал уже занят. Выберите другой ПК или время"}

        self.server("permit", id=job["id"])
        # A guest can start playing while the reservation calendar is being read.
        players, restarting = self.bridge.players_and_restarting()
        if number in players or number in restarting:
            return {"status": "failed", "message": "ПК уже занят. Выберите другой компьютер"}
        reservation_id = None
        try:
            result = self.gizmo.request("PUT", "reservations", params={
                "Date": started.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(timespec="seconds"),
                "Duration": int((end - started).total_seconds()) // self.unit_seconds,
                "UserId": user, "Hosts[0].HostId": host_id,
                "Note": "1SHOT app request=" + job["id"],
            })
            if isinstance(result, dict):
                result = result.get("id")
            # The create endpoint can serialize a valid reservation ID as a decimal string.
            if isinstance(result, str) and re.fullmatch(r"[0-9]{1,19}", result):
                result = int(result)
            if type(result) is not int or result <= 0:
                raise ApiError("Gizmo: не вернул ID брони")
            reservation_id = result
            path = f"reservations/{reservation_id}"
            self.server("permit", id=job["id"], linking=True)
            self.gizmo.request("PUT", f"{path}/users/{user}")
            row = self.gizmo.request("GET", path)
            if (row.get("id") != reservation_id or not self.verify(row, job, host_id)
                    or {u["userId"] for u in row.get("users") or []} != {user}):
                raise ApiError("Gizmo: созданная бронь не совпадает с заявкой")
            _, _, current = self.observe()
            if any(r["id"] != reservation_id and (
                    host_id in [int(h["hostId"]) for h in r.get("hosts") or []] or (r.get("hosts") and user in linked_users(r)))
                   and overlaps(started, end, gizmo_timestamp(r["date"]), gizmo_timestamp(r["endDate"])) for r in current):
                raise ApiError("Gizmo: при сверке найдена пересекающаяся бронь")
            return {"status": "confirmed", "gizmo_id": reservation_id}
        except Exception as error:
            self.error = str(error)[:160]
            return {"status": "review", "gizmo_id": reservation_id,
                    "message": "Проверьте бронь у администратора клуба"}

    def cancel(self, job):
        from .native_guest_actions import cancel_owned
        return cancel_owned(self, job)

    def _sole_session(self, job, host_id):
        # Match both identity and location; ambiguous activeinfo rows are never sufficient.
        sessions = self.gizmo.sessions()
        def relevant(r):
            return (str(r.get("hostNumber")) == job["host_id"] or r.get("hostId") == host_id
                    or r.get("userId") == job["gizmo_user_id"])
        matches = [r for r in sessions if relevant(r)]
        return (len(matches) == 1 and str(matches[0].get("hostNumber")) == job["host_id"]
                and matches[0].get("hostId") in (None, host_id)
                and type(matches[0].get("userId")) is int and matches[0]["userId"] == job["gizmo_user_id"])

    def release_attended_seat(self, job, host_id):
        # v1 has no named "complete" status. Remove only the single reserved seat; never
        # cancel the reservation, issue a refund, unlock the host or terminate gameplay.
        path = f"reservations/{job['gizmo_id']}"
        ref = {"id": job["id"], "gizmo_id": job["gizmo_id"]}
        pending = job.get("seat_release_requested")
        if not host_id or (not pending and not self._sole_session(job, host_id)):
            return
        def matches(row, detached=False):
            if (not isinstance(row, dict) or row.get("id") != job["gizmo_id"] or
                    row.get("users") != [{"userId": job["gizmo_user_id"]}] or
                    any(v for k, v in row.items() if any(word in k.lower() for word in
                        ("price", "deposit", "payment", "paid", "charge", "refund")))):
                return False
            if detached:
                if row.get("hosts") != []:
                    return False
                row = {**row, "hosts": [{"hostId": host_id}]}
            return self.verify(row, job, host_id) and row["hosts"][0].get("preferedUserId") in (
                None, 0, job["gizmo_user_id"])
        row = self.gizmo.request("GET", path)
        if pending:
            # A previous DELETE might have reached Gizmo. Only read back; never repeat it.
            if matches(row, detached=True):
                self.server("arrival_done", **ref)
            return
        if not (timestamp(job["starts_at"]) <= utcnow() < timestamp(job["ends_at"])
                and matches(row) and self.server("arrival_claim", **ref).get("ok") is True):
            return
        if (not self._sole_session(job, host_id) or not matches(self.gizmo.request("GET", path))
                or not timestamp(job["starts_at"]) <= utcnow() < timestamp(job["ends_at"])):
            return
        self.gizmo.request("DELETE", f"{path}/hosts/{host_id}")
        if matches(self.gizmo.request("GET", path), detached=True):
            self.server("arrival_done", **ref)

    def tick(self):
        if self.outcome:
            if not self.server("finish", **self.outcome).get("ok"):
                self.error = "Заявка Gizmo требует ручной сверки"
            self.outcome = None
        if not self.server("mode")["enabled"]:
            self.error = ""
            self.calendar = []
            self.calendar_at = None
            return
        schedule, host_ids, reservations = self.observe()
        sources = {row["id"]: row for row in reservations}
        arrival_options = {"arrival_protocol": 1} if self.release_on_arrival else {}
        if self.attendance_hall:
            # Only IDs of recent, still active app-created bookings, never customer data.
            cutoff=utcnow()-timedelta(days=1)
            recent=[r['id'] for r in reservations if r.get('hosts') and str(r.get('note','')).startswith('1SHOT app request=')
                    and cutoff < gizmo_timestamp(r['endDate']) <= utcnow()]
            arrival_options={'attendance_version':2,'recent_app_ids':recent[:128]}
        state = self.server("sync", **schedule, cancel_started=True, self_cancel_version=2,
                            remote_start_version=2, **arrival_options)
        statuses = state.get("desk_statuses", {})
        idle_hosts = {row["host_id"] for row in schedule["hosts"] if row["status"] in ("free", "unavailable")}
        from .manual_native_bookings import note_details
        calendar = []
        for item in schedule["reservations"]:
            source = sources[item["gizmo_id"]]
            request, name = note_details(source.get("note"))
            uid = source.get("userId")
            entry = {**item, "desk_status": "confirmed" if request else statuses.get(str(item["gizmo_id"])),
                     "desk_manual": bool(request), "can_cancel_started": item["host_id"] in idle_hosts,
                     "account_id": uid, **self.guest_names.get(uid, ({"guest_name": ""}, 0))[0],
                     "from_app": str(source.get("note") or "").startswith("1SHOT app request=")}
            if request:
                entry["guest_name"] = entry.get("guest_name") or name
                entry["guest_phone"] = entry.get("guest_phone") or str(source.get("contactPhone") or "")
            calendar.append(entry)
        self.calendar = calendar
        self.calendar_at = schedule["observed_at"]
        self.error = "Брони на ручной сверке: " + str(state["review_count"]) if state["review_count"] else ""
        # Occupancy was published before releasing any reservation. Never upload active user identities.
        occupied = {h["host_id"] for h in schedule["hosts"] if h["status"] != "free"}
        arrivals = state.get("arrival_jobs", []) if self.release_on_arrival else []
        for arrival in arrivals:
            if arrival["host_id"] == self.arrival_pilot_pc and (arrival.get("seat_release_requested") or arrival["host_id"] in occupied):
                try:
                    self.release_attended_seat(arrival, host_ids.get(arrival["host_id"]))
                except ApiError:
                    self.error = "Посадка гостя: проверьте привязку места в Gizmo"
        if self.attendance_hall:
            from .attendance import poll
            poll(self, state.get("attendance_jobs", []), host_ids)
        for check in state.get("cancel_probes", []):
            from .native_guest_actions import probe_cancel
            try:
                probe_cancel(self, check)
            except Exception:
                self.error = "Ожидаем подтверждение отмены из Gizmo"
        for job in state.get("remote_jobs", []):
            from .native_guest_actions import process_remote
            try:
                process_remote(self, job)
            except Exception:
                # No mutation is retried: the next sync reads the durable phase and actual Gizmo state.
                self.error = "Ожидаем подтверждение действия с бронью от Gizmo"
        for change in state["changed"][:3]:
            try:
                row = self.gizmo.request("GET", f"reservations/{change['gizmo_id']}")
            except ApiError:
                continue  # Absence or a failed read is not proof of cancellation.
            if (row.get("id") == change["gizmo_id"] and row.get("status") == 1 - self.active_status
                    and row.get("note") == "1SHOT app request=" + change["id"]):
                self.server("manual_cancelled", **change)
        job = self.server("claim").get("job")
        if not job:
            return
        try:
            result = self.create(job) if job["status"] == "creating" else self.cancel(job)
        except Exception as error:
            self.error = str(error)[:160]
            if job["status"] == "creating":
                result = {"status": "failed", "message": "Не удалось проверить ПК или аккаунт"}
            else:
                result = {"status": "review", "message": "Отмену нужно проверить у администратора"}
        self.outcome = {"id": job["id"], **result}
        if not self.server("finish", **self.outcome).get("ok"):
            self.error = "Заявка Gizmo требует ручной сверки"
        self.outcome = None

    def refresh_guest_name(self):
        # Resolve one account per cycle, after calendar sync and booking processing.
        accounts = dict.fromkeys(item["account_id"] for item in self.calendar
                                 if type(item["account_id"]) is int and item["account_id"] > 0)
        self.guest_names = {uid: value for uid, value in self.guest_names.items() if uid in accounts}
        now = time.monotonic()
        for uid in accounts:
            if self.guest_names.get(uid, ("", 0))[1] > now:
                continue
            try:
                user = self.gizmo.user(uid)
                name = " ".join(str(user.get(key) or "").strip() for key in ("firstName", "lastName")).strip()
                username = str(user.get("username") or "").strip()
                guest = {"guest_name": name or username, "guest_username": username,
                         "guest_phone": str(user.get("mobilePhone") or user.get("phone") or "").strip()}
                ttl = 300
            except ApiError:
                guest = self.guest_names.get(uid, ({"guest_name": ""}, 0))[0]
                ttl = 30
            self.guest_names[uid] = (guest, now + ttl)
            for item in self.calendar:
                if item["account_id"] == uid:
                    item.update(guest)
            break

    def loop(self, stop, online):
        while not stop.wait(5):
            if not online():
                continue
            try:
                with self.action_lock:
                    self.tick()
                    self.refresh_guest_name()
            except Exception as error:
                self.error = str(error)[:160]
