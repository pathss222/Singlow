"""Local singing detection for the selected Windows playback endpoint."""

import queue
import re
import unicodedata
from difflib import SequenceMatcher
import threading
import time
from collections import deque
from pathlib import Path


class VocalGate:
    """Distinguish an instrumental lead-in from breaks after a vocal phrase."""

    def __init__(self, waiting=False):
        self.waiting = waiting
        self.intro_checked = waiting
        self.last_voice = None
        self.recent = deque(maxlen=10)
        self.peak = 0.0

    def observe(self, score, now):
        # Scores are independent AudioSet class activations, not percentages.
        self.peak = max(self.peak * 0.99, score)
        threshold = max(0.022, min(0.075, self.peak * 0.14))
        self.recent.append((now, score))
        # Quiet voices need longer, consistent evidence than a clear onset.
        short = list(self.recent)[-4:]
        hits = [t for t, s in short if s >= threshold]
        strong = sum(s >= max(0.045, threshold) for _, s in short)
        sustained = [t for t, s in self.recent if s >= threshold * 0.58]
        if len(hits) >= 3 or strong >= 2 or len(sustained) >= 6:
            if len(sustained) >= 6:
                hits = sustained
            self.intro_checked = True
            self.last_voice = hits[-1]
            if self.waiting:
                self.waiting = False
                # Backdate to the onset inside the 975 ms window. Weak signals
                # typically need most of the window before they register.
                lookback = 0.45 if strong >= 2 else 0.75
                return dict(kind="voice", age=now - hits[0] + lookback)
        elif not self.intro_checked and len(self.recent) == self.recent.maxlen:
            if not sustained:
                self.intro_checked = True
                self.waiting = True
                return dict(kind="intro", age=now - self.recent[0][0] + 0.975)
        elif not self.waiting and self.last_voice is not None:
            if score >= threshold * 0.65 and now - self.last_voice < 0.8:
                self.last_voice = now
            if now - self.last_voice >= 2.2:
                self.waiting = True
                return dict(kind="gap", age=now - self.last_voice + 0.35)
        return None


class Detector:
    def __init__(self, rate, channels):
        import numpy as np
        from ai_edge_litert.interpreter import Interpreter

        self.np = np
        model = Path(__file__).with_name("models") / "yamnet.tflite"
        if not model.exists():
            from updater import BASE
            model = BASE / "models" / "yamnet.tflite"
        self.model = Interpreter(model_content=model.read_bytes(), num_threads=1)
        self.model.allocate_tensors()
        self.input = self.model.get_input_details()[0]["index"]
        self.output = self.model.get_output_details()[0]["index"]
        self.channels = channels
        # Block averages before interpolation limit aliasing on 48/96 kHz devices.
        self.factor = max(1, round(rate / 16000))
        self.samples = round(rate * 0.975 / self.factor)
        self.block = self.samples * self.factor * channels * 2
        self.hop = round(rate * 0.2) * channels * 2
        self.x = np.arange(self.samples)
        self.target = np.arange(15600) * rate / (16000 * self.factor)

    def score(self, raw):
        np = self.np
        signal = np.frombuffer(raw, dtype="<i2").reshape(self.samples, -1).mean(axis=1)
        peak = np.abs(signal).max()
        if peak < 24:
            return 0.0
        signal = np.interp(self.target, self.x, signal) / max(3500, peak * 1.25)
        self.model.set_tensor(self.input, signal.astype(np.float32))
        self.model.invoke()
        labels = self.model.get_tensor(self.output)[0]
        # Singing, choir, yodelling, chanting, child/synthetic singing, rap,
        # humming, vocal music and a cappella. Speech alone cannot resume lyrics.
        return float(max(labels[24:33].max(), labels[249], labels[250]))


def compact(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


class PhraseIndex:
    """Match a transcribed fragment to timed lyrics, rejecting ambiguous repeats."""
    def __init__(self, lines):
        self.views = []
        for field in ("text", "reading"):
            text, stamps = "", []
            for i, row in enumerate(lines):
                value = compact(row.get(field) or row["text"])
                start = row["time"]
                span = min(7, lines[i + 1]["time"] - start) if i + 1 < len(lines) else 3
                text += value
                stamps.extend(start + span * j / len(value) for j in range(len(value)))
            self.views.append((text, stamps))
        raw = self.views[0][0]
        self.lang = max(("ja", "ko", "en", "zh"), key=lambda k: len(re.findall(
            {"ja": "[ぁ-ヿ]", "ko": "[가-힣]", "en": "[a-z]", "zh": "[一-鿿]"}[k], raw)))
        if re.search("[ぁ-ヿ]", raw) and self.lang == "zh":
            self.lang = "ja"

    def locate(self, heard, alternatives=False):
        from reading import convert
        raw = compact(heard)
        if len(raw) < (10 if raw.isascii() else 6):
            return
        candidates = []
        for (full, stamps), needle in zip(self.views, (raw, compact(convert([heard])[0]))):
            n = len(needle)
            if n < 6:
                continue
            # Seed with trigrams, then score entire windows including omissions.
            seeds = set()
            for i in range(0, n - 2, 2):
                pos = full.find(needle[i:i+3])
                while pos >= 0 and len(seeds) < 160:
                    seeds.add(max(0, pos - i))
                    pos = full.find(needle[i:i+3], pos + 1)
            for start in seeds:
                part = full[start:start+n]
                if stamps[start+len(part)-1] - stamps[start] > 11:
                    continue
                score = SequenceMatcher(None, part, needle, autojunk=False).ratio()
                if score >= .76:
                    candidates.append((score, stamps[start]))
        if not candidates:
            return
        score, stamp = max(candidates)
        matches = []
        for quality, t in sorted(candidates, reverse=True):
            if quality < score-.09:
                break
            if all(abs(t-other)>2 for other in matches):
                matches.append(t)
        if alternatives:
            return matches[:12] if len(matches)<=12 else None
        return stamp if len(matches)==1 else None


_model_lock = threading.Lock()
_model = None


def transcribe(audio, language):
    import sys
    from updater import BASE
    native=str(BASE/"native-v2")
    if Path(native).is_dir() and native not in sys.path:sys.path.insert(0,native)
    import _pywhispercpp as w
    global _model
    with _model_lock:
        if _model is None:
            opts = w.whisper_context_default_params()
            opts.use_gpu = False
            # The portable launcher always starts in the original runtime directory.
            path = Path("native-v2/ggml-tiny.bin") if Path(native).is_dir() else Path("models/ggml-tiny.bin")
            if not path.is_file():
                raise FileNotFoundError(path)
            _model = w.whisper_init_from_file_with_params(str(path), opts)
            if _model is None:
                raise RuntimeError("Whisper model unavailable")
        p = w.whisper_full_default_params(w.whisper_sampling_strategy.WHISPER_SAMPLING_GREEDY)
        p.language = language
        p.n_threads = 3
        p.no_context = True
        p.temperature_inc = 0
        p.print_progress = p.print_realtime = p.print_timestamps = False
        p.max_tokens = 64
        if w.whisper_full(_model, p, audio, audio.size) != 0:
            return []
        segments = []
        for i in range(w.whisper_full_n_segments(_model)):
            text = w.whisper_full_get_segment_text(_model, i)
            if isinstance(text, bytes):
                text = text.decode("utf8", "ignore")
            segments.append((w.whisper_full_get_segment_t0(_model, i)/100, text))
        return segments


class VocalMonitor:
    def __init__(self, selected, waiting, emit, phrases=None):
        self.selected = selected
        self.emit = emit
        self.gate = VocalGate(waiting)
        self.stop = threading.Event()
        self.ready = threading.Event()
        self.chunks = queue.Queue(maxsize=64)
        self.tap = None
        self.phrases = phrases
        self.busy = threading.Event()
        self.generation = 0

    def _align(self, data, end, generation):
        try:
            import numpy as np
            if not hasattr(self, "index"):
                self.index = PhraseIndex(self.phrases)
                self.phrases = True
            mono = np.frombuffer(data, dtype="<i2").reshape(-1, self.channels).mean(axis=1)
            def report(reason):
                if not self.stop.is_set() and generation==self.generation:
                    self.emit(dict(kind="phraseStatus",reason=reason,age=0))
            if np.max(np.abs(mono)) < 80 or self.stop.is_set():
                return report("quiet")
            audio = np.interp(np.arange(96000)*self.rate/16000, np.arange(len(mono)), mono)
            segments = transcribe((audio/32768).astype(np.float32), self.index.lang)
            if self.stop.is_set() or generation != self.generation:
                return
            if not segments:
                return report("unclear")
            # Recheck individual segments if an unrelated fragment masks a good match.
            start=segments[0][0]
            stamp=self.index.locate(" ".join(text for _,text in segments),alternatives=True)
            if stamp is None and len(segments)>1:
                for start,part in sorted(segments,key=lambda s:len(s[1]),reverse=True)[:3]:
                    stamp=self.index.locate(part,alternatives=True)
                    if stamp is not None:break
            if stamp is None:
                return report("unmatched")
            age = time.monotonic() - end
            if age>6:return report("slow")
            if not self.stop.is_set() and generation==self.generation:
                self.emit(dict(kind="phrase", target=stamp[0], targets=stamp, age=6-start+age))
        except Exception:
            self.phrases = None
            if not self.stop.is_set():
                self.emit(dict(kind="phraseError", age=0))
        finally:
            self.busy.clear()

    def start(self):
        threading.Thread(target=self._run, name="Singlow vocals", daemon=True).start()

    def sample(self, cancel, seconds=5):
        """Share the open stream with song recognition."""
        from desktop import downmix

        goal = self.rate * self.channels * 2 * seconds
        tap = queue.Queue(maxsize=64)
        data = bytearray()
        deadline = time.monotonic() + 12
        self.tap = tap
        try:
            while len(data) < goal:
                if cancel.is_set() or self.stop.is_set():
                    raise InterruptedError()
                if time.monotonic() > deadline:
                    raise ValueError("재생 소리를 받지 못했어요.")
                try:
                    data.extend(tap.get(timeout=0.08))
                except queue.Empty:
                    continue
            end = time.time() * 1000
        finally:
            self.tap = None
        return downmix(data[:goal], self.channels, self.rate), end

    def _feed(self, raw, count, timing, status):
        if raw:
            tap = self.tap
            if tap is not None:
                try:
                    tap.put_nowait(raw)
                except queue.Full:
                    pass
            try:
                self.chunks.put_nowait((time.monotonic(), raw))
            except queue.Full:
                pass
        return None, self.continue_flag

    def _run(self):
        try:
            import pyaudiowpatch as pa
            from desktop import playback_device

            self.continue_flag = pa.paContinue
            if self.selected.startswith("app:"):
                from desktop import AppStream
                self.rate,self.channels=48000,2
                detector=Detector(self.rate,self.channels)
                with AppStream(self.selected[4:],self._feed) as stream:
                    self.ready.set()
                    self._process(detector,stream)
                return
            with pa.PyAudio() as driver:
                device = playback_device(driver, self.selected)
                self.rate = int(device["defaultSampleRate"])
                self.channels = int(device["maxInputChannels"])
                detector = Detector(self.rate, self.channels)
                if self.stop.is_set():
                    return
                with driver.open(
                    format=pa.paInt16,
                    rate=self.rate,
                    channels=self.channels,
                    input=True,
                    input_device_index=device["index"],
                    frames_per_buffer=1024,
                    stream_callback=self._feed,
                ) as stream:
                    self.ready.set()
                    self._process(detector, stream)
        except Exception:
            if not self.stop.is_set():
                self.emit(dict(kind="unavailable", age=0))
        finally:
            self.ready.clear()
            self.stop.set()

    def _process(self, detector, stream):
        data = bytearray()
        window = bytearray()
        second = self.rate * self.channels * 2
        previous = None
        while not self.stop.is_set():
            try:
                now, chunk = self.chunks.get(timeout=0.2)
            except queue.Empty:
                if not stream.is_active():
                    raise RuntimeError("Output disconnected")
                continue
            if previous is not None and now - previous > 0.5:
                data.clear()
                window.clear()
                self.generation += 1
                self.gate = VocalGate(self.gate.waiting)
            previous = now
            if self.phrases:
                window.extend(chunk)
                if len(window) >= 6*second:
                    if not self.busy.is_set():
                        self.busy.set()
                        threading.Thread(target=self._align, daemon=True,
                            args=(bytes(window[-6*second:]), now, self.generation)).start()
                    del window[:3*second]
            data.extend(chunk)
            if len(data) < detector.block:
                continue
            # Retain the overhang when callback and model hops are not multiples.
            frame_end = now - (len(data) - detector.block) / (
                self.rate * self.channels * 2
            )
            score = detector.score(data[: detector.block])
            del data[: detector.hop]
            change = self.gate.observe(score, frame_end)
            if getattr(self,"meter_enabled",None) and self.meter_enabled() and not self.stop.is_set():
                active = not self.gate.waiting and self.gate.last_voice is not None and frame_end-self.gate.last_voice < .6
                self.emit(dict(kind="meter",voice=active,age=0))
            if change and not self.stop.is_set():
                change["age"] += max(0, time.monotonic() - frame_end)
                self.emit(change)
