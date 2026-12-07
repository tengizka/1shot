import unittest
from desktop.owner_privacy import OwnerPrivacy


class GateTests(unittest.TestCase):
    def test_profile_and_config_required(self):
        for trusted,pin in [(False,'8142'),(False,''),(True,'xx')]:
            gate=OwnerPrivacy(trusted,pin)
            self.assertFalse(gate.configured)
            self.assertNotIn('ok',gate.unlock('8142'))
            self.assertFalse(gate.allowed())
    def test_unconfigured_trusted_profile_keeps_existing_access(self):
        gate=OwnerPrivacy(True,'')
        self.assertFalse(gate.configured)
        self.assertTrue(gate.allowed())
    def test_relock_and_timeout(self):
        clock=[100.]
        gate=OwnerPrivacy(True,'8142',lambda:clock[0])
        self.assertFalse(gate.allowed())
        self.assertEqual(gate.unlock('00'),{'error':'Неверный код.'})
        self.assertTrue(gate.unlock('8142')['ok'])
        self.assertTrue(gate.allowed())
        gate.lock();self.assertFalse(gate.allowed())
        self.assertTrue(gate.unlock('8142')['ok'])
        clock[0]+=300
        self.assertFalse(gate.allowed())
    def test_rate_limit(self):
        clock=[100.]
        gate=OwnerPrivacy(True,'8142',lambda:clock[0])
        for _ in range(5):gate.unlock('00')
        self.assertNotIn('ok',gate.unlock('8142'))
        clock[0]+=60
        self.assertTrue(gate.unlock('8142')['ok'])

    def test_native_methods_fail_before_reading_any_guest_or_operation(self):
        from desktop.app import App
        app=App.__new__(App)
        names={'club_stats_state':(), 'refresh_club_stats':(), 'delete_test_account':(1,), 'start_data_export':(),
               'data_export_state':(), 'test_order':('fixture',), 'test_free_hour':('fixture',),
               'test_accounts':(), 'start_regulars':(4,100), 'regulars_state':(), 'promo_notes_start':('fixture',),
               'promo_notes_day':(), 'promo_notes_state':()}
        for trusted,pin in [(False,'8142'),(True,'8142'),(True,'bad')]:
            app._owner_privacy=OwnerPrivacy(trusted,pin)
            if not trusted: self.assertFalse(app.unlock_tengiz_section('8142').get('ok'))
            for name,args in names.items():
                with self.subTest(method=name, trusted=trusted):
                    self.assertIn('error',getattr(app,name)(*args))

if __name__=='__main__':unittest.main()
