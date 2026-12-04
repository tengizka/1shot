import unittest
from unittest.mock import Mock,call
from desktop.booking_reviews import BookingReviews
from desktop.native_bookings import NativeBookings
from desktop.services import ApiError

class BookingReviewTest(unittest.TestCase):
 def setUp(self):
  self.id='08adaba3-511e-4e51-94a2-c2b7c55f6711'
  self.job=dict(id=self.id,host_id='104',gizmo_id=45,gizmo_user_id=88,
                starts_at='2026-12-03T20:00:00Z',ends_at='2026-12-03T23:00:00Z',version='a')
  self.record=dict(id=45,status=0,note='1SHOT app request='+self.id,userId=88,users=[{'userId':88}],
                    date='2026-12-03T23:00:00',endDate='2026-12-04T02:00:00',hosts=[{'hostId':37}])
  self.gizmo=Mock();self.gizmo.hosts.return_value=[{'id':37,'number':104}]
  self.gizmo.request.return_value=self.record
  self.cloud=Mock()
  self.reviews=BookingReviews(self.cloud,NativeBookings(self.gizmo,self.cloud,None,0,60))
 def test_readback_distinguishes_detached_cancellation_and_drift(self):
  self.assertEqual(self.reviews.read_evidence(self.job),'active')
  self.record['status']=1
  self.assertEqual(self.reviews.read_evidence(self.job),'inactive')
  self.record['hosts']=[];self.record['status']=0
  self.assertEqual(self.reviews.read_evidence(self.job),'detached')
  self.record['users'].append({'userId':89})
  self.assertEqual(self.reviews.read_evidence(self.job),'different')
  self.gizmo.request.side_effect=ApiError('timeout')
  self.assertEqual(self.reviews.read_evidence(self.job),'unavailable')
  self.gizmo.request.side_effect=lambda method,path,**options:[] if path=='reservations' else None
  self.assertEqual(self.reviews.read_evidence({**self.job,'gizmo_id':None}),'ambiguous')
  self.assertTrue(all(c.args[0]=='GET' for c in self.gizmo.request.call_args_list))
 def test_lost_create_reply_is_recovered_by_unique_exact_marker_and_data(self):
  job={**self.job,'gizmo_id':None}
  self.gizmo.request.side_effect=lambda method,path,**options:[self.record] if path=='reservations' else self.record
  self.assertEqual(self.reviews.read_evidence(job),'active')
  self.assertEqual(job['observed_gizmo_id'],45)
  self.record['userId']=999
  self.assertEqual(self.reviews.read_evidence({**self.job,'gizmo_id':None}),'different')
  self.assertTrue(all(c.args[0]=='GET' for c in self.gizmo.request.call_args_list))
 def test_operator_actions_never_return_internal_guest_id_or_replay(self):
  answers=[self.job,{'ok':True},{'reviews':[{'id':self.id,'history':[]}],'observed_at':'now'}]
  self.cloud.desk.side_effect=answers
  self.assertTrue(self.reviews.action(self.id,'check')['ok'])
  self.assertEqual(self.cloud.desk.call_args_list[1],call('booking_review',operation='evidence',id=self.id,
                                                        data={'proof':'active','version':'a'}))
  self.assertEqual(self.reviews.rows[0]['status'],'review')
  self.assertNotIn('gizmo_user_id',self.reviews.rows[0])
  self.assertEqual(self.reviews.observed_at,'now')
  self.cloud.desk.side_effect=ApiError('offline')
  self.reviews.poll()
  self.assertEqual(len(self.reviews.rows),1)
  self.assertTrue(self.reviews.error)
