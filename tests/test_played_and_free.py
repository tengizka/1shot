import unittest
from datetime import datetime,timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from desktop.accounts import span_hours
from desktop.engine import Store
from desktop.services import LegacyBridge

class SpanTests(unittest.TestCase):
 def test_formats(self):
  self.assertEqual(span_hours({'totalHours':12.5}),12.5)
  self.assertAlmostEqual(span_hours('1.02:30:00'),26.5)
  self.assertAlmostEqual(span_hours('03:15:00'),3.25)
  self.assertEqual(span_hours('7,5'),7.5)
  self.assertIsNone(span_hours('abc'))

class Gizmo:
 def __init__(self,left):self.left=left
 def hosts(self):return [{'id':5,'number':13,'state':0},{'id':6,'number':14,'state':0}]
 def sessions(self):return [{'hostNumber':13,'userId':7}]
 def request(self,method,path,**kw):return {'userId':7,'availableTime':self.left}

class FreeAtTests(unittest.TestCase):
 def test_busy_host_gets_end_time(self):
  rows={r['host_id']:r for r in LegacyBridge(Gizmo(5400),None,None).collect_hosts()}
  left=(datetime.fromisoformat(rows['13']['free_at'])-datetime.now(timezone.utc)).total_seconds()
  self.assertTrue(5600<left<=5700);self.assertNotIn('free_at',rows['14'])
 def test_long_deposit_has_no_end_time(self):
  rows={r['host_id']:r for r in LegacyBridge(Gizmo(20*3600),None,None).collect_hosts()}
  self.assertIsNone(rows['13']['free_at'])

 def test_restart_window_survives_desk_restart_and_expires_per_pc(self):
  gizmo=Gizmo(5400)
  with TemporaryDirectory() as folder, patch('desktop.services.time.time') as clock:
   store=Store(Path(folder)/'desk.sqlite3')
   clock.return_value=1000
   LegacyBridge(gizmo,None,store).collect_hosts()
   gizmo.sessions=lambda:[]
   bridge=LegacyBridge(gizmo,None,store)
   clock.return_value=1005
   rows={row['host_id']:row for row in bridge.collect_hosts()}
   self.assertEqual(rows['13']['status'],'busy')
   self.assertEqual(rows['13']['availability_state'],'restarting')
   self.assertNotIn('free_at',rows['13'])
   self.assertEqual(rows['14']['status'],'free')
   bridge=LegacyBridge(gizmo,None,store)
   clock.return_value=1304
   self.assertEqual(bridge.collect_hosts()[0]['status'],'busy')
   clock.return_value=1305
   self.assertEqual(bridge.collect_hosts()[0]['status'],'free')

 def test_elapsed_restart_never_overrides_unavailable_and_stale_sample(self):
  gizmo=Gizmo(None)
  bridge=LegacyBridge(gizmo,None,None)
  with patch('desktop.services.time.time',return_value=1000):
   bridge.collect_hosts()
   gizmo.sessions=lambda:[]
   self.assertEqual(bridge.collect_hosts()[0]['availability_state'],'restarting')
  gizmo.hosts=lambda:[{'id':5,'number':13,'state':None}]
  with patch('desktop.services.time.time',return_value=1310):
   self.assertEqual(bridge.collect_hosts()[0]['availability_state'],'unavailable')
  with patch('desktop.services.time.monotonic',side_effect=[0,13]):
   with self.assertRaisesRegex(RuntimeError,'слишком долго'):
    bridge.collect_hosts()

class ClubStats:
 def __init__(self):self.calls=[]
 def request(self,method,path,**kw):
  self.calls.append(kw.get('params'))
  return [{'userId':7,'totalSpan':{'totalHours':41.26}},{'userId':9,'hours':'03:30:00'}]

class PlayedHoursTests(unittest.TestCase):
 def test_one_club_read_serves_every_guest(self):
  import time
  from desktop.accounts import Accounts
  accounts=Accounts.__new__(Accounts);accounts.gizmo=ClubStats()
  accounts.statistics(7)  # counting starts in the background
  for _ in range(50):
   if accounts._hours['by_user'] is not None:break
   time.sleep(.02)
  self.assertEqual(accounts.statistics(7)['hours'],41.3)
  self.assertEqual(accounts.statistics(9)['hours'],3.5)
  self.assertEqual(accounts.statistics(12)['hours'],0.0,'a guest missing from the club table has played 0 hours')
  self.assertEqual(len(accounts.gizmo.calls),1);self.assertNotIn('userId',accounts.gizmo.calls[0]);self.assertGreater(accounts.gizmo.calls[0]['max'],100)
