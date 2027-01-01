"""A click-through, no-activate, per-pixel alpha window on the selected monitor."""

import ctypes as c
from ctypes import wintypes as w

user = c.WinDLL("user32", use_last_error=True)
gdi = c.WinDLL("gdi32", use_last_error=True)


def fn(dll, name, result, *args):
    f = getattr(dll, name)
    f.argtypes = args
    f.restype = result
    return f


class MonitorInfo(c.Structure):
    _fields_ = [
        ("size", w.DWORD),
        ("bounds", w.RECT),
        ("work", w.RECT),
        ("flags", w.DWORD),
        ("device", w.WCHAR * 32),
    ]


class BitmapInfo(c.Structure):
    _fields_ = [
        ("size", w.DWORD),
        ("width", w.LONG),
        ("height", w.LONG),
        ("planes", w.WORD),
        ("bits", w.WORD),
        ("compression", w.DWORD),
        ("bytes", w.DWORD),
        ("xres", w.LONG),
        ("yres", w.LONG),
        ("used", w.DWORD),
        ("important", w.DWORD),
    ]


class Blend(c.Structure):
    _fields_ = [
        ("op", w.BYTE),
        ("flags", w.BYTE),
        ("opacity", w.BYTE),
        ("alpha", w.BYTE),
    ]


MonitorCallback = c.WINFUNCTYPE(w.BOOL, w.HANDLE, w.HDC, c.POINTER(w.RECT), w.LPARAM)
enum_monitors = fn(user, "EnumDisplayMonitors", w.BOOL, w.HDC, c.POINTER(w.RECT), MonitorCallback, w.LPARAM)
monitor_info = fn(user, "GetMonitorInfoW", w.BOOL, w.HANDLE, c.POINTER(MonitorInfo))
create = fn(
    user,
    "CreateWindowExW",
    w.HWND,
    w.DWORD,
    w.LPCWSTR,
    w.LPCWSTR,
    w.DWORD,
    c.c_int,
    c.c_int,
    c.c_int,
    c.c_int,
    w.HWND,
    w.HMENU,
    w.HINSTANCE,
    c.c_void_p,
)
destroy = fn(user, "DestroyWindow", w.BOOL, w.HWND)
show = fn(user, "ShowWindow", w.BOOL, w.HWND, c.c_int)
get_dc = fn(user, "GetDC", w.HDC, w.HWND)
pixel = fn(gdi, "GetPixel", w.DWORD, w.HDC, c.c_int, c.c_int)
release_dc = fn(user, "ReleaseDC", c.c_int, w.HWND, w.HDC)
create_dc = fn(gdi, "CreateCompatibleDC", w.HDC, w.HDC)
delete_dc = fn(gdi, "DeleteDC", w.BOOL, w.HDC)
bitmap = fn(
    gdi,
    "CreateDIBSection",
    w.HANDLE,
    w.HDC,
    c.POINTER(BitmapInfo),
    w.UINT,
    c.POINTER(c.c_void_p),
    w.HANDLE,
    w.DWORD,
)
select = fn(gdi, "SelectObject", w.HANDLE, w.HDC, w.HANDLE)
delete = fn(gdi, "DeleteObject", w.BOOL, w.HANDLE)
update = fn(
    user,
    "UpdateLayeredWindow",
    w.BOOL,
    w.HWND,
    w.HDC,
    c.POINTER(w.POINT),
    c.POINTER(w.SIZE),
    w.HDC,
    c.POINTER(w.POINT),
    w.DWORD,
    c.POINTER(Blend),
    w.DWORD,
)
dispatch = fn(user, "DispatchMessageW", c.c_ssize_t, c.POINTER(w.MSG))


def required(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def monitors():
    screens = []

    @MonitorCallback
    def collect(handle, dc, rect, data):
        info = MonitorInfo(c.sizeof(MonitorInfo))
        if monitor_info(handle, c.byref(info)):
            screens.append((handle, info))
        return True

    required(enum_monitors(None, None, collect, 0))
    if not screens:
        raise RuntimeError("연결된 모니터를 찾지 못했어요.")
    return sorted(screens, key=lambda item: (not (item[1].flags & 1), item[1].device))


def display_list():
    return [
        dict(id=info.device.split("\\")[-1], primary=bool(info.flags & 1),
             width=info.bounds.right - info.bounds.left,
             height=info.bounds.bottom - info.bounds.top)
        for _, info in monitors()
    ]


def target_display(selected):
    screens = monitors()
    for handle, info in screens:
        if info.device.split("\\")[-1] == selected:
            return handle, info
    return screens[0]


class LayeredWindow:
    hwnd = dc = mem = bmp = old = None

    def __init__(self, display):
        self.display = display

    def __enter__(self):
        try:
            mon, info = self.display
            area = info.work
            xdpi, ydpi = w.UINT(96), w.UINT(96)
            try:
                getdpi = fn(
                    c.WinDLL("shcore"),
                    "GetDpiForMonitor",
                    w.LONG,
                    w.HANDLE,
                    c.c_int,
                    c.POINTER(w.UINT),
                    c.POINTER(w.UINT),
                )
                getdpi(mon, 0, c.byref(xdpi), c.byref(ydpi))
            except (AttributeError, OSError):
                pass
            self.dpi = max(0.65, min(xdpi.value / 96, (area.bottom - area.top) / 820))
            self.width = min(
                int((area.right - area.left) * 0.95), round(1440 * self.dpi)
            )
            self.height = round(333 * self.dpi)
            self.xy = w.POINT(
                (area.right + area.left - self.width) // 2,
                area.bottom - self.height - round(9 * self.dpi),
            )
            self.size = w.SIZE(self.width, self.height)
            # WS_EX_LAYERED | TRANSPARENT | NOACTIVATE | TOOLWINDOW | TOPMOST
            style = 0x80000 | 0x20 | 0x08000000 | 0x80 | 0x8
            self.hwnd = required(
                create(
                    style,
                    "STATIC",
                    "",
                    0x80000000,
                    self.xy.x,
                    self.xy.y,
                    self.width,
                    self.height,
                    None,
                    None,
                    None,
                    None,
                )
            )
            self.dc = required(get_dc(None))
            self.mem = required(create_dc(self.dc))
            self.pixels = c.c_void_p()
            header = BitmapInfo(c.sizeof(BitmapInfo), self.width, -self.height, 1, 32)
            self.bmp = required(
                bitmap(self.dc, c.byref(header), 0, c.byref(self.pixels), None, 0)
            )
            self.old = required(select(self.mem, self.bmp))
            self.visible = False
            return self
        except Exception:
            self.__exit__()
            raise

    def pump(self):
        msg = w.MSG()
        while user.PeekMessageW(c.byref(msg), None, 0, 0, 1):
            user.TranslateMessage(c.byref(msg))
            dispatch(c.byref(msg))

    def brightness(self, height):
        # Ignore our own glyphs even when the compositor includes layered windows.
        levels = []
        for fx in (0.33, 0.5, 0.67):
            for fy in (0.26, 0.48, 0.79):
                x, y = round(self.width * fx), self.height - round(height * (1 - fy))
                if self.visible:
                    for dx in (0, 8, -8, 16, -16, 24, -24):
                        alpha = self.pixels.value + 4 * (y * self.width + x + dx) + 3
                        if (
                            0 <= x + dx < self.width
                            and not c.c_ubyte.from_address(alpha).value
                        ):
                            x += dx
                            break
                    else:
                        continue
                rgb = pixel(self.dc, self.xy.x + x, self.xy.y + y)
                if rgb != 0xFFFFFFFF:
                    levels.append(
                        (
                            0.213 * (rgb & 255)
                            + 0.715 * ((rgb >> 8) & 255)
                            + 0.072 * ((rgb >> 16) & 255)
                        )
                        / 255
                    )
        return sum(levels) / len(levels) if levels else None

    def show(self, img):
        if img is None:
            show(self.hwnd, 0)
            self.visible = False
            return
        # Windows expects premultiplied color channels, then the alpha channel.
        data = img.convert("RGBa").tobytes("raw", "BGRa")
        if len(data) != self.width * self.height * 4:
            raise ValueError("Invalid frame size")
        c.memmove(self.pixels, data, len(data))
        required(
            update(
                self.hwnd,
                self.dc,
                c.byref(self.xy),
                c.byref(self.size),
                self.mem,
                c.byref(w.POINT()),
                0,
                c.byref(Blend(0, 0, 255, 1)),
                2,
            )
        )
        if not self.visible:
            show(self.hwnd, 4)  # SW_SHOWNOACTIVATE
            self.visible = True

    def __exit__(self, *args):
        if self.old:
            select(self.mem, self.old)
        if self.bmp:
            delete(self.bmp)
        if self.mem:
            delete_dc(self.mem)
        if self.dc:
            release_dc(None, self.dc)
        if self.hwnd:
            destroy(self.hwnd)
