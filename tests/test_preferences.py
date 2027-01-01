import os
import tempfile
import unittest
from unittest.mock import patch
from desktop import Bridge


class TestPreferences(unittest.TestCase):
    def test_song_and_cover_identity(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"LOCALAPPDATA": folder}):
            b = Bridge()
            self.assertEqual(b.song_info("트윙클", "StelLive")["page"], "멜론")
            self.assertEqual(b.song_info("am00:02", "아세리")["page"], "TuneCore Japan")
            self.assertTrue(b.save_song("Twinkle", "StelLive", "sample", 123, False))
            self.assertEqual(Bridge().song_info("Twinkle", "스텔라이브")["saved"]["text"], "sample")
            self.assertNotIn("saved", b.song_info("Twinkle", "Other"))
            self.assertTrue(b.save_song("Test", "Artist", "test", 90, False, "video A"))
            self.assertIsNone(b.saved_cover("video B"))
            self.assertEqual(Bridge().saved_cover("video A")["text"], "test")
            b.forget_cover("video A")
            self.assertIsNone(b.saved_cover("video A"))

    def test_write_reopen_recover(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.dict(os.environ, {"LOCALAPPDATA": folder}),
        ):
            bridge = Bridge()
            expected = {
                "original": "#fefefe",
                "reading": "#cdcdcd",
                "outline": "#121314",
                "weight": 0,
                "automatic": False,
                "motion": 150,
                "readingScale": 1.35,
                "contrast": True,
                "autoListen": False,
                "linkPlayback": False,
                "autoUpdate": False,
                "coverLookup": False,
                "vocalSync": False,
                "shadow": True,
                "opacity": 0.8,
                "scale": 1.1,
                "dim": 34,
            }
            self.assertEqual(bridge.load_preferences(), {})
            bridge.save_preferences(dict(expected, track="private"))
            self.assertEqual(Bridge().load_preferences(), expected)
            bridge.save_preferences(
                dict(automatic=True, scale=800, shadow="yes", outline="bad")
            )
            self.assertEqual(Bridge().load_preferences(), {"automatic": True})
            bridge._prefs_path().write_text("{bad", encoding="utf8")
            self.assertEqual(Bridge().load_preferences(), {})
