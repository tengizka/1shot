"""Integration through Desk's tick; all personal records and Gizmo I/O are synthetic."""
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import Mock, patch
from desktop.native_bookings import GIZMO_TIMEZONE, NativeBookings
from desktop.services import LegacyBridge, ApiError

class HallAttended(TestCase):
    def setUp(self):
        self.now=datetime(2026,12,20,19,15,tzinfo=timezone.utc)
        self.ref='bbeb0152-26a6-42c6-8cd8-bd386821a121'
        self.start,self.end=self.now-timedelta(minutes=15),self.now+timedelta(minutes=45)
        def local(t): return t.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat()
        self.job=dict(id=self.ref,gizmo_user_id=88,gizmo_id=21,host_id='15',starts_at=self.start.isoformat(),ends_at=self.end.isoformat())
        self.raw=dict(id=21,status=0,note='1SHOT app request='+self.ref,userId=88,users=[{'userId':88}],hosts=[{'hostId':72}],date=local(self.start),endDate=local(self.end))
        self.seat=dict(userId=88,hostId=72,hostNumber=15,lastLogin=(self.now-timedelta(minutes=4)).isoformat())
        self.g=Mock(); self.g.hosts.return_value=[dict(number=15,id=72,state=0)]; self.g.sessions.return_value=[self.seat]
        self.pending=self.done=self.lost=False; self.permit=True; self.posts=[]; self.reports=[]; self.history=[]; self.snaps=[]
        def gizmo(method,path,**kw):
            if (method,path)==('GET','reservations'): return [self.raw] if self.raw['status']==0 else []
            if (method,path)==('GET','reservations/21'): return self.raw.copy()
            if (method,path)==('GET','reports/sessionslog'):
                self.reports.append(kw['params']); return {'sessions':self.history}
            if (method,path)==('POST','reservations/21/status/1'):
                self.posts.append(path); self.raw['status']=1
                if self.lost: raise ApiError('reply lost')
                return
            raise AssertionError((method,path))
        self.g.request.side_effect=gizmo
        def server(action,**data):
            if action=='mode': return dict(enabled=True)
            if action=='sync':
                self.snaps.append(data)
                return dict(review_count=0,changed=[],attendance_jobs=[] if self.done else [dict(self.job,pending=self.pending)])
            if action=='claim':return {}
            self.assertEqual((data['id'],data['gizmo_id']),(self.ref,21))
            if action=='attend_claim':
                self.assertFalse(self.pending)
                played=datetime.fromisoformat(data['played_at']); self.assertTrue(self.start<=played<self.end)
                self.pending=self.permit; return {'ok':self.pending}
            if action=='attend_done': self.assertTrue(self.pending);self.done=True;return {'ok':True}
            raise AssertionError(action)
        self.make=lambda:NativeBookings(self.g,None,LegacyBridge(self.g,None,None),0,60,attendance_hall=True)
        self.worker=self.make(); self.server=server; self.worker.server=server
        for path in ('desktop.native_bookings.utcnow','desktop.attendance.utcnow'):
            self.enterContext(patch(path,side_effect=lambda:self.now))
    def test_exact_live_login_nonpilot(self):
        self.worker.tick();self.assertTrue(self.done);self.assertEqual(len(self.posts),1)
        self.worker.tick();self.assertFalse(self.worker.calendar);self.assertEqual(len(self.posts),1)
        self.assertEqual(self.snaps[0]['attendance_version'],2);self.assertEqual(self.snaps[1]['hosts'][0]['status'],'busy')
    def test_history_after_logout_even_when_slot_already_ended(self):
        self.now=self.end+timedelta(minutes=2); self.g.sessions.return_value=[]
        self.history=[dict(self.seat,startTime=self.seat['lastLogin'],endTime=self.end.isoformat())]
        self.worker.tick();self.assertTrue(self.done);self.assertEqual(len(self.posts),1)
        self.assertEqual(self.snaps[0]['recent_app_ids'],[21]);self.assertEqual(self.reports[0]['UserId'],88)
    def test_no_assumption_from_elapsed_slot_missing_offsets_or_wrong_identity(self):
        self.g.sessions.return_value=[]
        for extra in ({'hostNumber':25},{'userId':77},{'hostId':16},{'startTime':(self.start-timedelta(minutes=1)).isoformat()},
                      {'startTime':self.start.replace(tzinfo=None).isoformat()},{'endTime':None}):
            self.history=[dict(dict(self.seat,startTime=self.start.isoformat(),endTime=self.now.isoformat()),**extra)]
            self.worker._next_attendance_history=0; self.worker.tick()
        self.assertFalse(self.posts)
    def test_future_manual_group_paid_or_modified_reservation_not_touched(self):
        for extra in ({'note':'manual'},{'payment':800},{'users':[{'userId':88},{'userId':11}]},{'userId':23}):
            with patch.dict(self.raw,extra): self.worker.tick()
            self.assertFalse(self.posts)
        self.now=self.start-timedelta(minutes=3);self.worker.tick();self.assertFalse(self.posts)
    def test_restarts_and_does_not_repeat_post_or_change_session(self):
        self.lost=True;self.worker.tick();self.assertFalse(self.done)
        self.worker=self.make();self.worker.server=self.server;self.worker.tick()
        self.assertTrue(self.done);self.assertEqual(len(self.posts),1)
    def test_lease_denial_no_write(self):
        self.permit=False;self.worker.tick();self.assertFalse(self.posts)
    def test_agent_restart_without_timestamp_is_not_proof(self):
        self.g.sessions.return_value=[dict(userId=88,hostId=72,hostNumber=15)]
        self.worker.tick();self.assertFalse(self.posts)

    def test_timezone_free_liveinfo_witnessed_transition(self):
        self.g.sessions.return_value=[]
        self.worker.tick();self.assertFalse(self.posts)
        self.now+=timedelta(seconds=5)
        self.g.sessions.return_value=[dict(userId=88,hostId=72,hostNumber=15)]
        self.worker.tick();self.assertTrue(self.done);self.assertEqual(len(self.posts),1)
    def test_stale_transition_not_proof(self):
        self.g.sessions.return_value=[]
        self.worker.tick();self.now+=timedelta(minutes=4)
        self.g.sessions.return_value=[dict(userId=88,hostId=72,hostNumber=15)]
        self.worker.tick();self.assertFalse(self.posts)
