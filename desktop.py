"""Singlow for Windows. No microphone is opened by the desktop capture bridge."""

import asyncio
import hashlib
import json
import re
import tempfile
import os
import socket
import sys
import threading
import time
from pathlib import Path


def downmix(data, channels, rate):
    """Convert interleaved 16-bit Windows output to Shazam's mono 16 kHz."""
    from array import array
    from math import cos, pi, sin, sumprod

    samples = array("h", data)
    if channels == 1:
        mono = samples.tolist()
    elif channels == 2:
        mono = [(a + b) * 0.5 for a, b in zip(samples[::2], samples[1::2])]
    else:
        mono = [
            sum(samples[i : i + channels]) / channels
            for i in range(0, len(samples), channels)
        ]
    if not mono or max(map(abs, mono)) < 24:
        raise ValueError(
            "소리가 너무 작아요. 유튜브 소리가 나오는 출력 장치를 선택해 주세요."
        )
    # Windowed sinc filter. Reuse the kernels for each fractional sampling phase.
    radius = 16
    ratio = min(1.0, 14500 / rate)
    kernels = {}
    padded = [0.0] * radius + mono + [0.0] * radius
    out = array("h")
    for frame in range(len(mono) * 16000 // rate):
        pos, phase = divmod(frame * rate, 16000)
        if phase not in kernels:
            weights = []
            for k in range(-radius + 1, radius + 1):
                x = k - phase / 16000
                sinc = sin(pi * x * ratio) / (pi * x) if x else ratio
                weights.append(sinc * (0.5 + 0.5 * cos(pi * x / radius)))
            total = sum(weights)
            kernels[phase] = [w / total for w in weights]
        value = sumprod(padded[pos + 1 : pos + 2 * radius + 1], kernels[phase])
        out.append(max(-32768, min(32767, round(value))))
    return out.tobytes()


def playback_device(driver, selected):
    if selected:
        device = next(
            (
                d
                for d in driver.get_loopback_device_info_generator()
                if d["name"] == selected
            ),
            None,
        )
        if not device:
            raise ValueError(
                "선택했던 출력 장치가 연결되어 있지 않아요. 장치를 다시 선택해 주세요."
            )
    else:
        device = driver.get_default_wasapi_loopback()
    if not device["isLoopbackDevice"]:
        raise RuntimeError("기본 출력 장치에서 루프백을 사용할 수 없어요.")
    return device


def system_sample(stop, selected="", seconds=5):
    import pyaudiowpatch as pa

    with pa.PyAudio() as driver:
        device = playback_device(driver, selected)
        channels = int(device["maxInputChannels"])
        rate = int(device["defaultSampleRate"])
        goal = rate * channels * 2 * seconds
        data = bytearray()

        def on_audio(chunk, count, timing, status):
            if chunk and len(data) < goal:
                data.extend(chunk[: goal - len(data)])
            return None, pa.paContinue

        with driver.open(
            format=pa.paInt16,
            rate=rate,
            channels=channels,
            input=True,
            input_device_index=device["index"],
            frames_per_buffer=1024,
            stream_callback=on_audio,
        ) as capture:
            deadline = time.monotonic() + 12
            while len(data) < goal:
                if stop.wait(0.03):
                    raise InterruptedError()
                if time.monotonic() >= deadline or not capture.is_active():
                    raise ValueError(
                        "소리를 받지 못했어요. 재생 중인 스피커나 이어폰을 기본 출력으로 설정해 주세요."
                    )
            end = time.time() * 1000
    return downmix(data, channels, rate), end


def clean_preferences(values):
    """Save caption and startup preferences, independent of the local HTTP port."""
    if not isinstance(values, dict):
        return {}
    result = {}
    if values.get("searchGenre") in ("all", "jp", "kr", "en", "zh"):
        result["searchGenre"] = values["searchGenre"]
    display = values.get("display")
    if isinstance(display, str) and re.fullmatch(r"primary|DISPLAY[0-9]+", display):
        result["display"] = display
    for key in ("original", "reading", "outline"):
        color = values.get(key)
        if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            result[key] = color.lower()
    for key in (
        "shadow",
        "automatic",
        "contrast",
        "autoListen",
        "linkPlayback",
        "autoUpdate",
        "coverLookup",
        "wikiLookup",
        "vocalSync",
    ):
        if isinstance(values.get(key), bool):
            result[key] = values[key]
    for key, lo, hi in (
        ("weight", 0, 4),
        ("motion", 100, 500),
        ("opacity", 0.55, 1),
        ("scale", 0.7, 1.5),
        ("readingScale", 0.7, 1.5),
        ("dim", 0, 80),
    ):
        value = values.get(key)
        if type(value) in (int, float) and lo <= value <= hi:
            result[key] = value
    return result


SONG_PAGES = {
    ("Twinkle", "스텔라이브"): ("멜론", "https://www.melon.com/song/detail.htm?songId=601936689"),
    ("am00:02", "Aseri"): ("TuneCore Japan", "https://linkco.re/qBNF9g9s/songs/3114512/lyrics?lang=en"),
}


def song_identity(title, artist):
    from catalog import lookup, artist_names
    matches, _ = lookup(title, artist)
    if len(matches) == 1 and (artist or (matches[0][0][0], matches[0][1][0]) in SONG_PAGES):
        names, singers = matches[0]
        return names[0], singers[0]
    return title.strip(), (artist_names(artist.strip()) or ("",))[0]


class Bridge:
    def __init__(self):
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._captions = None
        self._watch_lock = threading.Lock()
        self._watch_stop = threading.Event()
        self._watch_id = -1
        self._media_identity = None
        self._control_lock = threading.Lock()
        self._recognition_wait = threading.Event()
        self._vocal_id = -1
        self._vocals = None
        self._retry_device = None

    @staticmethod
    def _prefs_path():
        return Path(os.environ["LOCALAPPDATA"]) / "Singlow" / "captions.json"

    def displays(self):
        from layered import display_list

        return display_list()

    def update_status(self):
        import updater
        return {"version": updater.current, "status": updater.status}

    def load_preferences(self):
        try:
            return clean_preferences(
                json.loads(self._prefs_path().read_text(encoding="utf-8"))
            )
        except (OSError, ValueError):
            return {}

    def save_preferences(self, values):
        target = self._prefs_path()
        target.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
            f.write(json.dumps(clean_preferences(values), allow_nan=False).encode())
        try:
            os.replace(f.name, target)
        finally:
            Path(f.name).unlink(missing_ok=True)

    def open_song_page(self, title, artist):
        page = SONG_PAGES.get((title, artist))
        if not page:
            return False
        os.startfile(page[1])
        return True

    def _song_path(self, title, artist):
        import unicodedata
        parts = [unicodedata.normalize("NFKC", s).strip().casefold() for s in (title, artist)]
        filename = hashlib.sha256(json.dumps(parts).encode()).hexdigest()
        return self._prefs_path().parent / "lyrics" / (filename + ".json")

    def song_info(self, title, artist):
        title, artist = song_identity(title, artist)
        page = SONG_PAGES.get((title, artist))
        result = dict(title=title, artist=artist, page=page[0] if page else "")
        try:
            saved = json.loads(self._song_path(title, artist).read_text(encoding="utf8"))
            if isinstance(saved, dict) and isinstance(saved.get("text"), str):
                result["saved"] = saved
        except (OSError, ValueError):
            pass
        return result

    def _cover_path(self, identity):
        if not isinstance(identity, str) or not 1 <= len(identity) <= 2048:
            raise ValueError("Invalid cover identity")
        return self._prefs_path().parent / "covers" / (hashlib.sha256(identity.encode()).hexdigest() + ".json")

    def saved_cover(self, identity):
        try:
            row = json.loads(self._cover_path(identity).read_text(encoding="utf8"))
            if isinstance(row, dict) and isinstance(row.get("text"), str) and row["text"]:
                return row
        except (OSError, ValueError):
            pass

    def forget_cover(self, identity):
        self._cover_path(identity).unlink(missing_ok=True)

    def save_song(self, title, artist, text, duration, synced, cover=""):
        if not title.strip() or not text.strip() or len(text) > 60000 or len(title) > 180 or len(artist) > 180:
            return False
        if cover:
            path = self._cover_path(cover)
        else:
            title, artist = song_identity(title, artist)
            path = self._song_path(title, artist)
        path.parent.mkdir(exist_ok=True, parents=True)
        row = dict(title=title, artist=artist, text=text, duration=duration, synced=bool(synced),
                   creditMatch=bool(artist), local=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            f.write(json.dumps(row, ensure_ascii=False).encode())
        try:
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)
        return True

    def media(self):
        from media_session import current_media

        return current_media()

    def watch_playback(self, token, enabled, cover_title=None):
        from media_session import follow

        def emit(change, identity):
            import webview

            with self._watch_lock:
                if token != self._watch_id or self._watch_stop.is_set():
                    return
                self._media_identity = identity
            # Pass only numeric clock data and flags to the app, not media metadata.
            change.update(token=token, sent=time.time() * 1000)
            payload = json.dumps(change, allow_nan=False)
            webview.windows[0].run_js(f"window.singlowPlayback?.({payload})")

        with self._watch_lock:
            if token <= self._watch_id:
                return
            self._watch_id = token
            self._media_identity = None
            self._watch_stop.set()
            if enabled:
                self._watch_stop = threading.Event()
                follow(self._watch_stop, cover_title, emit)

    def control_media(self, token, title, action, seconds=None):
        from media_session import control

        with self._control_lock:
            identity = self._media_identity

            def valid():
                return (token == self._watch_id and not self._watch_stop.is_set()
                        and identity == self._media_identity
                        and self.load_preferences().get("linkPlayback", True) is True)

            if not identity or identity[1] != title or not valid():
                return False
            return control(identity, action, seconds, valid)

    def watch_vocals(self, token, enabled, selected="", waiting=False):
        from vocals import VocalMonitor

        def emit(change):
            import webview

            change.update(token=token, sent=time.time() * 1000)
            payload = json.dumps(change, allow_nan=False)
            webview.windows[0].run_js(f"window.singlowVocal?.({payload})")

        with self._watch_lock:
            if token <= self._vocal_id:
                return
            self._vocal_id = token
            if self._vocals:
                self._vocals.stop.set()
                self._vocals = None
            if enabled:
                self._vocals = VocalMonitor(selected, waiting, emit)
                self._vocals.start()

    def _end_watch(self):
        self._recognition_wait.set()
        self._watch_stop.set()
        if self._vocals:
            self._vocals.stop.set()

    def wait_recognition(self, milliseconds):
        """Wake the JS monitor independently of throttled background timers."""
        with self._watch_lock:
            self._recognition_wait.set()
            self._recognition_wait = event = threading.Event()
        event.wait(max(0, min(25, milliseconds / 1000)))

    def outputs(self):
        """Expose playback endpoints only. No input or microphone devices."""
        import pyaudiowpatch as pa

        with self._lock, pa.PyAudio() as driver:
            return [d["name"] for d in driver.get_loopback_device_info_generator()]

    def capture(self, selected=""):
        from main import HTTPException, recognize_pcm

        if not self._lock.acquire(False):
            return {"error": "이전 인식이 끝난 후 다시 시도해 주세요.", "busy": True}
        try:
            self._stop.clear()
            seconds = 8 if self._retry_device == selected else 5
            self._retry_device = None
            monitor = self._vocals
            if monitor and monitor.selected == selected and monitor.ready.is_set():
                pcm, end = monitor.sample(self._stop, seconds)
            else:
                pcm, end = system_sample(self._stop, selected, seconds)
            if self._stop.is_set():
                raise InterruptedError()
            match = asyncio.run(recognize_pcm(pcm))
            return dict(match, end=end, sampleMs=len(pcm) / 32)
        except HTTPException as exc:
            retry = exc.status_code == 404 and seconds == 5 and not self._stop.is_set()
            if retry:
                self._retry_device = selected
            return {"error": exc.detail, "retry": retry}
        except InterruptedError:
            return {"error": "인식을 중지했어요."}
        except ValueError as exc:
            return {"error": str(exc)}
        except Exception as exc:
            return {
                "error": f"소리 인식에 실패했어요. 기본 출력 장치와 네트워크를 확인해 주세요. ({type(exc).__name__})"
            }
        finally:
            self._lock.release()

    def cancel(self):
        self._stop.set()

    def reset_session(self):
        self.cancel()
        self._retry_device = None
        with self._watch_lock:
            self._end_watch()
            self._watch_id = self._vocal_id = int(time.time() * 1000) - 1
        self.hide_overlay()

    def overlay(self, state):
        from overlay import Captions

        if self._captions is not None:
            self._captions.set_state(state)
            return
        captions = Captions()
        captions.start(state)
        self._captions = captions

    def update_overlay(self, state):
        captions = self._captions
        if captions is not None:
            captions.set_state(state)

    def hide_overlay(self):
        if self._captions:
            self._captions.stop()
            self._captions = None


def run():
    import uvicorn
    import webview

    from main import app

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    config = uvicorn.Config(
        app, log_config=None, access_log=False, ws="none", lifespan="off"
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(
        target=server.run, kwargs={"sockets": [sock]}, daemon=True
    )
    thread.start()
    for _ in range(250):
        if server.started:
            break
        if not thread.is_alive():
            raise RuntimeError("로컬 서비스 시작 실패")
        time.sleep(0.02)
    if not server.started:
        raise RuntimeError("로컬 서비스 시작 시간이 초과됐습니다.")
    bridge = Bridge()
    import updater
    updater.start(bridge.load_preferences().get("autoUpdate", True))
    window = webview.create_window(
        "Singlow",
        f"http://127.0.0.1:{port}/#desktop",
        js_api=bridge,
        width=1120,
        height=730,
        min_size=(480, 200),
        background_color="#171c25",
    )
    window.events.closed += bridge._end_watch
    window.events.closed += bridge.cancel
    window.events.closed += bridge.hide_overlay
    try:
        webview.start(
            gui="edgechromium", icon=str(updater.BASE / "singlow.ico")
        )
    finally:
        bridge._end_watch()
        bridge.cancel()
        bridge.hide_overlay()
        server.should_exit = True


if __name__ == "__main__":
    import ctypes
    import traceback

    os.chdir(Path(__file__).resolve().parent)
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w")
    if sys.stderr is None:
        sys.stderr = sys.stdout
    try:
        import updater
        if "--base" in sys.argv:
            run()
        else:
            updater.launch(run)
    except Exception:
        error = traceback.format_exc()
        path = Path(os.environ["LOCALAPPDATA"]) / "Singlow"
        path.mkdir(exist_ok=True)
        (path / "startup.txt").write_text(error, encoding="utf8")
        ctypes.windll.user32.MessageBoxW(
            0,
            f"압축을 모두 풀고 Edge WebView2 런타임을 확인해 주세요.\n{error[-280:]}\n{path}\\startup.txt",
            "Singlow",
            16,
        )
