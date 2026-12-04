"""Desk tick against synthetic v1 Gizmo and worker RPC, including midnight in Moscow."""
import unittest
from datetime import datetime, timedelta
from unittest.mock import Mock, patch
from desktop.native_bookings import NativeBookings, GIZMO_TIMEZONE
from desktop.services import LegacyBridge, ApiError

class SeatReleaseTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 4, 0, 15, tzinfo=GIZMO_TIMEZONE)
        self.id = '8d6741f4-aff4-4898-86c2-b9e7a5a65055'
        self.job = dict(id=self.id, gizmo_user_id=88, gizmo_id=12, host_id='105',
                        starts_at='2026-12-03T23:00:00+03:00', ends_at='2026-12-04T02:00:00+03:00')
        self.row = dict(userId=88, users=[dict(userId=88)], hosts=[dict(hostId=37)], id=12,
                        date='2026-12-03T23:00:00', endDate='2026-12-04T02:00:00',
                        status=0, note='1SHOT app request='+self.id)
        self.g = Mock(); self.g.hosts.return_value=[dict(number=105,id=37,state=0)]
        self.g.sessions.return_value=[dict(hostId=37,hostNumber=105,userId=88)]
        self.snapshots=[]; self.writes=[]; self.pending=False; self.done=False
        self.lost=False; self.permit=True
        def gizmo(method,path,**kw):
            if (method,path)==('GET','reservations'): return [self.row]
            if (method,path)==('GET','reservations/12'): return self.row.copy()
            if (method,path)==('DELETE','reservations/12/hosts/37'):
                self.writes.append(path); self.row['hosts']=[]
                if self.lost: raise ApiError('timeout')
                return
            raise AssertionError((method,path))
        self.g.request.side_effect=gizmo
        def server(action,**data):
            if action=='mode':return {'enabled':True}
            if action=='sync':
                self.snapshots.append(data)
                return dict(review_count=0,changed=[],arrival_jobs=[] if self.done else [
                    dict(self.job,seat_release_requested=self.pending)])
            if action=='claim':return {}
            if action=='arrival_claim':
                self.assertFalse(self.pending); self.pending=self.permit; return {'ok':self.permit}
            if action=='arrival_done':
                self.assertTrue(self.pending); self.done=True; return {'ok':True}
            raise AssertionError(action)
        self.worker=NativeBookings(self.g,None,LegacyBridge(self.g,None,None),0,60,release_on_arrival=True,arrival_pilot_pc="105")
        self.worker.server=server
        self.enterContext(patch('desktop.native_bookings.utcnow',side_effect=lambda:self.now))
    def test_midnight_and_early_logout(self):
        self.worker.tick(); self.assertTrue(self.done); self.assertEqual(len(self.writes),1)
        self.assertEqual(self.snapshots[0]['hosts'][0]['status'],'busy')
        self.worker.tick(); self.assertEqual(self.snapshots[-1]['reservations'],[])
        self.assertEqual(self.snapshots[-1]['hosts'][0]['status'],'busy')
        self.g.sessions.return_value=[]
        with patch('desktop.services.time.time',return_value=1000): self.worker.tick()
        self.assertEqual(self.snapshots[-1]['hosts'][0]['status'],'busy')
        with patch('desktop.services.time.time',return_value=1001+self.worker.bridge.RESTART_SECONDS): self.worker.tick()
        self.assertEqual(self.snapshots[-1]['hosts'][0]['status'],'free')
    def test_wrong_guest_or_ambiguous_location(self):
        for sessions in ([dict(hostNumber=105,userId=42)], [dict(hostNumber=106,userId=88)],
            [dict(hostNumber=105,userId=88,hostId=22)], [dict(hostNumber=105,userId=88)]*2):
            self.g.sessions.return_value=sessions; self.worker.tick(); self.assertFalse(self.writes)
    def test_manual_paid_shared_edited_or_future(self):
        for extra in [dict(note='manual'),dict(deposit=100),dict(users=[{'userId':88},{'userId':12}]),
                      dict(hosts=[{'hostId':37},{'hostId':37}]),dict(date='2026-12-04T01:00:00')]:
            with patch.dict(self.row,extra): self.worker.tick()
            self.assertFalse(self.writes)
        self.now-=timedelta(hours=2); self.worker.tick(); self.assertFalse(self.writes)
    def test_lost_reply_is_read_back_not_replayed(self):
        self.lost=True; self.worker.tick(); self.assertFalse(self.done)
        self.worker.tick(); self.assertTrue(self.done); self.assertEqual(len(self.writes),1)
    def test_lease_denial_and_disappearing_session(self):
        self.permit=False; self.worker.tick(); self.assertFalse(self.writes)
        self.permit=True; occupied=self.g.sessions.return_value
        self.g.sessions.side_effect=[occupied,occupied,[]]
        self.worker.tick(); self.assertFalse(self.writes)

    def test_feature_is_off_by_default_for_normal_desk_rollout(self):
        off = NativeBookings(self.g,None,LegacyBridge(self.g,None,None),0,60)
        off.server = self.worker.server
        off.tick()
        self.assertNotIn('arrival_protocol', self.snapshots[-1])
        self.assertFalse(self.writes)

    def test_arrival_on_non_pilot_pc_never_detaches(self):
        self.worker.arrival_pilot_pc="104"
        self.worker.tick()
        self.assertFalse(self.writes)
