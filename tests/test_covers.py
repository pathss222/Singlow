import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from media_session import snapshot
from reading import captions, convert


class TestCovers(unittest.TestCase):
    def test_media_clock(self):
        now = datetime.now(timezone.utc)
        info = SimpleNamespace(playback_rate=None)
        timeline = SimpleNamespace(
            position=timedelta(seconds=21.5),
            start_time=timedelta(0),
            end_time=timedelta(seconds=220),
            last_updated_time=now - timedelta(seconds=4),
        )
        media = snapshot("  Example / Cover  ", info, timeline, now.timestamp())
        self.assertEqual(
            media, dict(title="Example / Cover", duration=220, position=25.5)
        )
        info.playback_rate = 1.5
        self.assertIsNone(
            snapshot("Cover", info, timeline, now.timestamp())["position"]
        )
        info.playback_rate = 1
        self.assertIsNone(
            snapshot("Cover", info, timeline, now.timestamp() + 250)["position"]
        )
        self.assertIsNone(snapshot("Cover", info, None, now.timestamp())["position"])

    def test_romanized_japanese(self):
        a, b = captions(["Kimi to itai yo", "Kuraku tenurui heya de"])
        self.assertEqual(
            a, dict(text="きみ と いたい よ", reading="키미토 이타이요", romanized=True)
        )
        self.assertEqual(b["reading"], "쿠라쿠 테누루이 헤야데")
        self.assertEqual(convert(["Kimi to itai yo"]), ["키미토 이타이요"])
        self.assertEqual(
            convert(["Kuraku tenurui heya de"]), ["쿠라쿠 테누루이 헤야데"]
        )
        self.assertEqual(
            convert(["Kimi wa kitto", "Kyou mo", "Watashi no", "Hello world"]),
            ["키미와 킷토", "쿄우모", "와타시노", "헬로 월드"],
        )

    def test_languages(self):
        for lang in ("ja", "auto"):
            self.assertEqual(
                convert(["I love you", "Hello world", "また私だね。"], lang),
                ["아이 러브 유", "헬로 월드", "마타 와타시다네。"],
            )
        self.assertFalse(captions(["Kimi to itai yo"], "zh")[0].get("romanized"))


class Sessions(unittest.IsolatedAsyncioTestCase):
    async def test_secondary_player_and_missing_timeline(self):
        from unittest.mock import AsyncMock, Mock, patch
        import sys
        from media_session import _read

        paused = Mock()
        paused.get_playback_info.return_value = SimpleNamespace(
            playback_status=0, playback_rate=1
        )
        paused.try_get_media_properties_async = AsyncMock(
            return_value=SimpleNamespace(title="Other")
        )
        paused.get_timeline_properties.return_value = None
        player = Mock(source_app_user_model_id="Browser")
        player.get_playback_info.return_value = SimpleNamespace(
            playback_status=1, playback_rate=1
        )
        player.try_get_media_properties_async = AsyncMock(
            return_value=SimpleNamespace(title="Song", artist="Singer")
        )
        player.get_timeline_properties.side_effect = OSError()
        manager = SimpleNamespace(
            get_current_session=lambda: paused,
            get_sessions=lambda: [paused, player],
        )
        control = SimpleNamespace(
            GlobalSystemMediaTransportControlsSessionPlaybackStatus=SimpleNamespace(
                PLAYING=1, STOPPED=2, CLOSED=3
            )
        )
        with patch.dict(sys.modules, {"winrt.windows.media.control": control}):
            self.assertEqual(
                await _read(manager),
                dict(title="Song", artist="Singer", position=None, duration=None),
            )
            data = await _read(manager, follow=True, cover_title="Song")
            self.assertTrue(data["playing"])
            self.assertEqual(data["source"], "Browser")
            player.get_playback_info.return_value.playback_status = 0
            self.assertIsNone(await _read(manager))
            self.assertFalse(
                (await _read(manager, follow=True, cover_title="Song"))["playing"]
            )
