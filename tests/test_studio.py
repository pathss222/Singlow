import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import sys

from desktop import Bridge, clean_preferences


class StudioTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder=Path(tmp.name)
        env=patch.dict(os.environ, LOCALAPPDATA=tmp.name)
        env.start()
        self.addCleanup(env.stop)
        self.api=Bridge()
        self.uid=self.api.remember_track(dict(title="Sample",artist="Demo",text="test"))["id"]

    def test_backup(self):
        self.api.practice_notes(self.uid,{"marks":{"1":True}})
        self.api.custom_data("dictionary",{"test":"테스트"})
        view=MagicMock()
        view.windows[0].create_file_dialog.return_value=str(self.folder/"backup.zip")
        with patch.dict(sys.modules,webview=view):
            self.api.storage_action("backup")
            self.api.library_remove(self.uid)
            self.api.storage_action("restore")
        self.assertTrue(self.api.practice_notes(self.uid)["marks"]["1"])
        self.assertEqual(self.api.custom_data("dictionary"),{"test":"테스트"})

    def test_recording_path(self):
        content=base64.b64encode(bytes.fromhex("1a45dfa30000")).decode()
        key=self.api.recording_save(self.uid,content)
        self.assertEqual(self.api.recording_read(self.uid,key),content)
        with self.assertRaises(ValueError):self.api.recording_save("../",content)
        with self.assertRaises(ValueError):self.api.recording_read(self.uid,"../")
        self.api.recording_delete(self.uid,key)
        self.assertEqual(self.api.recordings(self.uid),[])

    def test_settings(self):
        prefs=clean_preferences(dict(posX=3,posY=0.4,keys=dict(play="Ctrl+Alt+P",overlay="P"),tray=False))
        self.assertEqual(prefs,dict(posY=0.4,keys=dict(play="Ctrl+Alt+P"),tray=False))
