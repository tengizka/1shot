import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

from desktop.app import App


class KudrikNotesSaveTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.desk=App.__new__(App)
        self.desk.owner_tools_available=True
        self.desk.kudrik_notes=Mock()
        self.desk.kudrik_notes.freeze.return_value=b'{"notes":[{"text":"local"}]}'
        self.desk.kudrik_notes.state.return_value={'token':'current'}
        self.dialog=Mock()
        self.desk.window=types.SimpleNamespace(create_file_dialog=self.dialog)
        webview=types.SimpleNamespace(FileDialog=types.SimpleNamespace(SAVE=100))
        patcher=patch.dict('sys.modules',{'webview':webview})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_owner_gate_applies_to_every_notes_method(self):
        self.desk.owner_tools_available=False
        for method,args in [('state',()),('prepare',('','','')),('cancel',()),('clear',()),('page',('current',0)),('save',('current',[0],True))]:
            self.assertIn('error',getattr(self.desk,'kudrik_notes_'+method)(*args))
        self.assertEqual(self.desk.kudrik_notes.mock_calls,[])
        self.dialog.assert_not_called()

    def test_no_write_without_true_confirmation_and_valid_selection(self):
        self.assertIn('error',self.desk.kudrik_notes_save('current',[0],1))
        self.desk.kudrik_notes.freeze.assert_not_called()
        self.desk.kudrik_notes.freeze.side_effect=ValueError('Больше нет такой сводки')
        self.assertIn('error',self.desk.kudrik_notes_save('current',[0],True))
        self.dialog.assert_not_called()

    def test_native_save_dialog_cancel_then_selected_json(self):
        self.dialog.return_value=None
        self.assertEqual(self.desk.kudrik_notes_save('current',[0],True),{'cancelled':True})
        self.assertEqual(list(self.root.iterdir()),[])
        self.dialog.return_value=[str(self.root/'notes')]
        self.assertEqual(self.desk.kudrik_notes_save('current',[0],True),{'ok':True,'count':1})
        self.assertEqual(json.loads((self.root/'notes.json').read_bytes())['notes'],[{'text':'local'}])
        self.desk.kudrik_notes.freeze.assert_called_with('current',[0])
        self.assertIn('save_filename',self.dialog.call_args.kwargs)

    def test_no_overwrites_other_extensions_or_replaced_preview(self):
        old=self.root/'exists.json'
        old.write_text('leave intact')
        for path in [old,self.root/'wrong.exe']:
            self.dialog.return_value=str(path)
            self.assertIn('error',self.desk.kudrik_notes_save('current',[0],True))
        self.assertEqual(old.read_text(),'leave intact')
        self.desk.kudrik_notes.state.return_value={'token':'new'}
        self.dialog.return_value=str(self.root/'new.json')
        self.assertIn('error',self.desk.kudrik_notes_save('current',[0],True))
        self.assertEqual(list(self.root.iterdir()),[old])
