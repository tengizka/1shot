"""Synthetic notes only. Exercise the same prepare → preview → selected local JSON path as the app."""
import json
import threading
import unittest
from datetime import datetime
from unittest.mock import patch

from desktop import kudrik_note_export as m


def note(i,text,**kw):
    return dict({'id':i,'userId':11,'createdTime':'2026-03-31T21:00:00Z','text':text},**kw)


class Fake:
    def __init__(self):
        self.calls=[];self.notes=[];self.broken=set()
    def request(self,method,path,params=None,timeout=None):
        self.calls.append((method,path,dict(params or {})))
        assert method=='GET'
        if path in self.broken:raise RuntimeError('private exception must not be forwarded')
        if path=='usergroups':return [{'id':8,'name':'Клиенты'},{'id':7,'name':'Служебные'}]
        if path=='users':
            if params['IsDeleted']=='true':return []
            return [dict(id=11,userGroupId=8,username='FictionalGuest',firstName='Серафим'),dict(id=30,userGroupId=7)]
        if path=='users/11/note':return {'notes':self.notes}
        raise AssertionError('unexpected endpoint')


class LocalTest(unittest.TestCase):
    def setUp(self):
        self.g=Fake();self.op=m.NotesExport(self.g)
        self.dt=patch.object(m,'datetime').start();self.dt.now.return_value=datetime(2026,6,2,12,tzinfo=m.MSK)
    def tearDown(self):
        self.op.clear();patch.stopall()
    def run_job(self,from_='2026-04-01',to='2026-04-30',auto=True):
        self.assertEqual(self.op.prepare(from_,to,auto),{'ok':True})
        self.op._thread.join(2)
        self.assertFalse(self.op._thread.is_alive())
        return self.op.state()
    def test_selected_file_wording_mask_and_no_external_payload(self):
        literal='Выдал 30 минут.\nЗа отзыв, не за депозит!'
        sensitive=note(2,'FictionalGuest Серафим: напиши на foo@example.net или @safehandle, +7 (999) 555-23-23; id:42. Ссылка https://example.net/person/1111')
        self.g.notes=[note(1,literal),sensitive,note(3,'Перенёс VIP на пятницу; пароль: private pass'),note(4,'исключить при просмотре')]
        st=self.run_job()
        self.assertEqual((st['phase'],st['count'],st['partial']),('ready',4,False))
        self.assertNotIn(literal,str(st));self.assertEqual(st['coverage']['notes_masked'],2)
        with self.assertRaises(ValueError):self.op.freeze(st['token'],[0])
        page=self.op.page(st['token'],0)['rows']
        self.assertEqual(next(r['date'] for r in page if r['text']==literal),'2026-04-01')
        self.assertNotIn('private pass',str(page));self.assertIn('Перенёс VIP на пятницу; [скрыто]',[r['text'] for r in page])
        for forbidden in ('FictionalGuest','Серафим','foo@example.net','@safehandle','999','https://','id:42'):
            self.assertNotIn(forbidden,str(page))
        chosen=[r['index'] for r in page if r['text']!='исключить при просмотре' and not r['text'].startswith('Перенёс VIP')]
        obj=json.loads(self.op.freeze(st['token'],chosen))
        self.assertEqual((obj['available'],obj['selected']),(4,2));self.assertIn(literal,[r['text'] for r in obj['notes']])
        for r in obj['notes']:self.assertEqual(set(r),{'date','text'})
        self.assertNotIn(st['token'],str(obj));self.assertNotIn('users/30/note',[p for _,p,_ in self.g.calls])
        self.assertTrue(all(v[0]=='GET' for v in self.g.calls))
    def test_period_exclusions_dedup_and_ambiguity(self):
        self.g.notes=[note(1,'ok'),note(1,'ok'),note(2,'amb'),note(2,'amb!'),note(3,'До',createdTime='2026-03-31T20:59:59Z'),
                      note(4,'После',createdTime='2026-04-30T21:00:00Z'),note(5,'Удалено',isDeleted=True),
                      note(6,'Автоматически (1SHOT Desk): за подписку'),note(7,'bad',userId=12),note(8,'x'*(m.MAX_NOTE+1)),
                      note(9,'not kept'),note(9,'not kept',isDeleted=True)]
        st=self.run_job(auto=False);c=st['coverage']
        self.assertEqual(st['count'],1);self.assertEqual(self.op.page(st['token'],0)['rows'][0]['text'],'ok')
        self.assertTrue(st['partial']);self.assertEqual(c['notes_duplicates'],2);self.assertEqual(c['notes_conflicting'],1)
        self.assertEqual(c['notes_automatic_excluded'],1);self.assertEqual(c['notes_outside'],2)
        self.assertEqual(c['notes_oversize'],1);self.assertEqual(c['notes_deleted'],2);self.assertEqual(c['notes_invalid'],1)
    def test_consent_token_validation_clear_and_no_zero_claim_on_failed_source(self):
        self.g.notes=[note(1,'30 минут')];st=self.run_job();token=st['token']
        self.op.page(token,0)
        for indices in ([True],[0,0],[-1],[1],[],None):
            with self.assertRaises(ValueError):self.op.freeze(token,indices)
        self.assertIn('error',self.op.page(token,True));self.assertIn('error',self.op.page('wrong',0))
        self.assertIn('error',self.op.page('\ud800',0));self.assertTrue(self.op.clear()['ok'])
        with self.assertRaises(ValueError):self.op.freeze(token,[0])
        self.g.broken={'users/11/note'};error=self.run_job();self.assertEqual(error['phase'],'error');self.assertTrue(error['partial'])
        self.assertNotIn('private',str(error));self.assertFalse(error['token'])
    def test_page_boundary_must_be_reviewed_and_limit(self):
        self.g.notes=[note(i+1,'Причина %d'%i) for i in range(30)]
        st=self.run_job();t=st['token'];self.assertEqual(st['pages'],2)
        self.assertEqual(len(self.op.page(t,0)['rows']),25)
        with self.assertRaises(ValueError):self.op.freeze(t,[25])
        self.assertEqual(len(self.op.page(t,1)['rows']),5);self.assertTrue(self.op.freeze(t,[25]))
        with patch.object(m,'MAX_BYTES',25):
            with self.assertRaisesRegex(ValueError,'15 МБ'):self.op.freeze(t,[25])
        with patch.object(m,'MAX_NOTES',3):
            st=self.run_job();self.assertEqual(st['count'],3);self.assertEqual(st['coverage']['notes_capacity_skipped'],27);self.assertTrue(st['partial'])
    def test_invalid_dates_no_calls(self):
        for f,t,a in [('2026-03-31','2026-04-02',True),('2026-04-03','2026-04-02',True),
                     ('2026-04-01','2026-06-02',True),('2026-W15-2','2026-04-10',True),('2026-04-01','2026-05-01',1)]:
            self.assertIn('error',self.op.prepare(f,t,a))
        self.assertFalse(self.g.calls)
    def test_masking_and_normal_text(self):
        for secret in ('пароль:\nне передавать','password: short','pass = ab123','API_KEY = a123','token: short','пин-код от входа 1234',
                       'Bearer ABCD','-----BEGIN PRIVATE KEY-----\nfoo','код из смс 8123'):
            self.assertEqual(m._mask(secret,()),(m.MASK,True),secret)
        for secret in ('звонить 8 (916) 333-64-12','TG: @test_user','t.me/example','example.ru/profile/444',
                       '5b040fc8-fc39-4b48-9694-3c627f82c2e0','user_id: 555','sk-live-safefaketokenpart123456',
                       'паспорт: 90 91 777777','4018 8888 8888 8888','123456789:FakeBotTokenPart0000','192.0.2.1','ИНН: 747483838384',r'C:\Users\Фёдор\Заметки','STEAM_0:1:123455'):
            self.assertTrue(m._mask(secret,())[1],secret)
        literal='С 01.04.2026: 2 × 30 минут — ок.\n\t+1 час за пополнение 1000 ₽.'
        self.assertEqual(m._mask(literal,()),(literal,False))
    def test_cancel_during_read_no_partial_result(self):
        entered=threading.Event();resume=threading.Event();request=self.g.request
        def delayed(*args,**kwargs):
            if args[1]=='users/11/note':entered.set();resume.wait(2)
            return request(*args,**kwargs)
        self.g.request=delayed;self.g.notes=[note(1,'Копия')]
        self.op.prepare('2026-04-01','2026-04-30',True);self.assertTrue(entered.wait(2))
        self.assertTrue(self.op.cancel()['ok']);resume.set();self.op._thread.join(2)
        self.assertEqual(self.op.state()['phase'],'cancelled');self.assertFalse(self.op.state()['count'])
        self.assertFalse(self.op.state()['token'])
if __name__=='__main__':unittest.main()
