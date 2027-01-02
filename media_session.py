"""Windows media controls for cover search and local playback tracking."""

import asyncio
import math
import threading
import time


def snapshot(title, info, timeline, now, *, playing=True, follow=False):
    title = title.strip()
    if not title or len(title) > 300:
        return None
    result = dict(title=title, position=None, duration=None)
    if timeline is None:
        return result
    length = (timeline.end_time - timeline.start_time).total_seconds()
    if not 0 < length <= 36000:
        return result
    result["duration"] = length
    pos = (timeline.position - timeline.start_time).total_seconds()
    if playing:
        elapsed = now - timeline.last_updated_time.timestamp()
        rate = info.playback_rate or 1.0
        if not -2 <= elapsed <= length * 4 or (not follow and rate != 1.0):
            return result
        pos += max(0, elapsed) * rate
    if 0 <= pos <= length:
        result["position"] = pos
    return result


async def _manager():
    from winrt.windows.media.control import (
        GlobalSystemMediaTransportControlsSessionManager as Manager,
    )

    return await Manager.request_async()


async def _session_data(session, follow):
    from winrt.windows.media.control import (
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    )

    info = session.get_playback_info()
    if not info:
        return None
    playing = info.playback_status == Status.PLAYING
    if not playing and not follow:
        return None
    meta = await session.try_get_media_properties_async()
    if not meta:
        return None
    try:
        timeline = session.get_timeline_properties()
        result = snapshot(
            meta.title, info, timeline, time.time(), playing=playing, follow=True
        )
    except (ValueError, OverflowError, OSError, RuntimeError, AttributeError):
        timeline = None
        result = snapshot(meta.title, info, None, time.time())
    if result and not follow and getattr(meta, "artist", ""):
        result["artist"] = meta.artist.strip()
    if follow and result:
        rate = info.playback_rate or 1.0
        result.update(
            source=session.source_app_user_model_id,
            playing=playing,
            stopped=info.playback_status in (Status.STOPPED, Status.CLOSED),
            rate=rate if 0.25 <= rate <= 4 else 1.0,
            updated=timeline.last_updated_time if timeline else None,
        )
    return result


async def _read(manager, follow=False, cover_title=None, target=""):
    # Windows can keep a paused player as the current session while a browser
    # is playing. Follow the same title even if media key focus moves away.
    current = manager.get_current_session()

    async def read(session):
        if not session:
            return None
        if target:
            name = target.lower().removesuffix(".exe")
            name = {"msedge":"edge","firefox":"firefox","chrome":"chrome"}.get(name,name)
            if name not in session.source_app_user_model_id.lower():
                return None
        try:
            data = await _session_data(session, follow)
        except (OSError, RuntimeError, ValueError):
            return None
        if data and (not cover_title or data["title"] == cover_title):
            return data

    fallback = await read(current)
    if (fallback and (not follow or fallback.get("playing"))) or not hasattr(manager, "get_sessions"):
        return fallback
    for session in manager.get_sessions():
        if session is not current:
            result = await read(session)
            if result and (not follow or result.get("playing")):
                return result
            if not fallback:
                fallback = result
    return fallback


def _run(task, *args):
    try:
        from winrt.runtime import ApartmentType, init_apartment, uninit_apartment

        init_apartment(ApartmentType.MULTI_THREADED)
        try:
            return asyncio.run(task(*args))
        finally:
            uninit_apartment()
    except Exception:
        # Optional on older Windows versions or when media controls are disabled.
        return None


async def _lookup(target=""):
    async with asyncio.timeout(2.5):
        return await _read(await _manager(),target=target)


def current_media(target=""):
    return _run(_lookup,target)


async def _control(identity, action, seconds, valid):
    async with asyncio.timeout(2.5):
        manager = await _manager()
        source, title = identity
        candidates = []
        for session in manager.get_sessions():
            if session.source_app_user_model_id != source:
                continue
            props = await session.try_get_media_properties_async()
            if props and props.title.strip() == title:
                candidates.append(session)
        if len(candidates) != 1:
            return False
        session = candidates[0]
        props = await session.try_get_media_properties_async()
        if not props or props.title.strip() != title or not valid():
            return False
        controls = session.get_playback_info().controls
        if action == "play" and controls.is_play_enabled:
            return await session.try_play_async()
        if action == "pause" and controls.is_pause_enabled:
            return await session.try_pause_async()
        if action != "seek" or not controls.is_playback_position_enabled:
            return False
        if type(seconds) not in (int, float) or not math.isfinite(seconds):
            return False
        timeline = session.get_timeline_properties()
        start = timeline.start_time.total_seconds()
        end = timeline.end_time.total_seconds()
        if not 0 < end - start <= 36000:
            return False
        lo, hi = timeline.min_seek_time.total_seconds(), timeline.max_seek_time.total_seconds()
        if hi > lo:
            start_limit, end = max(start, lo), min(end, hi)
        else:
            start_limit = start
        if end <= start_limit:
            return False
        target = min(end, max(start_limit, start + seconds))
        return await session.try_change_playback_position_async(round(target * 10_000_000))


def control(identity, action, seconds, valid):
    return bool(_run(_control, identity, action, seconds, valid))


class PlaybackTracker:
    """Bind one lyric track to one media session. Only publish clock changes."""

    def __init__(self, cover_title=None):
        self.cover_title = cover_title
        self.identity = None
        self.last = None
        self.missing_since = None
        self.lost = False
        self.stale = None
        self.pending_back = None

    def observe(self, media, now):
        pending, self.pending_back = self.pending_back, None
        if media:
            key = (media["source"], media["title"])
            if self.identity is None and (
                not self.cover_title or self.cover_title == media["title"]
            ):
                self.identity = key
            if self.identity != key:
                media = None

        if not media:
            if not self.identity or self.lost:
                return None
            if self.missing_since is None:
                self.missing_since = now
            if now - self.missing_since < (1.8 if self.last and self.last[0]['playing'] else 0.55):
                return None
            self.lost = True
            return dict(playing=False, position=None, rate=1, lost=True)

        self.missing_since = None
        position = media["position"]
        playing = media["playing"]
        rate = media["rate"]
        if self.last is not None and not self.lost:
            previous, then = self.last
            old = previous["position"]
            # A status change can precede the timeline update by one poll.
            if (
                previous["playing"] != playing
                and previous.get("updated") is not None
                and previous["updated"] == media.get("updated")
            ):
                self.stale = previous["updated"]
            if self.stale is not None and self.stale == media.get("updated"):
                position = None
            else:
                self.stale = None
            if (previous["playing"] == playing and previous["rate"] == rate
                    and previous.get("stopped") == media.get("stopped")):
                if position is None:
                    return None
                if old is not None:
                    expected = old + (now - then) * rate if playing else old
                    # Some players briefly republish an old position. Confirm a
                    # backward seek with a second advancing sample before rewinding.
                    if playing and position < expected - 0.65:
                        if pending is None or not (
                            position > pending[0]
                            and abs(position - pending[0] - (now - pending[1]) * rate) < 0.45
                        ):
                            self.pending_back = (position, now)
                            return None
                    if abs(position - expected) < (0.65 if playing else 0.04):
                        # Keep the latest timeline stamp even without a JS update.
                        previous["updated"] = media.get("updated")
                        return None

        self.lost = False
        self.last = (dict(media, position=position), now)
        result = dict(playing=playing, position=position, rate=rate, lost=False)
        if media.get("stopped"):
            result["stopped"] = True
        return result


async def _follow(stop, cover_title, emit, target=""):
    manager = await asyncio.wait_for(_manager(), 2.5)
    tracker = PlaybackTracker(cover_title)
    while not stop.is_set():
        try:
            media = await asyncio.wait_for(
                _read(manager, follow=True, cover_title=cover_title,target=target), 1.2
            )
        except (TimeoutError, OSError, RuntimeError, ValueError):
            media = None
        change = tracker.observe(media, time.monotonic())
        if change is not None and not stop.is_set():
            emit(change, None if tracker.lost else tracker.identity)
        await asyncio.sleep(0.24 if tracker.identity else 1)


def follow(stop, cover_title, emit, target=""):
    # A WebView timer can be throttled when the main window is minimized.
    threading.Thread(
        target=_run,
        args=(_follow, stop, cover_title, emit, target),
        name="Singlow media controls",
        daemon=True,
    ).start()
