import os
from datetime import datetime
import json
import unittest
from unittest.mock import Mock, patch
from desktop.kudrik_report import SINCE, MSK, KIND, category, collect, Cancelled, KudrikReport, _safe_report

NOW=datetime(2026,5,1,12,tzinfo=MSK)
class FakeGizmo:
    def __init__(self):self.paths=[]
    def request(self,method,path,params,timeout):
        assert method=='GET'
        self.paths.append(path)
        if path=='users':
            return [{'id':5,'username':'PRIVATE-NAME','phone':'PRIVATE-PHONE'}] if params['IsDeleted']=='false' else [{'id':7,'isDeleted':True}]
        if path.endswith('/note'):
            if path.startswith('users/7/'):raise RuntimeError('PRIVATE-ERROR')
            base={'createdTime':'2026-03-31T21:00:00Z','id':1,'userId':5,'text':'начислил 1 час за отзыв PRIVATE-NOTE'}
            return [base,base.copy(),dict(base,id=2,text='не выдан 1 час за отзыв'),dict(base,id=3,text='PRIVATE-MISC'),dict(base,id=4,createdTime='2026-02-01'),dict(base,id=5,isDeleted=True),dict(base,id=None),dict(base,id=6,text='Автоматически (1SHOT Desk): выдан 1 час STANDART за промокод LEVELUP при регистрации')]
        if path.endswith('/producttimeextended'):return []
        if path=='reports/sessionslog':
            row=dict(id=14,userId=5,startTime='2026-04-04T17:00:00Z',endTime='2026-04-04T18:00:00Z',totalMinutes=60)
            return {'sessions':[row,row.copy()]}
        if path=='reports/overview':return {'totalRevenue':999,'averageUtilizationPercentage':31.2,'uniqueMembersLogins':7}
        if path=='reports/sale':return {'sessionTimeMinutes':25,'productTotal':100,'fixedTimeTotal':60}
        raise RuntimeError('unavailable')
class Store:
    def __init__(self):self.data={}
    def set(self,k,v):self.data[k]=v
    def get(self,k):return self.data.get(k)
class Test(unittest.TestCase):
    def run_collect(self):return collect(FakeGizmo(),NOW,lambda *_:None,lambda:False)
    def test_scopes_and_unavailable(self):
        r=self.run_collect();self.assertIsNotNone(_safe_report(r));m=r['months'][0];c=r['coverage']
        self.assertEqual(len(r['months']),1)
        self.assertEqual(r['period_until'],'2026-05-01')
        self.assertEqual([m[k] for k in ('notes','grant_mentions','grant_minutes','auto_notes','manual_or_unmarked_notes')],[4,2,120,1,3])
        self.assertEqual(m['categories']['other_note']['notes'],1)
        self.assertEqual(m['categories']['ambiguous']['minutes'],0)
        self.assertEqual([c[k] for k in ('accounts_read','accounts_failed','duplicate_notes','notes_unkeyed','notes_deleted','notes_outside')],[1,1,1,1,1,1])
        self.assertEqual([m[k] for k in ('played_minutes','paid_played_minutes','free_played_minutes','unknown_played_minutes','sold_metered_minutes')],[60,None,None,60,25])
        self.assertNotIn('PRIVATE',json.dumps(r))
        self.assertNotIn('userId',json.dumps(r))
    def test_defensive_and_cancel(self):
        g=FakeGizmo();g.request=lambda *args,**kwargs:None
        r=collect(g,NOW,lambda *_:None,lambda:False);self.assertIsNone(r['months'][0]['notes']);self.assertIsNone(r['months'][0]['played_minutes'])
        with self.assertRaises(Cancelled):collect(g,NOW,lambda *_:None,lambda:True)
    def test_parser(self):
        for msg in ('не начислил 1 час', 'выдано 30 минут?','выдал напиток, играл 3 часа', 'завтра надо выдать 1 час'):
            self.assertEqual(category(msg)[2],0)
        self.assertEqual(category('+30 минут за подписку'),('telegram',True,30))
        self.assertEqual(category('начислено время за отзыв'),('review',True,0))
        self.assertEqual(category('компенсация выдал 0,5 часа'),('compensation',True,30))
    def test_manual_send_only(self):
        cloud=Mock();cloud.desk.return_value={'ok':True};st=Store();r=KudrikReport(FakeGizmo(),cloud,st)
        with patch('desktop.kudrik_report.datetime') as dt:
            dt.now.return_value=NOW;r._collect()
        cloud.desk.assert_not_called();self.assertEqual(r.phase,'ready')
        self.assertIn('error',r.send(False));self.assertIn('error',r.send(1));cloud.desk.assert_not_called()
        self.assertTrue(r.send(True)['ok']);self.assertEqual(cloud.desk.call_count,1)
        self.assertTrue(r.send(True)['ok']);self.assertEqual(cloud.desk.call_count,1)
        self.assertEqual(cloud.desk.call_args.kwargs['kind'],KIND)
        self.assertNotIn('PRIVATE',json.dumps(cloud.desk.call_args.kwargs))
        r.report['months'][0]['externalText']='bad';self.assertIsNone(_safe_report(r.report))
    def test_bridge_permissions(self):
        from desktop.app import App as Desk
        api=Mock();api.owner_tools_available=False;api.kudrik.snapshot.return_value={'report':None}
        self.assertIn('error',Desk.kudrik_send(api,True));self.assertIn('error',Desk.kudrik_prepare(api));api.kudrik.send.assert_not_called()
        self.assertFalse(Desk.kudrik_state(api)['owner'])
if __name__=='__main__':unittest.main()
