import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import httpx
import updater as u
from desktop import Bridge


def package(extra=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name in u.FILES | {"public/index.html", "public/app.js", "public/style.css"}:
            z.writestr(name, "v1.10.0" if name == "VERSION" else "")
        if extra:
            z.writestr(extra, "")
    return buf.getvalue()


class Updates(unittest.TestCase):
    def test_update(self):
        data = package()
        asset = dict(name=u.ASSET, size=len(data), digest="sha256:" + hashlib.sha256(data).hexdigest())
        meta = dict(tag_name="v1.10.0", assets=[asset], draft=False, prerelease=False)

        def reply(req):
            if req.url.host == "api.github.com":
                return httpx.Response(200, json=meta)
            if req.url.host == "github.com":
                return httpx.Response(302, headers={"Location": "https://release-assets.githubusercontent.com/test"})
            return httpx.Response(200, content=data)

        with tempfile.TemporaryDirectory() as tmp, httpx.Client(transport=httpx.MockTransport(reply)) as client:
            cache = Path(tmp) / "cache"
            u.stage(client, "v2.0.0", cache)
            self.assertFalse(cache.exists())
            u.stage(client, "v1.9.0", cache)
            self.assertEqual(u.activate(cache, Path(tmp), "v1.9.0"), "v1.10.0")
            previous = cache.read_bytes()
            asset["digest"] = "invalid"
            with self.assertRaises(ValueError):
                u.stage(client, "v1.9.0", cache)
            self.assertEqual(previous, cache.read_bytes())
            cache.write_bytes(previous[:-1])
            with patch.object(u, "CACHE", cache), patch.object(u, "BASE", Path(tmp)), patch.object(u, "current", ""):
                self.assertEqual(u.launch(lambda: "bundled"), "bundled")

    def test_scope(self):
        for name in ("../escape", "updater.py", "public/../desktop.py", "public/app.JS"):
            with self.assertRaises(ValueError):
                u.unpack(package(name))
        with patch.object(u, "current", "v1.2.0"), patch.object(u.threading, "Thread") as worker:
            u.start(False)
            worker.assert_not_called()

    def test_playback_default(self):
        b = Bridge()
        b._watch_id = 1
        b._media_identity = ("player", "song")
        with patch("media_session.control", return_value=True), patch.object(b, "load_preferences") as prefs:
            prefs.return_value = {}
            self.assertTrue(b.control_media(1, "song", "pause"))
            prefs.return_value = {"linkPlayback": False}
            self.assertFalse(b.control_media(1, "song", "pause"))
