import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from desktop import Bridge
from media_session import PlaybackTracker, snapshot


def frame(position, playing=True, **kwargs):
    return dict(
        source="browser",
        title="Sample",
        playing=playing,
        position=position,
        rate=1,
        **kwargs,
    )


class PlaybackTests(unittest.TestCase):
    def test_pause_seek_resume_and_speed(self):
        watch = PlaybackTracker()
        self.assertTrue(watch.observe(frame(10), 0)["playing"])
        self.assertIsNone(watch.observe(frame(10.25), 0.25))
        self.assertFalse(watch.observe(frame(10.3, False), 0.5)["playing"])
        self.assertIsNone(watch.observe(frame(10.3, False), 70))
        self.assertEqual(watch.observe(frame(8, False), 71)["position"], 8)
        self.assertTrue(watch.observe(frame(8), 72)["playing"])
        self.assertEqual(watch.observe(frame(25), 73)["position"], 25)
        self.assertEqual(watch.observe(dict(frame(25), rate=2), 73)["rate"], 2)
        self.assertIsNone(watch.observe(dict(frame(27), rate=2), 74))

    def test_stale_position_is_not_a_seek(self):
        watch = PlaybackTracker()
        watch.observe(frame(13, updated=1), 0)
        watch.observe(frame(14, updated=2), 1)
        self.assertIsNone(watch.observe(frame(0, False, updated=2), 1.2)["position"])
        self.assertIsNone(watch.observe(frame(0, False, updated=2), 1.5))
        self.assertEqual(
            watch.observe(frame(14.1, False, updated=3), 1.8)["position"], 14.1
        )
        self.assertIsNone(watch.observe(frame(18.1, updated=3), 5.9)["position"])
        self.assertEqual(watch.observe(frame(14.4, updated=4), 6.2)["position"], 14.4)

    def test_lost_player_and_no_timeline(self):
        watch = PlaybackTracker("Sample")
        other = dict(frame(16), title="Other")
        self.assertIsNone(watch.observe(other, 0))
        watch.observe(frame(None), 1)
        self.assertFalse(watch.observe(frame(None, False), 2)["playing"])
        self.assertTrue(watch.observe(frame(None), 3)["playing"])
        self.assertIsNone(watch.observe(None, 3.1))
        # Brief browser metadata gaps should not interrupt active playback.
        self.assertIsNone(watch.observe(other, 3.8))
        self.assertIsNone(watch.observe(other, 4.89))
        self.assertTrue(watch.observe(other, 4.91)["lost"])
        self.assertIsNone(watch.observe(other, 5))
        self.assertTrue(watch.observe(frame(None), 6)["playing"])
        watch.observe(frame(None, False), 7)
        self.assertIsNone(watch.observe(None, 7.1))
        self.assertTrue(watch.observe(other, 7.7)["lost"])

    def test_pause_does_not_add_elapsed(self):
        now = datetime.now(timezone.utc)
        timeline = SimpleNamespace(
            start_time=timedelta(),
            end_time=timedelta(seconds=180),
            position=timedelta(seconds=17),
            last_updated_time=now,
        )
        info = SimpleNamespace(playback_rate=1.5)
        self.assertEqual(
            snapshot(
                "Test", info, timeline, now.timestamp() + 10, playing=False, follow=True
            )["position"],
            17,
        )
        self.assertEqual(
            snapshot("Test", info, timeline, now.timestamp() + 10, follow=True)[
                "position"
            ],
            32,
        )

    def test_bridge_change_and_stop(self):
        bridge = Bridge()
        sent = []
        web = SimpleNamespace(windows=[SimpleNamespace(run_js=sent.append)])
        with (
            patch.dict(sys.modules, {"webview": web}),
            patch("media_session.follow") as follow,
        ):
            bridge.watch_playback(1, True, "Sample")
            stop, title, emit, target = follow.call_args.args
            self.assertIsInstance(target,str)
            emit(dict(playing=False, position=8.12, rate=1, lost=False), ("Player", "Sample"))
            self.assertEqual(title, "Sample")
            event = json.loads(sent[0].split("?.(")[1][:-1])
            self.assertEqual(event["token"], 1)
            self.assertNotIn("title", event)
            self.assertFalse(event["playing"])
            bridge.watch_playback(3, True)
            self.assertTrue(stop.is_set())
            active = follow.call_args.args[0]
            bridge.watch_playback(2, False)
            self.assertFalse(active.is_set())
            bridge._end_watch()
            self.assertTrue(active.is_set())
