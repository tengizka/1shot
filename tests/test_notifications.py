import tempfile
import unittest
from pathlib import Path
from desktop.engine import Store
from desktop.notifications import NotificationGate
from desktop.sound import Sound, PRESETS, PEAK, _read_pcm
import wave, struct

class NotificationsTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.store=Store(Path(self.tmp.name)/'state.sqlite')
    def test_once_including_restart_and_offline_replay(self):
        gate=NotificationGate(self.store)
        events={'1':{'kind':'created'},'2':{'kind':'attention'}}
        self.assertEqual(len(gate.consume(events)),2)
        self.assertEqual(gate.consume(events),[])
        self.assertEqual(NotificationGate(self.store).consume(events),[])
        events['3']={'kind':'waiting'}
        self.assertEqual(len(NotificationGate(self.store).consume(events)),1)
    def test_existing_alerts_do_not_replay_at_upgrade(self):
        self.store.set('alerts',{'20':{'kind':'created'}})
        self.store.set('event_cursor',25)
        self.assertEqual(NotificationGate(self.store).consume({'24':{},'25':{}}),[])
    def test_persist_before_effect_and_no_replay_after_failure(self):
        gate=NotificationGate(self.store);gate.consume({'8':{}})
        self.assertEqual(self.store.get('notice_cursor'),8)
        self.assertEqual(NotificationGate(self.store).consume({'8':{}}),[])
    def test_local_sounds_and_simple_settings(self):
        sound=Sound(Path(self.tmp.name),self.store)
        self.assertEqual(len(PRESETS),5)
        for preset in PRESETS:
            sound.configure({'preset':preset,'volume':20,'enabled':False})
            self.assertGreater(sound.path().stat().st_size,1000)
        self.assertEqual(Sound(Path(self.tmp.name),self.store).settings['preset'],list(PRESETS)[-1])
        with self.assertRaises(ValueError):sound.configure({'preset':'bad'})
    def test_old_saved_preset_falls_back(self):
        self.store.set('sound',{'preset':'chime','volume':40,'enabled':True,'events':{'created':'glass'}})
        sound=Sound(Path(self.tmp.name),self.store)
        self.assertEqual((sound.settings['preset'],sound.settings['volume'],sound.settings['events']),('soft',40,{}))

    def test_loud_render_and_gain(self):
        s=Sound(Path(self.tmp.name),self.store)
        self.assertEqual(s.settings['duration'],120)
        self.assertEqual(s.settings['volume'],100)
        rate,_,pcm=_read_pcm(s.path())
        peak=max(abs(i) for i in pcm)
        self.assertTrue(PEAK-1<=peak<=PEAK)
        self.assertGreater(sum(i*i for i in pcm)/len(pcm), 10000**2)
        s.configure({'volume':50})
        self.assertAlmostEqual(max(abs(i) for i in _read_pcm(s.path())[2]),peak/2,delta=1)

    def test_loop_stop_preview_mute_and_stale_deadline(self):
        events=[];timers=[]
        class Timer:
            def __init__(self,d,callback,args):
                self.seconds,self.fire=d,lambda:callback(*args)
                timers.append(self)
            def start(self): pass
            def cancel(self): pass
        s=Sound(Path(self.tmp.name),self.store,lambda path,loop=False:events.append((path,loop)),Timer)
        a=s.play();self.assertTrue(events[-1][1]);self.assertEqual(timers[-1].seconds,120)
        self.assertIsNone(s.play_preset('bell'),'preview must not replace a real alert')
        s.play();timers[0].fire();s.stop(a);self.assertTrue(s.status()['playing'])
        timers[-1].fire();self.assertFalse(s.status()['playing']);self.assertEqual(events[-1],(None,False))
        s.configure({'duration':0});count=len(timers);s.play();self.assertEqual(count,len(timers))
        s.configure({'enabled':False});self.assertFalse(s.status()['playing'])
        self.assertIsNone(s.play());self.assertIsNone(s.play_preset('bell'))
        s.configure({'enabled':True});s.play_preset('bell')
        self.assertEqual(timers[-1].seconds,3);self.assertFalse(events[-1][1])
        s.stop()

    def test_custom_file_local_copy_validation_and_level(self):
        s=Sound(Path(self.tmp.name),self.store)
        source=Path(self.tmp.name)/'tone.wav'
        with wave.open(str(source),'wb') as f:
            f.setparams((1,2,16000,0,'NONE',''))
            f.writeframes(struct.pack('<h',1234)*16000)
        s.import_wav(source);source.unlink()
        self.assertEqual(s.status()['custom_name'],'tone.wav')
        other=Sound(Path(self.tmp.name),self.store)
        self.assertEqual(other.settings['preset'],'custom')
        other.configure({'volume':20})
        self.assertAlmostEqual(max(_read_pcm(other.path())[2]),PEAK*.2,delta=1)
        source.write_bytes(b'Not audio')
        with self.assertRaises(ValueError):other.import_wav(source)
        self.assertEqual(other.settings['preset'],'custom')
        for path in ('https://host/file.wav','//host/public/file.wav','bad.exe'):
            with self.assertRaises((ValueError,OSError)):other.import_wav(path)
    def test_app_mute_blocks_new_alarm(self):
        from desktop.app import App
        from unittest.mock import Mock
        import time
        app=App.__new__(App);app.sound=Mock();app.exiting=False;app.muted_until=time.time()+300
        self.assertIsNone(app.alarm('created'));app.sound.play.assert_not_called()
        app.muted_until=0;app.alarm('created');app.sound.play.assert_called_once_with('created')
