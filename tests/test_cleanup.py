import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import desktop


class CleanupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        digest = hashlib.sha256(b"old").hexdigest()
        manifest = {"ggml-tiny.bin": digest, "whisper.dll": digest}
        override = patch.object(desktop, "_LEGACY_SPEECH", manifest)
        override.start()
        self.addCleanup(override.stop)

    def put(self, name, data=b"old"):
        path = self.base / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_layouts_and_preservation(self):
        obsolete = [self.put(name) for name in (
            "native-v2/ggml-tiny.bin", "models/ggml-tiny.bin",
            "Lib/site-packages/whisper.dll")]
        keep = [self.put(name) for name in (
            "native-v2/loopback.dll", "models/yamnet.tflite", "recordings/ggml-tiny.bin",
            "library.json", "settings.json", "models/whisper.dll")]
        changed = self.put("native-v2/whisper.dll", b"custom")
        for _ in range(2):
            desktop._cleanup_legacy_speech(self.base)
        self.assertFalse(any(p.exists() for p in obsolete))
        self.assertTrue(all(p.read_bytes() == b"old" for p in keep))
        self.assertEqual(changed.read_bytes(), b"custom")

    def test_retry(self):
        model = self.put("models/ggml-tiny.bin")
        with patch.object(Path, "unlink", side_effect=PermissionError):
            desktop._cleanup_legacy_speech(self.base)
        self.assertTrue(model.exists())
        desktop._cleanup_legacy_speech(self.base)
        self.assertFalse(model.exists())

    def test_skip_linked_parent(self):
        target = self.put("Lib/site-packages/whisper.dll")
        original = Path.lstat

        def linked(path):
            info = original(path)
            if path == self.base / "Lib":
                from types import SimpleNamespace
                return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=1024)
            return info

        with patch.object(Path, "lstat", linked):
            desktop._cleanup_legacy_speech(self.base)
        self.assertTrue(target.exists())
