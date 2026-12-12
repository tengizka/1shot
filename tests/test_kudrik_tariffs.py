import copy
import json
import unittest
from datetime import datetime
from desktop import kudrik_tariffs as kt
from desktop.kudrik_report import Cancelled
from desktop.tbank import MSK

A = datetime(2026, 4, 1, tzinfo=MSK)
B = datetime(2026, 5, 1, tzinfo=MSK)


def line(i=31, name='3 часа Standart', qty=1, amount=499):
    return {'id':i,'timeProduct':{'productId':71},'productName':name,
            'quantity':qty,'unitPrice':amount/qty,'total':amount,'pointsTotal':0,'bundleLineId':None}


def inv(i=51,lines=None,method=4):
    ls=[line()] if lines is None else lines
    value=sum(l['total'] for l in ls)
    return {'id':i,'date':'2026-04-04T21:30:00Z','userId':111,'isVoided':False,'outstanding':0,'pointsTotal':0,
            'total':value,'invoicePayments':[{'id':i,'paymentMethodId':method,'amount':value}],
            'invoiceRefunds':[],'invoiceLines':ls}


def usage(i=51,j=31,face=10800,used=1800):
    return {'invoiceId':i,'invoiceLineId':j,'totalSeconds':face,'usedSeconds':used,'isVoided':False,'isDeleted':False,
            'isPaid':True,'productName':'Private customer text must never leave the process'}


class Fake:
    def __init__(self,invoices):self.invoices=invoices;self.requests=[]
    def __call__(self,path,params=None):
        self.requests.append((path,params))
        if path=='products/time':return [{'id':71,'name':'3 часа Standart'}]
        if path=='v2.0/paymentmethods':return {'data':[{'id':4,'name':'Банковская карта'},{'id':-3,'name':'Депозит'}]}
        if path=='v2.0/invoices':return {'data':self.invoices}
        raise AssertionError(path)


class PackageTest(unittest.TestCase):
    def run_report(self,rows,ob=(),get=None):
        coverage={};months={'2026-04':{'packages':[]}}
        get=get or Fake(rows)
        st=kt.prepare(get,[(A,B)],coverage,lambda:None)
        for uid,times in ob:kt.observe(st,uid,times)
        kt.finish(st,months,coverage)
        out=months['2026-04']['packages']
        self.assertTrue(all(kt.valid_package(p) for p in out))
        return out,coverage

    def test_paid_grant_deposit_refund_and_muted_pii(self):
        a,b,d=inv(),inv(52,[line(32,'standart 1 h',amount=0)]),inv(53,[line(33,'3 часа VIP',amount=599)],-3)
        f=inv(54,[line(34,'Пакет Ночь VIP',amount=999)])
        f['invoiceRefunds']=[{'id':80,'amount':299}]
        out,c=self.run_report([a,b,d,f,a],[(111,[usage(),usage(52,32,3600,2400),usage(53,33),usage(54,34)])])
        result={r['tariff']:r for r in out}
        self.assertEqual((result['standard_3h']['paid_units'], result['standard_3h']['used_paid_minutes'],result['standard_3h']['net_rub']),(1,30,499))
        self.assertEqual((result['standard_1h']['free_units'],result['standard_1h']['used_free_minutes']),(1,40))
        self.assertEqual((result['vip_3h']['unknown_units'],result['vip_3h']['net_rub']),(1,None))
        self.assertEqual((result['vip_night']['refund_rub'],result['vip_night']['net_rub'],result['vip_night']['unknown_units']),(299,700,1))
        self.assertNotIn('Private customer',json.dumps(result))
        self.assertEqual(c['package_rows_unmatched'],0)

    def test_refund_allocation_and_tender_not_guessed(self):
        a=inv(lines=[line(),line(32,'3 часа VIP')]);a['invoiceRefunds']=[{'id':88,'amount':100}]
        output,c=self.run_report([a])
        for r in output:
            self.assertEqual(r['unknown_units'],1)
            for k in ('refund_rub','net_rub','used_unknown_minutes','face_minutes'):
                self.assertIsNone(r[k])
        a=inv();del a['invoicePayments'];r=self.run_report([a])[0][0]
        self.assertEqual((r['unknown_units'],r['net_rub']),(1,None))

    def test_missing_invoice_expansion_boundaries_and_usage_join(self):
        earlier=inv(50);earlier['date']='2026-03-31T20:59:59Z'
        next_m=inv(52);next_m['date']='2026-04-30T21:00:00Z'
        broken=inv(55);del broken['invoiceLines']
        ignored=inv(56,[line(44,'Customer 99999')]);ignored['invoiceLines'][0]['timeProduct']=None
        a,other=inv(),inv(54,[line(33)])
        out,c=self.run_report([a,earlier,next_m,broken,ignored,other],[(222,[usage()]),(111,[usage(54,33),usage(54,33)])])
        self.assertEqual(len(out),1);r=out[0]
        self.assertEqual((r['paid_units'],r['usage_rows'],r['used_paid_minutes'],r['net_rub']),(2,0,None,998))
        self.assertEqual(c['invoice_rows_unusable'],1)
        self.assertEqual(c['package_usage_conflicts'],1)

    def test_pagination_failures_discard_partial_and_cancel_propagates(self):
        def bad(path,params=None):
            if path=='v2.0/invoices':return {'data':[inv()],'nextCursor':'same'}
            return Fake([])(path,params)
        out,c=self.run_report([],get=bad)
        self.assertEqual(out,[]);self.assertEqual(c['invoice_months_failed'],1)
        with self.assertRaises(Cancelled):
            kt.prepare(Fake([]),[(A,B)],{},lambda:(_ for _ in ()).throw(Cancelled()))

    def test_void_points_bundled_free_and_qty(self):
        void=inv();void['isVoided']=True
        p=inv(52,[line(50,'standart 1 h',amount=0)]);p['invoiceLines'][0]['pointsTotal']=50
        b=inv(54,[line(51,'standart 1 h',amount=0)]);b['invoiceLines'][0]['bundleLineId']=20
        many=inv(55,[line(34,'Пакет VIP 5h',qty=2,amount=1398)])
        out,c=self.run_report([p,b,void,many],[(111,[usage(55,34)])])
        res={r['tariff']:r for r in out}
        self.assertEqual(res['standard_3h']['void_units'],1)
        self.assertEqual(res['standard_1h']['unknown_units'],2)
        self.assertEqual(res['vip_5h']['paid_units'],2);self.assertIsNone(res['vip_5h']['used_paid_minutes'])
        good=next(iter(res.values()))
        self.assertFalse(kt.valid_package(dict(good,raw_guest_name='anything')))
        self.assertFalse(kt.valid_package(dict(good,tariff='Unexpected club text')))
        self.assertFalse(kt.valid_package(dict(good,refund_rub=float('nan'))))

if __name__=='__main__':unittest.main()
