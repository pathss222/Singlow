import os
import unittest
import uuid
import tempfile
from pathlib import Path
from desktop import claim_window, startup_help


class LaunchTests(unittest.TestCase):
    @unittest.skipUnless(os.name=="nt", "Windows event")
    def test_reopen(self):
        from desktop import kernel
        name="Local\\Singlow.Test."+uuid.uuid4().hex
        event=claim_window(name)
        try:
            self.assertIsNone(claim_window(name))
            self.assertEqual(kernel.WaitForSingleObject(event,0),0)
            self.assertEqual(kernel.WaitForSingleObject(event,0),258)
        finally:
            kernel.CloseHandle(event)

    def test_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            message,_=startup_help("Python.Runtime.Loader.Initialize",Path(tmp))
            self.assertIn("Python.Runtime.dll",message)
            self.assertNotIn("WebView2",message)
