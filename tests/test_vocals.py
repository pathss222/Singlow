import unittest
import numpy as np
from vocals import VocalGate, Detector, VocalMonitor
from unittest.mock import patch
import queue


def vowel():
    """Synthetic vowel formants and vibrato as a non-melodic test signal."""
    t = np.arange(64000) / 16000
    pitch = 355 * (1 + 0.024 * np.sin(30 * t) + 0.05 * np.sin(7 * t))
    phase = np.cumsum(pitch) * 2 * np.pi / 16000
    x = 0
    for harmonic in range(1, 22):
        f = pitch * harmonic
        amp = 1 / harmonic
        for center, width in [
            (640 + 200 * np.sin(9 * t), 80),
            (1290 + 380 * np.sin(7 * t), 110),
            (2750, 170),
            (3600, 250),
        ]:
            amp /= np.sqrt((1 - (f / center) ** 2) ** 2 + (f * width / center**2) ** 2)
        x = x + amp * np.sin(phase * harmonic)
    return x * (0.55 + 0.45 * np.cos(17 * t)) / np.std(x)


class TestVocals(unittest.TestCase):
    def test_short_gaps_and_spurious_sounds(self):
        gate = VocalGate()
        for i, score in enumerate([0] * 18 + [0.5] * 6 + [0.001] * 6 + [0.4] * 4):
            if i == 9:
                self.assertEqual(gate.observe(score, i * 0.2)["kind"], "intro")
                continue
            if i == 19:
                self.assertEqual(gate.observe(score, i * 0.2)["kind"], "voice")
                continue
            self.assertIsNone(gate.observe(score, i * 0.2))
        changes = [gate.observe(0.001, i * 0.2) for i in range(34, 53)]
        self.assertEqual([e["kind"] for e in changes if e], ["gap"])
        self.assertIsNone(gate.observe(0.055, 11))
        for i in range(1, 8):
            self.assertIsNone(gate.observe(0, 11 + 0.2 * i))
        self.assertIsNone(gate.observe(0.1, 13))
        self.assertEqual(gate.observe(0.15, 13.2)["kind"], "voice")

    def test_model_with_background_noise(self):
        backing = np.random.default_rng(42).normal(0, 0.006, 192000)
        sound = backing[:64000] + 0.25 * vowel()
        mixed = np.concatenate([sound, backing[:192000], sound])
        pcm = (np.clip(mixed, -1, 1) * 32767).astype("<i2").tobytes()
        detector = Detector(16000, 1)
        gate = VocalGate()
        events = []
        for i in range(0, len(pcm) - detector.block, detector.hop):
            now = (i + detector.block) / 32000
            change = gate.observe(detector.score(pcm[i : i + detector.block]), now)
            if change:
                events.append((change["kind"], now - change["age"]))
        self.assertEqual([e[0] for e in events], ["gap", "voice"], events)
        self.assertAlmostEqual(events[0][1], 4, delta=1.25)
        self.assertAlmostEqual(events[1][1], 16, delta=1.25)

        # Exercise the actual stream chunker with common Windows output rates.
        source = np.frombuffer(pcm, dtype="<i2")
        for rate in (44100, 48000):
            stereo = (
                np.interp(
                    np.arange(20 * rate, dtype=np.float64) * 16000 / rate, np.arange(len(source)), source
                )
                .astype("<i2")
                .repeat(2)
                .tobytes()
            )
            detected = []
            monitor = VocalMonitor(
                "", False, lambda e: detected.append((e["kind"], ts - e["age"]))
            )
            monitor.rate, monitor.channels = rate, 2
            monitor.chunks = queue.Queue()
            for i in range(0, len(stereo), 4096):
                monitor.chunks.put(((i + 4096) / (4 * rate), stereo[i : i + 4096]))

            class Stream:
                def is_active(self):
                    monitor.stop.set()
                    return True

            get = monitor.chunks.get
            ts = 0

            def next_chunk(timeout):
                nonlocal ts
                ts, chunk = get(timeout=timeout)
                return ts, chunk

            monitor.chunks.get = next_chunk
            with patch("vocals.time.monotonic", side_effect=lambda: ts):
                monitor._process(Detector(rate, 2), Stream())
            self.assertEqual(
                [e[0] for e in detected], ["gap", "voice"], (rate, detected)
            )
            self.assertAlmostEqual(detected[1][1], 16, delta=0.8)

    def test_windows_device_formats(self):
        for rate in [44100, 48000, 96000]:
            d = Detector(rate, 2)
            self.assertEqual(d.score(bytes(d.block)), 0)
            self.assertTrue(0 <= d.score(b"\x00\x02" * (d.block // 2)) <= 1)
