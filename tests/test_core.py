import asyncio
import random
import sys
import types
import unittest
from unittest.mock import patch

import desktop
from main import recognize_pcm
from reading import convert


class TestCore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.audio = random.Random(12).randbytes(48000 * 8 * 4)

    def test_device(self):
        device = dict(
            index=5,
            name="Headphones",
            isLoopbackDevice=True,
            maxInputChannels=2,
            defaultSampleRate=48000,
        )
        audio = self.audio

        class Output:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def get_loopback_device_info_generator(self):
                yield device

            def get_default_wasapi_loopback(self):
                return device

            def open(self, **kwargs):
                assert kwargs["input_device_index"] == 5
                step = 4 * 1024
                for i in range(0, len(audio), step):
                    kwargs["stream_callback"](audio[i : i + step], 1024, {}, 0)
                return self

        mock = types.SimpleNamespace(PyAudio=Output, paContinue=0, paInt16=8)
        with patch.dict(sys.modules, {"pyaudiowpatch": mock}):
            bridge = desktop.Bridge()
            self.assertEqual(bridge.outputs(), ["Headphones"])
            with patch(
                "main.recognize_pcm", return_value={"offset": 12.123}
            ) as recognize:
                match = bridge.capture("Headphones")
                self.assertEqual(len(recognize.call_args.args[0]), 5 * 16000 * 2)
            self.assertAlmostEqual(match["offset"], 12.123, delta=0.025)
            self.assertIn("error", bridge.capture("missing"))

    def test_japanese_pronoun(self):
        self.assertEqual(convert(["また私だね。"]), ["마타 와타시다네。"])
        self.assertEqual(
            convert(["私の", "私たち", "私立", "私物", "わたくし"], "ja"),
            ["와타시노", "와타시타치", "시리츠", "시부츠", "와타쿠시"],
        )

    def test_silence(self):
        with self.assertRaises(ValueError):
            desktop.downmix(bytes(5000), 2, 48000)

    def test_readings(self):
        self.assertEqual(
            convert(["夜空に君を探してる", "Hello world", "안녕"]),
            ["요조라니 키미오 사가시테루", "헬로 월드", ""],
        )
        self.assertEqual(convert(["你好"]), ["니하오"])

    def test_lookup(self):
        from shazamio import Shazam

        response = {
            "track": {"title": "Sample", "subtitle": "Artist"},
            "matches": [{"offset": 17.5}],
        }
        with patch.object(Shazam, "recognize", return_value=response):
            self.assertEqual(
                asyncio.run(recognize_pcm(bytes(256000))),
                {"title": "Sample", "artist": "Artist", "offset": 17.5},
            )
