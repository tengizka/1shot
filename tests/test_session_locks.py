import os
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch
from desktop.accounts import session_record
from desktop.engine import UnsafeOperation
from desktop.session_locks import SessionLocks

class LockPilot(unittest.TestCase):
    def setUp(self):
        self.pilot=self.enterContext(patch.dict(os.environ, {'GIZMO_GUEST_LOCK_PILOT_PC':'104'}))
        self.raw=dict(userId=7,hostId=37,hostNumber=104,lastLogin='2026-12-04T00:00:00')
        self.host=dict(id=37,number=104,state=0,modifiedTime='a')
        self.g=Mock()
        self.g.host.side_effect=lambda _id:self.host.copy()
        self.g.sessions.side_effect=lambda:[self.raw.copy()]
        self.g.lock.side_effect=lambda _id,value:self.host.update(state=2 if value else 0,modifiedTime=self.host['modifiedTime']+'1')
        self.journal={}
        self.store=Mock(get=self.journal.get,set=self.journal.__setitem__)
        self.op=SessionLocks(self.g,self.store,Mock(),session_record)
        self.cmd=dict(gizmo_user_id=7,payload=session_record(self.raw),created_at=datetime.now(timezone.utc).isoformat())

    def test_round_trip(self):
        self.assertEqual(self.op.status(self.cmd['payload']),'unlocked')
        self.op.execute(self.cmd,True)
        self.assertEqual(self.op.status(self.cmd['payload']),'locked')
        self.op.execute(self.cmd,False)
        self.assertEqual(self.op.status(self.cmd['payload']),'unlocked')
        self.assertEqual([x.args for x in self.g.lock.call_args_list],[(37,True),(37,False)])

    def test_admin_lock_not_released(self):
        self.host.update(state=2,modifiedTime='staff')
        self.assertIsNone(self.op.status(self.cmd['payload']))
        with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,False)
        self.g.lock.assert_not_called()

    def test_changed_stamp_after_own_lock_is_not_released(self):
        self.op.execute(self.cmd,True)
        self.host['modifiedTime']='staff'
        with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,False)
        self.g.lock.assert_called_once_with(37,True)

    def test_different_player_or_new_session_is_not_unlocked(self):
        self.op.execute(self.cmd,True)
        for replacement in ({'userId':8}, {'lastLogin':'later'}):
            with patch.dict(self.raw,replacement):
                with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,False)
        self.g.lock.assert_called_once_with(37,True)

    def test_slow_or_lost_reply_is_not_replayed(self):
        self.op.execute(self.cmd,True)
        self.g.lock.side_effect=TimeoutError()
        with self.assertRaises(TimeoutError):self.op.execute(self.cmd,False)
        with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,False)
        self.assertEqual(self.g.lock.call_count,2)

    def test_pilot_off_or_command_expired(self):
        with patch.dict(os.environ,{'GIZMO_GUEST_LOCK_PILOT_PC':''}):
            self.assertIsNone(self.op.status(self.cmd['payload']))
            with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,True)
        with patch.dict(self.cmd,created_at='2025-01-01T00:00:00Z'):
            with self.assertRaises(UnsafeOperation):self.op.execute(self.cmd,True)
        self.g.lock.assert_not_called()
