import unittest
from datetime import datetime, timedelta
from unittest.mock import Mock

from desktop.native_bookings import GIZMO_TIMEZONE, NativeBookings, utcnow
from desktop.services import ApiError, LegacyBridge


class NativeBookingTests(unittest.TestCase):
    def setUp(self):
        start = utcnow().replace(second=0, microsecond=0) + timedelta(hours=1)
        end = start + timedelta(hours=2)
        self.job = {
            "id": "abc", "host_id": "105", "gizmo_user_id": 88, "gizmo_id": 52,
            "starts_at": start.isoformat(), "ends_at": end.isoformat(),
        }
        self.row = {
            "id": 52, "note": "1SHOT app request=abc", "userId": 88, "hosts": [{"hostId": 37}],
            "users": [{"userId": 88}], "status": 0, "date": start.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(),
            "endDate": end.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(),
        }
        self.gizmo = Mock()
        self.gizmo.hosts.return_value = [{"id": 37, "number": 105, "state": 0}]
        self.gizmo.sessions.return_value = []
        self.cloud = Mock()
        self.cloud.desk.return_value = {"ok": True}
        self.worker = NativeBookings(self.gizmo, self.cloud, LegacyBridge(self.gizmo, self.cloud, None), 0, 60)
        self.records = []
        self.gizmo.request.side_effect = self.respond

    def respond(self, method, path, **kwargs):
        if method == "GET" and path == "reservations":
            self.assertEqual(kwargs["params"], {"Status": 0, "Take": 3000})
            return self.records[:]
        if method == "PUT" and path == "reservations":
            self.records.append(self.row)
            return self.row["id"]
        if method == "PUT" and path == "reservations/52/users/88":
            return None
        if method == "POST" and path == "reservations/52/status/1":
            self.row["status"] = 1
            self.records.remove(self.row)
            return None
        if method == "GET" and path == "reservations/52":
            return self.row
        raise AssertionError((method, path))

    def test_create_verifies_host_link_duration_and_cancel(self):
        self.assertEqual(self.worker.create(self.job), {"status": "confirmed", "gizmo_id": 52})
        put = next(call for call in self.gizmo.request.call_args_list if call.args == ("PUT", "reservations"))
        self.assertEqual(put.kwargs["params"]["Duration"], 120)
        self.assertEqual(put.kwargs["params"]["Date"], self.row["date"])
        self.assertEqual(put.kwargs["params"]["Hosts[0].HostId"], 37)
        self.assertEqual(self.worker.cancel(self.job), {"status": "cancelled"})

    def test_started_reservation_can_only_be_cancelled_before_play(self):
        started = utcnow().replace(microsecond=0) - timedelta(minutes=5)
        self.job["starts_at"] = started.isoformat()
        self.row["date"] = started.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat()
        self.records.append(self.row)
        self.gizmo.sessions.return_value = [{"hostId": 37}]
        self.assertEqual(self.worker.cancel(self.job)["status"], "confirmed")
        self.assertTrue(all(call.args[0] == "GET" for call in self.gizmo.request.call_args_list))
        self.gizmo.sessions.return_value = []
        self.assertEqual(self.worker.cancel(self.job), {"status": "cancelled"})

    def test_create_accepts_decimal_string_ids_from_gizmo(self):
        for reply in ("52", {"id": "52"}):
            with self.subTest(reply=reply):
                self.records.clear()

                def respond(method, path, **kwargs):
                    result = self.respond(method, path, **kwargs)
                    return reply if (method, path) == ("PUT", "reservations") else result

                self.gizmo.request.side_effect = respond
                self.assertEqual(self.worker.create(self.job), {"status": "confirmed", "gizmo_id": 52})

    def test_moscow_wall_time_matches_explicit_utc(self):
        from desktop.native_bookings import gizmo_timestamp
        self.assertEqual(gizmo_timestamp("2026-11-29T17:00:00"),
                         datetime.fromisoformat("2026-11-29T14:00:00+00:00"))
        self.assertEqual(gizmo_timestamp("2026-11-29T14:00:00Z"),
                         gizmo_timestamp("2026-11-29T17:00:00"))

    def test_new_manual_booking_blocks_before_put_and_hides_personal_data(self):
        self.records.append(dict(self.row, id=70, userId=77, note="confidential", contactPhone="secret"))
        calendar, _, _ = self.worker.observe()
        self.assertEqual(set(calendar["reservations"][0]), {"gizmo_id", "host_id", "starts_at", "ends_at"})
        self.assertEqual(self.worker.create(self.job)["status"], "failed")
        self.assertTrue(all(call.args[0] == "GET" for call in self.gizmo.request.call_args_list))

    def test_pc_restarting_is_busy_and_cannot_be_booked(self):
        self.gizmo.sessions.return_value = [{"hostNumber": 105}]
        self.worker.observe()
        self.gizmo.sessions.return_value = []
        calendar, _, _ = self.worker.observe()
        self.assertEqual(calendar["hosts"], [{"host_id": "105", "status": "busy", "availability_state": "restarting"}])
        self.assertEqual(self.worker.create(self.job)["status"], "failed")
        self.assertTrue(all(call.args[0] == "GET" for call in self.gizmo.request.call_args_list))

    def test_active_session_blocks_booking_even_for_a_later_start(self):
        self.gizmo.sessions.return_value = [{"hostNumber": 105, "userId": 99}]
        calendar, _, _ = self.worker.observe()
        self.assertEqual(calendar["hosts"], [{"host_id": "105", "status": "busy", "availability_state": "playing"}])
        self.assertEqual(self.worker.create(self.job)["status"], "failed")
        self.assertTrue(all(call.args[0] == "GET" for call in self.gizmo.request.call_args_list))

    def test_session_started_after_calendar_read_blocks_write(self):
        self.gizmo.sessions.side_effect = [[], [{"hostNumber": 105, "userId": 99}]]
        self.assertEqual(self.worker.create(self.job)["status"], "failed")
        self.assertTrue(all(call.args[0] == "GET" for call in self.gizmo.request.call_args_list))

    def test_overlap_written_during_put_goes_to_review(self):
        def insert_conflict(method, path, **kwargs):
            result = self.respond(method, path, **kwargs)
            if method == "PUT" and path == "reservations":
                self.records.append(dict(self.row, id=71, userId=77, note="manual"))
            return result

        self.gizmo.request.side_effect = insert_conflict
        result = self.worker.create(self.job)
        self.assertEqual(result["status"], "review")
        self.assertEqual(result["gizmo_id"], 52)

    def test_unknown_outcome_and_edited_booking_never_replay_mutations(self):
        def lost_response(method, path, **kwargs):
            result = self.respond(method, path, **kwargs)
            if method == "PUT" and path == "reservations":
                raise ApiError("timeout")
            return result

        self.gizmo.request.side_effect = lost_response
        self.assertEqual(self.worker.create(self.job)["status"], "review")
        self.row["note"] = "moved by manager"
        self.assertEqual(self.worker.cancel(self.job)["status"], "review")
        mutations = [call.args for call in self.gizmo.request.call_args_list if call.args[0] != "GET"]
        self.assertEqual(mutations, [("PUT", "reservations")])

    def test_truncated_calendar_cannot_be_treated_as_empty(self):
        self.gizmo.request.side_effect = None
        self.gizmo.request.return_value = [dict(self.row, id=i+1) for i in range(3000)]
        with self.assertRaisesRegex(ApiError, "список броней"):
            self.worker.observe()

    def test_desk_guest_name_is_cached_and_never_sent_with_schedule(self):
        self.records.append(self.row)
        self.gizmo.user.return_value = {"firstName": "Анна", "lastName": "Иванова", "username": "anna", "mobilePhone": "+70000000077"}
        state = {"review_count": 0, "changed": []}
        self.worker.server = Mock(side_effect=lambda op, **kw: {
            "mode": {"enabled": True}, "sync": state, "claim": {},
        }[op])
        self.worker.tick()
        self.worker.refresh_guest_name()
        self.assertEqual(self.worker.calendar[0]["guest_name"], "Анна Иванова")
        self.worker.tick()
        self.worker.refresh_guest_name()
        self.assertEqual(self.worker.calendar[0]["guest_username"], "anna")
        self.assertEqual(self.worker.calendar[0]["guest_phone"], "+70000000077")
        self.gizmo.user.assert_called_once_with(88)
        payload = self.worker.server.call_args_list[-2].kwargs
        self.assertEqual(set(payload["reservations"][0]), {"gizmo_id", "host_id", "starts_at", "ends_at"})

    def test_calendar_rejects_duplicate_or_inactive_reservations(self):
        for rows in ([self.row, self.row], [dict(self.row, status=1)]):
            with self.subTest(rows=rows):
                self.records[:] = rows
                with self.assertRaisesRegex(ApiError, "список броней"):
                    self.worker.observe()
