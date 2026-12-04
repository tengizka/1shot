"""Simulated club and database receipts; no network, user logins, or bookings leave this fixture."""
import unittest
from datetime import timedelta
from unittest.mock import Mock, patch

from desktop.native_bookings import GIZMO_TIMEZONE, NativeBookings, utcnow
from desktop.native_guest_actions import cancel_owned, process_remote, probe_cancel
from desktop.services import ApiError, LegacyBridge


class NativeGuestActionsTests(unittest.TestCase):
    def setUp(self):
        start = utcnow().replace(microsecond=0) + timedelta(hours=2)
        end = start + timedelta(hours=2)
        self.job = dict(id='aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa', host_id='104', gizmo_id=42,
                        gizmo_user_id=88, starts_at=start.isoformat(), ends_at=end.isoformat(), phase='queued', token='uuid')
        self.row = dict(id=42, note='1SHOT app request='+self.job['id'], userId=88, users=[{'userId': 88}],
                        hosts=[{'hostId': 7}], date=start.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(),
                        endDate=end.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(), status=0)
        self.g = Mock(); self.cloud = Mock()
        self.host = dict(id=7, number=104, state=0)
        self.g.hosts.return_value = [self.host, dict(id=8, number=105, state=0)]; self.g.host.return_value = self.host
        self.g.sessions.return_value = []
        self.g.user.return_value = dict(id=88, userGroupId=3)
        self.g.request.side_effect = self.api
        self.worker = NativeBookings(self.g, self.cloud, LegacyBridge(self.g, self.cloud, None),
                                     0, 60, release_on_arrival=True, arrival_pilot_pc='104')
        self.cloud.desk.side_effect = self.db
        self.other = []; self.logins = self.removals = 0; self.confirmed = False
        self.g.login.side_effect = self.login
        self.phase = 'queued'; self.after_permit = None; self.cancel_intent = False; self.cancel_verified = False
        self.fail_write = False; self.fail_login = False

    def db(self, action, operation, data):
        if operation == 'remote_login_permit' and self.phase == 'queued':
            self.phase = 'login_sent'
            if self.after_permit: self.after_permit()
        elif operation == 'remote_remove_permit' and self.phase in ('login_sent','login_unknown'):
            self.phase = 'remove_sent'
            if self.after_permit: self.after_permit()
        elif operation == 'remote_done' and self.phase == 'remove_sent':
            self.phase = 'done'; self.confirmed = True
        elif operation in ('remote_reject','remote_unsent'):
            self.phase = 'rejected'
        elif operation == 'self_cancel_permit' and not self.cancel_intent:
            self.cancel_intent = True
        elif operation == 'self_cancel_done' and self.cancel_intent:
            self.cancel_verified = True
        elif operation == 'permit':
            pass
        else: return dict(ok=False)
        return dict(ok=True)

    def api(self, method, path, **kwargs):
        if (method,path) == ('GET','reservations'):
            return ([dict(self.row)] if self.row['status'] == 0 else []) + self.other
        if (method,path) == ('GET','reservations/42'):
            return dict(self.row)
        if (method,path) == ('POST','reservations/42/status/1'):
            self.removals += 1
            self.row['status'] = 1
            if self.fail_write: raise ApiError('lost after status change')
            return None
        raise AssertionError((method,path))

    def login(self, uid, hid):
        self.assertEqual((uid,hid),(88,7))
        self.logins += 1
        if self.fail_login: raise ApiError('lost after sending login')

    def run_phase(self, phase=None):
        process_remote(self.worker, dict(self.job,phase=phase or self.phase))

    def own(self):
        self.g.sessions.return_value = [{'hostId':7,'hostNumber':104,'userId':88}]

    def test_early_remote_login_and_remove_only_after_own_confirmed_session(self):
        self.run_phase()
        self.assertEqual((self.logins,self.removals,self.confirmed),(1,0,False))
        self.run_phase('queued')  # duplicate worker snapshot cannot obtain another permit
        self.run_phase(); self.assertEqual((self.logins,self.removals),(1,0))
        self.g.sessions.return_value=[{'hostNumber':104,'userId':77}]
        self.run_phase(); self.assertEqual(self.removals,0)
        self.own(); self.run_phase()
        self.assertEqual((self.phase,self.logins,self.removals,self.confirmed),('done',1,1,True))
        self.g.lock.assert_not_called()

    def test_timeout_and_worker_restart_no_replay_even_after_gizmo_accepted(self):
        self.fail_login=True
        with self.assertRaises(ApiError): self.run_phase()
        self.run_phase(); self.assertEqual(self.logins,1)
        self.own(); self.fail_write=True
        with self.assertRaises(ApiError): self.run_phase()
        self.assertEqual(self.phase,'remove_sent')
        self.run_phase()
        self.assertEqual((self.logins,self.removals,self.confirmed),(1,1,True))

    def test_manual_schedule_in_gap_future_booking_per_guest_or_same_pc(self):
        for other_user,other_host in [(44,7),(88,8)]:
            with self.subTest(other_user=other_user):
                self.phase='queued'
                self.other=[dict(self.row,id=68,note='manual',userId=other_user,users=[{'userId':other_user}],
                                 hosts=[{'hostId':other_host}],date=(utcnow()+timedelta(minutes=30)).isoformat(),
                                 endDate=(utcnow()+timedelta(hours=1)).isoformat())]
                self.run_phase();self.assertEqual((self.phase,self.logins),('rejected',0))

    def test_changed_account_paid_manual_group_non_pc_and_restart_do_not_login(self):
        for key,value in [('payment',250),('users',[{'userId':88},{'userId':77}]),('note','manual'),('hosts',[{'hostId':7,'preferedUserId':56}])]:
            with self.subTest(field=key),patch.dict(self.row,{key:value}):
                self.phase='queued';self.run_phase();self.assertEqual((self.phase,self.logins),('rejected',0))
        self.g.user.return_value['isDisabled']=True;self.phase='queued';self.run_phase()
        self.assertEqual((self.phase,self.logins),('rejected',0))
        self.g.user.return_value.pop('isDisabled');self.host['state']=2;self.phase='queued';self.run_phase()
        self.assertEqual((self.phase,self.logins),('rejected',0))
        self.host['state']=0;self.job['host_id']='1';self.phase='queued';self.run_phase()
        self.assertEqual((self.phase,self.logins),('queued',0))

    def test_remote_start_on_another_pc_without_enabling_the_old_pilot(self):
        self.worker.release_on_arrival=False
        self.host['number']=106
        self.job['host_id']='106'
        self.run_phase()
        self.assertEqual((self.logins,self.removals),(1,0))
        self.g.sessions.return_value=[{'hostId':7,'hostNumber':106,'userId':88}]
        self.run_phase()
        self.assertEqual((self.logins,self.removals,self.confirmed),(1,1,True))
        self.g.lock.assert_not_called()

    def test_never_transfer_other_session_or_overwrite_a_racing_login(self):
        for rows in ([{'hostNumber':104,'userId':90}], [{'hostNumber':101,'userId':88}], [{'hostId':7}],
                     [{'hostNumber':104,'hostId':8,'userId':88}]):
            self.phase='queued';self.g.sessions.return_value=rows
            self.run_phase();self.assertEqual(self.logins,0)
        self.phase='queued';self.g.sessions.return_value=[]
        self.after_permit=lambda:self.g.sessions.return_value.append({'hostNumber':104,'userId':99})
        self.run_phase();self.assertEqual((self.phase,self.logins),('rejected',0))

    def test_start_rechecks_effect_after_removal_permit(self):
        self.run_phase();self.own()
        self.after_permit=lambda:self.g.sessions.return_value.clear()
        self.run_phase();self.assertEqual((self.phase,self.removals),('remove_sent',0))

    def test_cancel_own_reservation_even_if_somebody_else_plays_without_touching_pc(self):
        self.g.sessions.return_value=[{'hostNumber':104,'userId':99}]
        self.assertEqual(cancel_owned(self.worker,self.job),{'status':'cancelled'})
        self.assertEqual((self.removals,self.logins),(1,0));self.g.lock.assert_not_called()

    def test_cancel_readback_loss_eventually_self_recovers_without_second_post(self):
        self.fail_write=True
        self.assertEqual(cancel_owned(self.worker,self.job)['status'],'review')
        probe_cancel(self.worker,self.job)
        self.assertTrue(self.cancel_verified);self.assertEqual(self.removals,1)

    def test_cancellation_never_closes_active_guest_session_or_changed_record(self):
        self.own();self.assertEqual(cancel_owned(self.worker,self.job)['status'],'confirmed')
        self.g.sessions.return_value=[];self.row['note']='manual'
        self.assertEqual(cancel_owned(self.worker,self.job)['status'],'review')
        self.assertEqual((self.removals,self.logins),(0,0));self.g.lock.assert_not_called()
