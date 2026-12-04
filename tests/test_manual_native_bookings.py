"""Reception reservation lifecycle against an isolated Gizmo double."""
import unittest
import uuid
from datetime import timedelta
from unittest.mock import Mock

from desktop.manual_native_bookings import ManualNativeBookings
from desktop.native_bookings import GIZMO_TIMEZONE, NativeBookings, utcnow
from desktop.services import ApiError

class NativeReceptionTests(unittest.TestCase):
    def setUp(self):
        self.now=utcnow()
        self.start=self.now.replace(second=0,microsecond=0)+timedelta(hours=1)
        self.end=self.start+timedelta(minutes=90)
        self.request=str(uuid.uuid4())
        self.g=Mock()
        self.host={'id':73,'number':23,'state':0}
        self.g.hosts.return_value=[self.host]
        self.g.host.return_value=self.host
        self.g.sessions.return_value=[]
        self.g.user.return_value={'id':77}
        self.bridge=Mock()
        self.bridge.players_and_restarting.return_value=({}, {})
        self.n=NativeBookings(self.g,Mock(),self.bridge,0,60)
        self.n.server=Mock(return_value={'enabled':True})
        self.values={}
        self.store=Mock()
        self.store.set.side_effect=self.values.__setitem__
        self.store.get.side_effect=self.values.get
        self.guard=Mock()
        self.m=ManualNativeBookings(self.n,self.store,self.guard)
        self.g.request.side_effect=self.api
        self.rows=[]
        self.writes=[]
        self.drop=False

    def api(self,method,path,**options):
        if (method,path)==('GET','reservations'):
            return [r for r in self.rows if r['status']==0]
        if (method,path)==('GET','reservations/42'):
            return self.rows[0]
        if (method,path)==('PUT','reservations'):
            p=options['params'];self.writes.append(('create',p))
            self.rows.append({'id':42,'status':0,'note':p['Note'],'date':p['Date'],
                'endDate':self.end.astimezone(GIZMO_TIMEZONE).replace(tzinfo=None).isoformat(),
                'hosts':[{'hostId':p['Hosts[0].HostId']}],'userId':p.get('UserId'), 'users':[],
                'contactPhone':p.get('ContactPhone')})
            if self.drop:raise ApiError('reply lost')
            return '42'
        if (method,path)==('PUT','reservations/42/users/77'):
            self.writes.append(('bind',77));self.rows[0]['users']=[{'userId':77}]
            return True
        if (method,path)==('POST','reservations/42/status/1'):
            self.writes.append(('cancel',42));self.rows[0]['status']=1
            if self.drop:raise ApiError('reply lost')
            return True
        raise AssertionError((method,path))

    def make(self,request=None,user=None):
        return self.m.create('23',self.start.isoformat(),'Гость',request or self.request,
            self.end.isoformat(),user,'+7 999 111-22-33')

    def test_native_anonymous_reservation_adds_phone_and_returns_verified_id(self):
        self.assertEqual(self.make(),{'ok':True,'booking_id':42})
        self.assertEqual(self.writes[0][1]['Duration'],90)
        self.assertEqual(self.writes[0][1]['ContactPhone'],'+79991112233')
        self.assertTrue(self.make()['already_submitted'])
        self.assertEqual(len(self.writes),1)

    def test_links_exact_optional_gizmo_account(self):
        self.assertTrue(self.make(user=77)['ok'])
        self.assertEqual(self.writes[1],('bind',77))
        self.assertEqual(self.rows[0]['users'],[{'userId':77}])

    def test_lost_create_ack_reconciles_without_duplicating(self):
        self.drop=True
        self.assertTrue(self.make()['review'])
        self.assertTrue(self.make()['ok'])
        self.assertEqual(len(self.writes),1)

    def test_unknown_create_blocks_new_uuid_on_same_time(self):
        self.drop=True
        self.assertTrue(self.make()['review'])
        self.rows.clear()  # No trustworthy calendar proof of outcome yet.
        self.assertTrue(self.make(request=str(uuid.uuid4()))['review'])
        self.assertEqual(len(self.writes),1)

    def test_conflict_or_busy_does_not_create(self):
        self.bridge.players_and_restarting.return_value=({'23':90},{})
        with self.assertRaisesRegex(ValueError,'занят'):
            self.make()
        self.bridge.players_and_restarting.return_value=({}, {})
        self.rows=[{'id':18,'date':self.start.isoformat(),'endDate':self.end.isoformat(),'hosts':[{'hostId':73}],'status':0}]
        with self.assertRaisesRegex(ValueError,'уже есть бронь'):
            self.make()
        self.assertEqual(self.writes,[])

    def test_cancel_only_bound_manual_reservation_reconciles_lost_reply(self):
        self.assertTrue(self.make()['ok'])
        def cancel():return self.m.cancel(42,'23',self.start.isoformat(),self.end.isoformat())
        self.drop=True
        self.assertTrue(cancel()['review'])
        self.assertTrue(cancel()['ok'])
        self.assertEqual(len(self.writes),2)
        self.g.lock.assert_not_called();self.g.login.assert_not_called()

    def test_does_not_cancel_unrelated_manager_reservation(self):
        self.assertTrue(self.make()['ok']);self.rows[0]['note']='Manual by Manager'
        self.assertIsNone(self.m.cancel(42,'23',self.start.isoformat(),self.end.isoformat()))
        self.assertEqual(len(self.writes),1)
