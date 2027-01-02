"""Transparent Windows captions. No browser rendering or window frame in this mode."""

from __future__ import annotations

import bisect
import re
import sys
import threading
import time
from contextlib import ExitStack
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONT = Path(__file__).with_name("NotoSansCJK-Bold.ttc")
if not FONT.exists():
    from updater import BASE
    FONT = BASE / FONT.name
if not FONT.exists():
    FONT = FONT.parent / "windows" / FONT.name


@lru_cache(20)
def _font(size, index, family=""):
    if family:
        from desktop import installed_fonts
        try:
            return ImageFont.truetype(installed_fonts()[family],size,layout_engine=ImageFont.Layout.BASIC)
        except (KeyError,OSError,ValueError):
            pass
    return ImageFont.truetype(
        str(FONT), size, index=index, layout_engine=ImageFont.Layout.BASIC
    )


def _rtl_mask(text, size, width):
    # Pillow's bundled BASIC engine cannot shape Arabic. Use Windows text
    # layout to join letters, handle bidi ordering and fall back across fonts.
    import clr
    clr.AddReference("System.Drawing")
    from System.Drawing import Bitmap, Graphics, Font, FontStyle, Brushes, GraphicsUnit, PointF
    from System.Drawing.Text import TextRenderingHint
    from System.Drawing.Imaging import ImageFormat
    from System.IO import MemoryStream
    from contextlib import ExitStack
    from io import BytesIO
    with ExitStack() as stack:
        def keep(item):
            stack.callback(item.Dispose)
            return item
        image=keep(Bitmap(width+8, size*3+8))
        g=keep(Graphics.FromImage(image))
        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit
        font=keep(Font("Segoe UI",float(size),FontStyle.Bold,GraphicsUnit.Pixel))
        length=g.MeasureString(text,font).Width
        if length>width:
            font=keep(Font("Segoe UI",max(6.,size*width/length),FontStyle.Bold,GraphicsUnit.Pixel))
        g.DrawString(text,font,Brushes.White,PointF(2.,2.))
        stream=keep(MemoryStream())
        image.Save(stream,ImageFormat.Png)
        mask=Image.open(BytesIO(bytes(stream.ToArray()))).convert("RGBA").getchannel("A")
        return mask.crop(mask.getbbox()) if mask.getbbox() else None


def _label(text, size, color, index, max_width, outline, weight, family=""):
    # Fit the whole phrase without wrapping the pronunciation onto the next cue.
    border = max(1, round(size * weight / 40)) if weight else 0
    if sys.platform=="win32" and re.search(r"[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]",text):
        try:
            mask=_rtl_mask(text,size,max_width-4*border)
        except Exception:
            mask=None
        if mask is not None:
            pad=border+2
            area=(mask.width+2*pad,mask.height+2*pad)
            alpha=Image.new("L",area)
            alpha.paste(mask,(pad,pad))
            label=Image.new("RGBA",area)
            if border:
                label.paste(outline,(0,0,*area),alpha.filter(ImageFilter.MaxFilter(2*border+1)))
            label.paste(color,(0,0,*area),alpha)
            return label
    font = _font(size,index,family)
    if family:
        missing=bytes(font.getmask(chr(0x10ffff)))
        if any(bytes(font.getmask(ch))==missing for ch in set(text) if not ch.isspace()):
            family=""
            font=_font(size,index)
    w = font.getlength(text)
    if w > max_width - 4 * border:
        size = max(8, int(size * (max_width - 4 * border) / w))
        font = _font(size,index,family)
        border = max(1, round(size * weight / 40)) if weight else 0
    left, top, right, bottom = font.getbbox(text, stroke_width=border)
    image = Image.new("RGBA", (max(1, right - left + 4), max(1, bottom - top + 4)))
    ImageDraw.Draw(image).text(
        (2 - left, 2 - top),
        text,
        font=font,
        fill=color,
        stroke_width=border,
        stroke_fill=outline,
    )
    if image.width > max_width:
        image = image.resize((max_width, image.height), Image.Resampling.LANCZOS)
    return image


def bright_background(level, previous):
    # Two thresholds prevent rapid switching near mid-grey.
    if level is None:
        return previous
    if previous is None:
        return level >= 0.55
    return level >= (0.43 if previous else 0.64)


def contrast_style(state, bright):
    if not state.get("contrast") or bright is None:
        return state

    def adjust(color, dark):
        channels = bytes.fromhex(color[1:])
        luma = sum(v * w for v, w in zip(channels, (0.213, 0.715, 0.072)))
        # Keep the selected hue and leave readable colors untouched.
        if dark:
            factor = min(1, 66 / max(1, luma))
            result = [round(v * factor) for v in channels]
        else:
            factor = min(1, 55 / max(1, 255 - luma))
            result = [255 - round((255 - v) * factor) for v in channels]
        return "#" + bytes(result).hex()

    return dict(
        state,
        colors=[adjust(c, bright) for c in state["colors"]],
        outline=adjust(state["outline"], not bright),
    )


class ContrastFade:
    def __init__(self):
        self.target = None
        self.start = self.since = 0.0

    def value(self, bright, now):
        if self.target is None or bright is None:
            self.target = bright
            self.start = float(bool(bright))
            return self.start
        t = min(1.0, max(0.0, (now - self.since) / 0.6))
        value = self.start + (float(self.target) - self.start) * t * t * (3 - 2 * t)
        if bright != self.target:
            self.start, self.since, self.target = value, now, bright
        return value


class Renderer:
    def __init__(self, width, height, dpi):
        self.width, self.height, self.dpi = width, height, dpi
        self._cached = lru_cache(6)(self._render_pair)

    def _render_pair(
        self, text, reading, face, scale, reading_scale, colors, outline, weight, shadow, family="", reverse=False
    ):
        size = max(16, min(round(40 * self.dpi * scale), int(self.height * 0.235)))
        reading_size = max(12, round(32 * self.dpi * reading_scale))
        padding = (
            max(5, round(max(size, reading_size if reading else 0) * 0.22))
            if shadow
            else 0
        )
        width = self.width - 10 - 2 * padding
        original = _label(text, size, colors[0], face, width, outline, weight, family)
        lines = [original]
        if reading:
            lines.append(
                _label(reading, reading_size, colors[1], 1, width, outline, weight, family)
            )
        if reverse:lines.reverse()
        gap = round(size * 0.08)
        result = Image.new(
            "RGBA",
            (
                max(line.width for line in lines) + 2 * padding,
                sum(line.height for line in lines)
                + gap * (len(lines) - 1)
                + 2 * padding,
            ),
        )
        y = padding
        for line in lines:
            result.paste(line, ((result.width - line.width) // 2, y))
            y += line.height + gap
        if shadow:
            # Blur only the alpha mask, preserving the fully transparent desktop.
            mask = result.getchannel("A").filter(
                ImageFilter.GaussianBlur(max(1, size * 0.065))
            )
            shade = Image.new("RGBA", result.size)
            shade.paste(
                (0, 0, 0, 180),
                (
                    0,
                    round(size * 0.07),
                    result.width,
                    result.height + round(size * 0.07),
                ),
                mask,
            )
            result = Image.alpha_composite(shade, result)
        return result, 2 * padding

    def content_height(self, state):
        scale = max(state["scale"], state.get("readingScale", state["scale"]))
        return min(self.height, round(222 * self.dpi * max(1, scale)))

    def render(self, state, now, contrast=None):
        alternate = None
        if contrast is not None:
            if 0 < contrast < 1:
                alternate = contrast_style(state, True)
            state = contrast_style(state, contrast == 1)
        elapsed = (now - state["anchor"]) if state["playing"] else 0
        rate = state.get("rate", 1)
        elapsed *= rate
        adjustment = state.get("adjustment", 0)
        applied = max(-elapsed * 0.2, min(adjustment, elapsed * 0.2))
        clock = state["position"] + elapsed + applied
        remaining = adjustment - applied
        if remaining:
            rate *= 1.2 if remaining > 0 else 0.8
        limit = state.get("limit")
        release = state.get("release")
        until_release = None
        if limit is not None and release is not None:
            if clock >= release:
                limit = None
            elif state["playing"]:
                until_release = (release - clock) / rate
        if limit is not None:
            clock = min(clock, limit)
        cues = state["lines"]
        times = state["times"]
        if state.get("ended") or clock >= state["duration"] or not cues:
            return None, None
        shift, boundary = 0, float("inf")
        for at, delta in state.get("sections", ()):
            if at > clock:
                boundary = at
                break
            shift = delta
        tempo = state.get("tempo",1)
        t = clock * tempo + state["offset"] + shift
        i = max(0, bisect.bisect_right(times, t) - 1)
        next_time = times[i + 1] if i + 1 < len(times) else float("inf")
        lead = min(0.5, next_time - times[i])
        motion = min(lead, state.get("motion", 250) / 1000)
        u = min(1, max(0, (lead - (next_time - t)) / max(0.001, motion)))
        p = 0 if limit is not None and clock >= limit else u * u * (3 - 2 * u)
        # A static phrase stays in the compositor until the next transition.
        wait = (
            max(
                0.001,
                min((next_time - t - (0 if u == 1 else lead))/tempo, state["duration"] - clock, boundary - clock)
                / rate,
            )
            if state["playing"] and (limit is None or clock < limit)
            else None
        )
        if limit is not None and wait is not None:
            wait = min(wait, (limit - clock) / rate)
        if until_release is not None and wait is None:
            wait = until_release
        if remaining and wait is not None:
            wait = min(wait, abs(remaining) / (state.get("rate", 1) * 0.2))
        img = Image.new("RGBA", (self.width, self.height))
        height = self.content_height(state)
        step = height * 0.427
        mid = self.height - height * 0.635
        colors = tuple(state.get("colors", ("#eceae4", "#c2cfd8")))
        opacity = state.get("opacity", 0.94)
        for n, cue in enumerate(cues[i : i + 3]):
            alpha = (
                opacity
                * (max(0, 1 - p * 1.4), 0.62 + 0.38 * p, 0.62 * max(0, 2 * p - 1))[n]
            )
            if alpha <= 0:
                continue
            if n == 0 and limit is not None and clock >= limit:
                cue = {"text": "♪ ♪ ♪", "reading": ""}
            pair, extra = self._cached(
                cue["text"],
                cue["reading"],
                state["face"],
                state["scale"],
                state.get("readingScale", state["scale"]),
                colors,
                state.get("outline", "#242936"),
                state.get("weight", 2),
                state.get("shadow", False), state.get("font",""), state.get("reverseText",False),
            )
            if alternate:
                # Blend cached glyphs so changing color never rebuilds fonts per frame.
                other, _ = self._cached(
                    cue["text"], cue["reading"], state["face"], state["scale"],
                    state.get("readingScale", state["scale"]), tuple(alternate["colors"]),
                    alternate["outline"], state.get("weight", 2), state.get("shadow", False), state.get("font",""), state.get("reverseText",False),
                )
                pair = Image.blend(pair, other, contrast)
            y = mid + step * (-p, 1 - p, 2 - p)[n]
            z = (1 - 0.25 * p, 0.64 + 0.36 * p, 0.64)[n]
            # Keep font size identical with shadows on and off.
            z *= min(1, height * 0.455 / max(1, pair.height - extra))
            if abs(z - 1) > 0.002:
                pair = pair.resize(
                    (max(1, round(pair.width * z)), max(1, round(pair.height * z))),
                    Image.Resampling.BILINEAR,
                )
            if alpha < 1:
                pair = pair.copy()
                pair.putalpha(pair.getchannel("A").point(lambda a: a * alpha))
            img.alpha_composite(
                pair, (round((self.width - pair.width)*state.get("posX",.5)), round(y - pair.height / 2))
            )
        return img, wait


class Captions:
    def __init__(self):
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._update = threading.Event()
        self._ready = threading.Event()
        self._error = None
        self._thread = None

    def set_state(self, state):
        state = dict(
            state,
            anchor=time.monotonic()
            - max(0, min(2, (time.time() * 1000 - state["sent"]) / 1000)),
        )
        state["times"] = [l["time"] for l in state["lines"]]
        with self._lock:
            self._state = state
            self._update.set()

    def start(self, state):
        self.set_state(state)
        self._thread = threading.Thread(
            target=self._run, name="Singlow captions", daemon=True
        )
        self._thread.start()
        if not self._ready.wait(5) or self._error:
            self.stop()
            raise RuntimeError(str(self._error or "창을 열 수 없어요."))

    def stop(self):
        self._stop.set()
        self._update.set()

    def _run(self):
        try:
            from layered import LayeredWindow, target_display

            with ExitStack() as windows:
                check_at = hidden_check = 0
                hidden=False
                selected = signature = window = None
                state = None
                while not self._stop.is_set():
                    if window:
                        window.pump()
                    now = time.monotonic()
                    changed = self._update.is_set()
                    if changed:
                        with self._lock:
                            self._update.clear()
                            state = self._state
                    if now >= check_at or selected != state.get("display", "primary"):
                        selected = state.get("display", "primary")
                        check_at = now + 3
                        try:
                            display = target_display(selected)
                        except (OSError, RuntimeError):
                            if not window:
                                raise
                        else:
                            key = (display[0], bytes(display[1]))
                            if key != signature:
                                windows.close()
                                window = windows.enter_context(LayeredWindow(display))
                                renderer = Renderer(window.width, window.height, window.dpi)
                                signature = key
                                due = sample_at = 0.0
                                bright = candidate = None
                                fade = ContrastFade()
                                changed = True
                    if changed:
                        area=window.display[1].work
                        window.xy.x=area.left+round((area.right-area.left-window.width)*state.get("posX",.5))
                        window.xy.y=area.top+round((area.bottom-area.top-window.height-9*window.dpi)*state.get("posY",1))
                    if changed or now>=hidden_check:
                        from desktop import foreground_fullscreen
                        hide=bool(state.get("hideFull") and foreground_fullscreen())
                        hidden_check=now+.45
                        changed |= hidden!=hide
                        hidden=hide
                    if hidden:
                        if window.visible:window.show(None)
                        self._ready.set()
                        self._update.wait(.08)
                        continue
                    if not state.get("contrast"):
                        bright = candidate = None
                        sample_at = 0
                    elif (
                        (window.visible or changed)
                        and now >= sample_at
                        and (changed or due - now > 0.08)
                    ):
                        # Do not block animation frames waiting for the display driver.
                        mode = bright_background(
                            window.brightness(renderer.content_height(state)), bright
                        )
                        # Reject a single bright flash in a video or window transition.
                        if bright is None or candidate == mode:
                            changed |= mode != bright
                            bright = mode
                        candidate = mode
                        sample_at = now + (0.22 if bright != mode else 0.4)
                        now = time.monotonic()
                    if changed or now >= due:
                        amount = fade.value(bright, now) if state.get("fade",True) else float(bool(bright))
                        img, delay = renderer.render(state, now, amount if bright is not None else None)
                        if bright is not None and amount != float(bright) and img is not None:
                            delay = min(1 / 30, delay) if delay is not None else 1 / 30
                        window.show(img)
                        self._ready.set()
                        due = (
                            now + max(1 / 50, delay)
                            if delay is not None
                            else float("inf")
                        )
                    self._update.wait(max(0, min(0.08, due - time.monotonic())))
        except Exception as exc:
            self._error = exc
            self._ready.set()
