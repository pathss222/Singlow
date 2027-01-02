"""Singlow for Windows. Practice recordings remain separate from recognition."""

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
import ctypes as c
from ctypes import wintypes as w
if os.name=="nt":
    user = c.WinDLL("user32",use_last_error=True)
    kernel = c.WinDLL("kernel32",use_last_error=True)
    kernel.OpenProcess.restype=w.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes=[w.HANDLE,w.DWORD,w.LPWSTR,c.POINTER(w.DWORD)]
    kernel.CloseHandle.argtypes=[w.HANDLE]
    user.GetForegroundWindow.restype=w.HWND
    user.GetWindowRect.argtypes=[w.HWND,c.POINTER(w.RECT)]
    user.GetWindowThreadProcessId.argtypes=[w.HWND,c.POINTER(w.DWORD)]
    user.IsWindowVisible.argtypes=[w.HWND]
    user.GetWindowTextLengthW.argtypes=[w.HWND]

# Check only visible browser window captions. Never store or return a tab title.
_OTT = re.compile(
    r"(?:^|[|\-–—:·]\s*)(?:netflix|넷플릭스|tving|티빙|웨이브|wavve|watcha|왓챠|"
    r"disney\s*(?:\+|plus)|디즈니\s*(?:\+|플러스)|coupang\s*play|쿠팡플레이|"
    r"prime\s*video|프라임 비디오|apple\s*tv\+?)\s*(?:$|[|\-–—:·])",re.I)

def ott_caption(caption):
    title=re.sub(r"\s*[-–—]\s*(?:Google Chrome|Microsoft.{0,4}Edge)(?:\s*.*)?$","",caption,flags=re.I)
    return bool(_OTT.search(title.strip()))

def browser_ott(target=""):
    browsers={"chrome.exe","msedge.exe"}
    if target:
        browsers.intersection_update([target.lower()])
    if not browsers:return False
    detected=False
    user.GetWindowTextW.argtypes=[w.HWND,w.LPWSTR,c.c_int]
    user.GetClassNameW.argtypes=[w.HWND,w.LPWSTR,c.c_int]
    @c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
    def visit(hwnd,unused):
        nonlocal detected
        if not user.IsWindowVisible(hwnd):return True
        name=c.create_unicode_buffer(80)
        if not user.GetClassNameW(hwnd,name,len(name)) or not name.value.startswith("Chrome_WidgetWin_"):
            return True
        pid=w.DWORD()
        user.GetWindowThreadProcessId(hwnd,c.byref(pid))
        handle=kernel.OpenProcess(0x1000,False,pid.value)
        if not handle:return True
        try:
            buf=c.create_unicode_buffer(2048)
            n=w.DWORD(len(buf))
            if kernel.QueryFullProcessImageNameW(handle,0,buf,c.byref(n)) and Path(buf.value).name.lower() in browsers:
                if user.GetWindowTextW(hwnd,buf,len(buf)) and ott_caption(buf.value):
                    detected=True
        finally:
            kernel.CloseHandle(handle)
        return not detected
    user.EnumWindows(visit,0)
    return detected


def apps():
    found={}
    @c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
    def visit(hwnd,unused):
        if user.IsWindowVisible(hwnd) and user.GetWindowTextLengthW(hwnd):
            pid=w.DWORD()
            user.GetWindowThreadProcessId(hwnd,c.byref(pid))
            h=kernel.OpenProcess(0x1000,False,pid.value)
            if h:
                try:
                    buf=c.create_unicode_buffer(2048)
                    n=w.DWORD(2048)
                    if kernel.QueryFullProcessImageNameW(h,0,buf,c.byref(n)):
                        name=Path(buf.value).name
                        if pid.value!=os.getpid() and name.lower() not in ("explorer.exe","shellexperiencehost.exe"):
                            found.setdefault(name,pid.value)
                finally:
                    kernel.CloseHandle(h)
        return True
    user.EnumWindows(visit,0)
    return found


class AppStream:
    def __init__(self, name, callback):
        self.pid=apps().get(name)
        if not self.pid or sys.getwindowsversion().build<20348:
            raise ValueError("선택한 앱을 열고 Windows의 앱별 소리 인식 지원을 확인해 주세요.")
        self.stop=threading.Event()
        self.callback=callback
        self.failed=False

    def _run(self):
        from updater import BASE
        sink=c.WINFUNCTYPE(c.c_int,c.c_void_p,c.c_uint)
        @sink
        def push(ptr,n):
            if self.stop.is_set():
                return 0
            if n:
                self.callback(c.string_at(ptr,n*4) if ptr else bytes(n*4),n,None,0)
            return 1
        try:
            dll=c.WinDLL(str((BASE/"native-v2" if (BASE/"native-v2").is_dir() else BASE)/"loopback.dll"))
            dll.captureApp.argtypes=[w.DWORD,sink]
            self.failed=dll.captureApp(self.pid,push)!=0
        finally:
            self.stop.set()

    def is_active(self):
        return not self.stop.is_set()

    def __enter__(self):
        self.thread=threading.Thread(target=self._run,daemon=True)
        self.thread.start()
        return self

    def __exit__(self,*args):
        self.stop.set()
        self.thread.join(1)


def foreground_fullscreen():
    hwnd=user.GetForegroundWindow()
    pid=w.DWORD()
    user.GetWindowThreadProcessId(hwnd,c.byref(pid))
    if not hwnd or pid.value==os.getpid():return False
    rect=w.RECT()
    if not user.GetWindowRect(hwnd,c.byref(rect)):return False
    from layered import monitors
    return any(rect.left==a.bounds.left and rect.top==a.bounds.top and
               rect.right==a.bounds.right and rect.bottom==a.bounds.bottom for _,a in monitors())


def installed_fonts():
    import winreg
    paths={}
    for root,base in ((winreg.HKEY_LOCAL_MACHINE,Path(os.environ["WINDIR"])/"Fonts"),
                      (winreg.HKEY_CURRENT_USER,Path(os.environ["LOCALAPPDATA"])/"Microsoft/Windows/Fonts")):
        try:
            with winreg.OpenKey(root,r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts") as key:
                for i in range(winreg.QueryInfoKey(key)[1]):
                    name,path,_=winreg.EnumValue(key,i)
                    file=base/path
                    if file.suffix.lower() in (".ttf",".otf",".ttc") and file.is_file():
                        paths[name.split(" (")[0]]=str(file)
        except OSError:
            pass
    return paths


def startup(enabled):
    import winreg
    from updater import BASE
    exe=BASE.parent/"Singlow.exe"
    if not exe.is_file():raise FileNotFoundError()
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,r"Software\Microsoft\Windows\CurrentVersion\Run") as key:
        if enabled:winreg.SetValueEx(key,"Singlow",0,winreg.REG_SZ,f'"{exe}"')
        else:
            try:winreg.DeleteValue(key,"Singlow")
            except FileNotFoundError:pass


def vk(text):
    tokens=text.split("+")
    codes={"Space":32,"Left":37,"Up":38,"Right":39,"Down":40,**{"F"+str(i):111+i for i in range(1,13)}}
    mod=0x4000
    for name in tokens[:-1]:mod|={"Alt":1,"Ctrl":2,"Shift":4}[name]
    return mod,codes.get(tokens[-1],ord(tokens[-1][0]))


class Shortcuts:
    def __init__(self):
        self.lock=threading.Lock()
        self.thread=None
        self.stop=threading.Event()
        self.keys={}

    def configure(self,keys):
        with self.lock:
            if keys==self.keys:return self.conflicts if keys else []
            self.stop.set()
            if self.thread:self.thread.join(1)
            self.keys=keys
            self.conflicts=[]
            if keys:
                self.stop=threading.Event()
                ready=threading.Event()
                self.thread=threading.Thread(target=self._run,args=(keys,self.stop,ready),daemon=True)
                self.thread.start()
                ready.wait(1)
            return self.conflicts

    def _run(self,keys,stop,ready):
        import webview
        bound={}
        try:
            for i,(action,key) in enumerate(keys.items(),1):
                if user.RegisterHotKey(None,i,*vk(key)):bound[i]=action
                else:self.conflicts.append(key)
            ready.set()
            msg=w.MSG()
            while not stop.wait(.04):
                while user.PeekMessageW(c.byref(msg),None,0x312,0x312,1):
                    if msg.wParam in bound and webview.windows:
                        webview.windows[0].run_js("window.singlowKey?.("+json.dumps(bound[msg.wParam])+")")
        finally:
            for i in bound:user.UnregisterHotKey(None,i)


class WindowsTools:
    def thumbnail(self,title):
        import base64
        from media_session import _manager
        async def read():
            from winrt.windows.storage.streams import DataReader
            session=(await _manager()).get_current_session()
            if not session:return
            meta=await session.try_get_media_properties_async()
            if not meta or meta.title.strip()!=title or not meta.thumbnail:return
            stream=await meta.thumbnail.open_read_async()
            try:
                if not 0<stream.size<=2_000_000 or stream.content_type not in ("image/jpeg","image/png"):return
                reader=DataReader(stream)
                data=bytearray(await reader.load_async(stream.size))
                reader.read_bytes(data)
                return "data:"+stream.content_type+";base64,"+base64.b64encode(data).decode()
            finally:stream.close()
        try:return asyncio.run(asyncio.wait_for(read(),2))
        except Exception:return None

    def window_action(self, action):
        from System import Action
        from System.Windows.Forms import FormWindowState, Screen, Cursor
        from System.Drawing import Rectangle, Point
        form = self._window.native
        edges = ("w","e","n","nw","ne","s","sw","se")
        if action == "state":
            return form.WindowState == FormWindowState.Maximized
        def apply():
            maximized = form.WindowState == FormWindowState.Maximized
            if action == "close":
                form.Close()
                return
            elif action == "minimize":
                form.WindowState = FormWindowState.Minimized
                return
            elif action == "maximize":
                if maximized:
                    form.WindowState = FormWindowState.Normal
                else:
                    screen = Screen.FromControl(form)
                    area = screen.WorkingArea
                    form.MaximizedBounds = Rectangle(area.X-screen.Bounds.X, area.Y-screen.Bounds.Y,
                                                     area.Width, area.Height)
                    form.WindowState = FormWindowState.Maximized
            elif action == "move" or action in edges:
                if not user.GetAsyncKeyState(1) & 0x8000:
                    return
                if maximized:
                    if action != "move": return
                    pos = Cursor.Position
                    fraction = (pos.X-form.Left)/max(1,form.Width)
                    form.WindowState = FormWindowState.Normal
                    form.Location = Point(pos.X-int(form.Width*fraction),pos.Y-16)
                # Hand the drag to Windows for native movement and edge resizing.
                command = 0xF012 if action=="move" else 0xF001 + edges.index(action)
                user.ReleaseCapture()
                user.SendMessageW(w.HWND(form.Handle.ToInt64()),0x0112,command,0)
                return
            else:
                return
        form.BeginInvoke(Action(apply))

    def mini_player(self,on):
        from System import Action
        from System.Windows.Forms import FormWindowState
        from System.Drawing import Size
        form=self._window.native
        def change():
            if on and not getattr(self,"_size",None):
                self._size=(form.Bounds,form.WindowState)
                form.WindowState=FormWindowState.Normal
                form.TopMost=True
                form.Size=Size(510,225)
            elif not on and getattr(self,"_size",None):
                form.TopMost=False
                bounds,state=self._size
                form.Bounds=bounds
                form.WindowState=state
                self._size=None
        form.BeginInvoke(Action(change))

    def app_names(self):
        return sorted(apps(),key=str.lower) if sys.getwindowsversion().build>=20348 else []

    def font_names(self):
        return sorted(installed_fonts())

    def set_startup(self,on):
        startup(on is True)

    def set_keys(self,keys):
        return self._keys.configure(clean_preferences(dict(keys=keys)).get("keys",{}))

    def is_background(self):
        return self._hidden

    def _attach(self,window):
        self._hidden=False
        self._window=window
        self._tray=None
        self._quit=False
        def state(hidden):
            self._hidden=hidden
            try:window.run_js("window.singlowBackground?.("+json.dumps(hidden)+")")
            except Exception:pass
        def show(*_):
            def reveal():
                window.show()
                window.restore()
                state(False)
            threading.Thread(target=reveal,daemon=True).start()
        def quit_now(*_):
            self._quit=True
            threading.Thread(target=window.destroy,daemon=True).start()
        def setup():
            from System import Action
            from System.Windows.Forms import NotifyIcon, ContextMenuStrip
            from System.Drawing import Icon
            from updater import BASE
            def make():
                if self._tray:return
                tray=NotifyIcon()
                tray.Icon=Icon(str(BASE/"singlow.ico"))
                tray.Text="Singlow"
                tray.DoubleClick+=show
                tray.ContextMenuStrip=ContextMenuStrip()
                item=tray.ContextMenuStrip.Items.Add("Singlow 열기")
                item.Click+=show
                item=tray.ContextMenuStrip.Items.Add("종료")
                item.Click+=quit_now
                self._tray=tray
            window.native.BeginInvoke(Action(make))
        def closing():
            if not self._quit and self._tray and self.load_preferences().get("tray",True):
                self._tray.Visible=True
                def hide():
                    window.hide()
                    state(True)
                threading.Thread(target=hide,daemon=True).start()
                return False
            if self._tray:self._tray.Dispose()
        def removed():
            self._keys.configure({})
        self._reveal=show
        window.events.shown+=setup
        window.events.closing+=closing
        window.events.closed+=removed
        window.events.minimized+=lambda:state(True)
        window.events.restored+=lambda:state(False)
        window.events.maximized+=lambda:state(False)

    def storage_info(self):
        folder=self._prefs_path().parent
        usage=sum(p.stat().st_size for p in folder.rglob("*") if p.is_file()) if folder.exists() else 0
        return f"내 PC 저장 공간 {usage/1048576:.1f} MB · 백업에 녹음은 포함되지 않아요."

    def storage_action(self,action):
        import webview,sqlite3,tempfile,zipfile,shutil,contextlib
        folder=self._prefs_path().parent
        folder.mkdir(exist_ok=True,parents=True)
        if action=="clearCache":
            from updater import BASE as BASE_PATH
            count=0
            for d in (folder/"cache",BASE_PATH/"__pycache__"):
                if not d.is_dir() or d.is_symlink() or d.is_junction():continue
                for file in d.iterdir():
                    if file.is_file() and file.suffix.lower() in (".pyc",".tmp",".cache"):
                        count+=file.stat().st_size
                        file.unlink()
            return f"캐시 {count/1048576:.2f} MB 정리 완료 · "+self.storage_info()
        if action not in ("backup","restore"):raise ValueError()
        win=webview.windows[0]
        choice=win.create_file_dialog(webview.FileDialog.SAVE if action=="backup" else webview.FileDialog.OPEN,
              save_filename="Singlow-backup.zip" if action=="backup" else "",
              file_types=("Singlow (*.zip)",))
        if not choice:return "취소했어요."
        path=Path(choice if isinstance(choice,str) else choice[0])
        if path.suffix.lower()!=".zip":raise ValueError()
        pattern=r"(?:captions\.json|library\.db|(?:covers|lyrics)/[0-9a-f]{64}\.json)"
        with tempfile.TemporaryDirectory(dir=folder) as d:
            temp=Path(d)
            if action=="backup":
                self.library_list()
                with contextlib.closing(sqlite3.connect(folder/"library.db")) as src, contextlib.closing(sqlite3.connect(temp/"library.db")) as out:
                    src.backup(out)
                with zipfile.ZipFile(path,"w",zipfile.ZIP_DEFLATED) as z:
                    z.write(temp/"library.db","library.db")
                    z.writestr("captions.json",json.dumps(self.load_preferences()))
                    for name in ("covers","lyrics"):
                        for p in (folder/name).glob("*.json"):
                            rel=p.relative_to(folder).as_posix()
                            if re.fullmatch(pattern,rel):z.write(p,rel)
                return "백업 완료"

            with zipfile.ZipFile(path) as z:
                names=z.namelist()
                if not {"captions.json","library.db"}.issubset(names) or sum(m.file_size for m in z.infolist())>300_000_000:raise ValueError()
                for name in names:
                    if not re.fullmatch(pattern,name):raise ValueError()
                    dst=temp/name
                    dst.parent.mkdir(exist_ok=True)
                    dst.write_bytes(z.read(name))
                prefs=clean_preferences(json.loads((temp/"captions.json").read_bytes()))
                prefs["startup"]=self.load_preferences().get("startup",False)
                (temp/"captions.json").write_text(json.dumps(prefs),encoding="utf8")
            with contextlib.closing(sqlite3.connect(temp/"library.db")) as db:
                db.execute("PRAGMA trusted_schema=OFF")
                if db.execute("PRAGMA integrity_check").fetchone()[0]!="ok":raise ValueError()
                if db.execute("SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view')").fetchone()[0]:raise ValueError()
                db.execute("SELECT id,title,artist,body,played,favorite,edits FROM songs LIMIT 1")
            with self._lock:
                for name in names:
                    dest=folder/name
                    dest.parent.mkdir(exist_ok=True)
                    os.replace(temp/name,dest)
            return "복원 완료"



component_status=""
component_progress=None
# Exact binaries from Singlow-Runtime-v2 (1.4.0 and 1.4.1).
_LEGACY_SPEECH = {
    "_pywhispercpp.cp312-win_amd64.pyd": "1d60bf26376eec08b94ee125762db56d01b3cf46f056bbbd0fbd7ba5d8d763d9",
    "ggml-86841a2b59af4517511626a6a3a91722.dll": "e3e9c6a0d2b383236c2d771c6e51d22afe3320f1793c4699defde8a291b417b9",
    "ggml-base-e10cb1279ce436b56e39a6dea3e127fd.dll": "f70d3a46d3efb50dacea752056808bd665f070d8048e68f2863d3597dd761e58",
    "ggml-cpu-ed6faae425aaa41cefc026d2a18bc9c3.dll": "57a0fbe413d4fb9f5c90b9e0be4258d58cb3f18069fe88a88f4ed3a095c11dd1",
    "ggml-tiny.bin": "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
    "msvcp140-a4c2229bdc2a2a630acdc095b4d86008.dll": "a4c2229bdc2a2a630acdc095b4d86008e5c3e3bc7773174354f3da4f5beb9cde",
    "vcomp140-f96f3a14d88d8846f31f3ab38a490304.dll": "f96f3a14d88d8846f31f3ab38a490304ce7d6e4f70fae4304c63e59c7aea2d30",
    "whisper-8b931a70b910b17cb56186ee55306895.dll": "ee44694c83baa6bc4c10d79c508304f6b0b6237a04d51d7d799a931dde49fe44",
}


def _cleanup_legacy_speech(base):
    """Retry locked files on later launches. Never follow directory junctions."""
    import stat

    def linked(info):
        return stat.S_ISLNK(info.st_mode) or bool(
            getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        )

    for name, digest in _LEGACY_SPEECH.items():
        bundled = "models" if name == "ggml-tiny.bin" else "Lib/site-packages"
        for folder in ("native-v2", bundled):
            try:
                directory = base
                for part in Path(folder).parts:
                    directory = directory / part
                    if linked(directory.lstat()):
                        break
                else:
                    path = directory / name
                    info = path.lstat()
                    if linked(info) or not stat.S_ISREG(info.st_mode):
                        continue
                    with path.open("rb") as stream:
                        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                            continue
                    current = path.lstat()
                    if (not linked(current) and os.path.samestat(info, current)
                            and current.st_mtime_ns == info.st_mtime_ns):
                        path.unlink()
            except OSError:
                continue


def install_components():
    import updater, zipfile, httpx
    global component_status, component_progress
    dest=updater.BASE/"native-v2"
    if dest.is_dir() or (updater.BASE/"loopback.dll").exists():
        return
    component_progress=dict(phase="check")
    component_status="앱별 인식 모듈을 받는 중이에요."
    try:
        tag="v1.5.0"
        name="Singlow-Runtime-v2.zip"
        with tempfile.TemporaryDirectory(dir=updater.BASE) as tmp, httpx.Client(timeout=60,follow_redirects=True,trust_env=False) as client:
            release=client.get(f"https://api.github.com/repos/{updater.REPO}/releases/tags/{tag}").raise_for_status().json()
            entry=next(a for a in release["assets"] if a["name"]==name)
            if not 0<entry["size"]<100_000_000:raise ValueError()
            component_progress=dict(phase="download",received=0,total=entry["size"])
            path=Path(tmp)/name
            digest=hashlib.sha256()
            with client.stream("GET",f"https://github.com/{updater.REPO}/releases/download/{tag}/{name}") as res, path.open("wb") as f:
                res.raise_for_status()
                for chunk in res.iter_bytes():
                    if f.tell()+len(chunk)>entry["size"]:raise ValueError()
                    digest.update(chunk)
                    f.write(chunk)
                    component_progress=dict(phase="download",received=f.tell(),total=entry["size"])
            component_progress=dict(phase="verify")
            if path.stat().st_size!=entry["size"] or "sha256:"+digest.hexdigest()!=entry["digest"]:raise ValueError()
            out=Path(tmp)/"ready"
            out.mkdir()
            with zipfile.ZipFile(path) as z:
                names=z.namelist()
                if len(names)>20 or sum(i.file_size for i in z.infolist())>110_000_000:raise ValueError()
                if names != ["loopback.dll"]: raise ValueError()
                (out/"loopback.dll").write_bytes(z.read("loopback.dll"))
            out.rename(dest)
        component_status=""
        component_progress=dict(phase="ready")
    except Exception:
        component_progress=dict(phase="failed")
        component_status="음성 구성 요소를 받지 못했어요. 다음 실행 때 다시 시도해요."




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
    if selected.startswith("app:"):
        buf = bytearray()
        def feed(chunk,*_):
            buf.extend(chunk)
        goal = 48000 * seconds * 4
        with AppStream(selected[4:],feed) as stream:
            deadline = time.monotonic()+seconds+5
            while len(buf)<goal:
                if stop.wait(.02):raise InterruptedError()
                if not stream.is_active() or time.monotonic()>deadline:
                    raise ValueError("선택한 앱의 소리를 받지 못했어요.")
        return downmix(buf[:goal],2,48000),time.time()*1000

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
    for k in ("shortcuts", "outsideKeys", "tray", "skipAds", "skipOTT", "mixMode", "reverseText",
              "hideFull", "fade", "startup"):
        if type(values.get(k)) is bool:
            result[k] = values[k]
    for k in ("posX", "posY"):
        if type(values.get(k)) in (float, int) and 0 <= values[k] <= 1:
            result[k] = values[k]
    for k in ("font", "targetApp"):
        if isinstance(values.get(k), str) and len(values[k]) < 200:
            result[k] = values[k]
    if isinstance(values.get("keys"), dict):
        result["keys"] = {k: v for k,v in values["keys"].items()
                          if k in ("overlay","minus","plus","resync","play") and
                          isinstance(v,str) and re.fullmatch(r"(?:Ctrl|Alt|Shift)(?:\+(?:Ctrl|Alt|Shift)){0,2}\+(?:[A-Z0-9]|Left|Right|Up|Down|Space|F[1-9]|F1[0-2])",v)}
    if values.get("landscape") in ("auto","dawn","day","sunset","night","none"):
        result["landscape"] = values["landscape"]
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


class Bridge(WindowsTools):
    def __init__(self):
        self._keys = Shortcuts()
        self._hidden = False
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._captions = None
        self._caption_lock = threading.Lock()
        self._watch_lock = threading.Lock()
        self._watch_stop = threading.Event()
        self._watch_id = -1
        self._media_identity = None
        self._control_lock = threading.Lock()
        self._recognition_wait = threading.Event()
        self._practice_meter = False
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
        import catalog
        return {"version": updater.current, "status": component_status or updater.status, "songs": catalog.status(),
                "jobs": {"app": getattr(updater,"progress",None), "songs": catalog.progress, "voice": component_progress}}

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

    def _library(self, sql, args=(), prune=False):
        import sqlite3
        from contextlib import closing
        folder = self._prefs_path().parent
        folder.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(folder / "library.db")) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("""CREATE TABLE IF NOT EXISTS songs (
                id TEXT PRIMARY KEY, title TEXT, artist TEXT, body TEXT, played INTEGER,
                favorite INTEGER DEFAULT 0, edits TEXT DEFAULT '{}')""")
            db.execute("CREATE TABLE IF NOT EXISTS timing (id TEXT PRIMARY KEY, points TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS practice (id TEXT PRIMARY KEY, data TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS custom (id TEXT PRIMARY KEY, data TEXT)")
            rows = [dict(row) for row in db.execute(sql, args)]
            if prune:
                db.execute("""DELETE FROM songs WHERE favorite=0 AND edits='{}' AND id NOT IN (SELECT id FROM timing)
                    AND id NOT IN (SELECT id FROM practice)
                    AND id NOT IN (SELECT id FROM songs ORDER BY played DESC LIMIT 50)""")
            return rows

    def remember_track(self, track):
        data = {k:track[k] for k in ("title","artist","text","duration","source","readings","edition") if k in track}
        if len(data["text"]) > 60000:
            raise ValueError("Track too large")
        identity = [data["title"], data["artist"], data["text"].replace("\r\n", "\n"), data.get("edition","")]
        uid = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        rows = self._library("""INSERT INTO songs(id,title,artist,body,played) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET played=excluded.played,body=excluded.body
            RETURNING id,favorite,edits""", (uid, data["title"], data["artist"],
                json.dumps(data, ensure_ascii=False), time.time_ns()), True)
        timing = self._library("SELECT points FROM timing WHERE id=?", (uid,))
        return dict(rows[0], points=json.loads(timing[0]["points"]) if timing else [])

    def library_timing(self, uid, points):
        if not points:
            self._library("DELETE FROM timing WHERE id=?", (uid,))
        else:
            self._library("INSERT OR REPLACE INTO timing VALUES(?,?)", (uid, json.dumps(points)))
        return True

    def library_list(self, favorites=False):
        return self._library("""SELECT id,title,artist,favorite,edits!='{}' AS edited
            FROM songs WHERE (?=0 OR favorite=1) ORDER BY played DESC""", (int(favorites),))

    def library_track(self, uid):
        rows = self._library("SELECT body FROM songs WHERE id=?", (uid,))
        return json.loads(rows[0]["body"]) if rows else None

    def library_star(self, uid, enabled):
        return bool(self._library("UPDATE songs SET favorite=? WHERE id=? RETURNING id",
                                  (int(bool(enabled)), uid)))

    def library_edit(self, uid, edits):
        if not isinstance(edits, dict) or len(edits) > 1200:
            return False
        return bool(self._library("UPDATE songs SET edits=? WHERE id=? RETURNING id",
                                   (json.dumps(edits, ensure_ascii=False), uid)))

    def library_remove(self, uid):
        self._library("DELETE FROM timing WHERE id=?", (uid,))
        self._library("DELETE FROM practice WHERE id=?", (uid,))
        self._library("DELETE FROM songs WHERE id=?", (uid,))

    def practice_notes(self, uid, data=None):
        if data is not None:
            self._library("INSERT OR REPLACE INTO practice VALUES(?,?)",
                          (uid, json.dumps(data,ensure_ascii=False)))
            return True
        rows = self._library("SELECT data FROM practice WHERE id=?", (uid,))
        return json.loads(rows[0]["data"]) if rows else {}

    def custom_data(self, name, data=None):
        if name not in ("dictionary","styles"):
            raise ValueError()
        if data is not None:
            self._library("INSERT OR REPLACE INTO custom VALUES(?,?)",
                          (name,json.dumps(data,ensure_ascii=False)))
            return True
        rows = self._library("SELECT data FROM custom WHERE id=?", (name,))
        return json.loads(rows[0]["data"]) if rows else {}

    def _takes(self, uid):
        if not re.fullmatch(r"[0-9a-f]{64}|free",uid):
            raise ValueError()
        return self._prefs_path().parent / "recordings" / uid

    def recordings(self, uid):
        folder = self._takes(uid)
        return sorted([p.stem for p in folder.glob("*.webm") if p.stem.isdigit()], reverse=True)

    def recording_save(self, uid, encoded):
        import base64
        if len(encoded)>32000000:
            raise ValueError()
        data=base64.b64decode(encoded,validate=True)
        if not data.startswith(bytes.fromhex("1a45dfa3")):
            raise ValueError()
        folder=self._takes(uid)
        folder.mkdir(parents=True,exist_ok=True)
        key=str(time.time_ns()//1000000)
        with (folder/(key+".webm")).open("xb") as f:
            f.write(data)
        return key

    def recording_read(self, uid, key):
        import base64
        if key not in self.recordings(uid):
            raise ValueError()
        return base64.b64encode((self._takes(uid)/(key+".webm")).read_bytes()).decode()

    def recording_delete(self, uid, key):
        if key in self.recordings(uid):
            (self._takes(uid)/(key+".webm")).unlink()

    def recording_folder(self, uid):
        folder=self._takes(uid)
        folder.mkdir(parents=True,exist_ok=True)
        os.startfile(str(folder))

    def ott_active(self, target=""):
        return browser_ott(target)

    def media(self):
        from media_session import current_media
        return current_media(self.load_preferences().get("targetApp",""))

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
                follow(self._watch_stop, cover_title, emit, self.load_preferences().get("targetApp",""))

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

    def practice_meter(self, enabled):
        self._practice_meter = enabled is True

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
                self._vocals.report_onset = True
                self._vocals.meter_enabled = lambda: self._practice_meter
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
        with self._caption_lock:
            if self._captions is None:
                captions = Captions()
                captions.start(state)
                self._captions = captions
            else:
                self._captions.set_state(state)

    def update_overlay(self, state):
        with self._caption_lock:
            if self._captions is not None:
                self._captions.set_state(state)

    def hide_overlay(self):
        with self._caption_lock:
            if self._captions:
                self._captions.stop()
                self._captions = None


def claim_window(name=r"Local\Singlow.Desktop.Show.v1"):
    # A named auto-reset event also queues launches during app startup.
    create=kernel.CreateEventW
    create.argtypes=[c.c_void_p,w.BOOL,w.BOOL,w.LPCWSTR]
    create.restype=w.HANDLE
    kernel.SetEvent.argtypes=[w.HANDLE]
    kernel.WaitForSingleObject.argtypes=[w.HANDLE,w.DWORD]
    event=create(None,False,False,name)
    result=c.get_last_error()
    if not event:
        raise c.WinError(result)
    if result==183:
        try:
            if not kernel.SetEvent(event):
                raise c.WinError(c.get_last_error())
        finally:
            kernel.CloseHandle(event)
        return None
    return event


def startup_help(error, root):
    if not any(key in error.lower() for key in ("python.runtime","clr_loader","pythonnet","no module named 'clr'")):
        return "Singlow를 시작하지 못했어요. 아래 진단 파일을 확인해 주세요.", ""
    import base64, csv, platform
    lib=root/"Lib"/"site-packages"
    dll=lib/"pythonnet"/"runtime"/"Python.Runtime.dll"
    info=[platform.platform(),sys.version,str(dll)]
    retry="공식 ZIP을 다시 받아 새 폴더에 모두 압축 풀기 후 실행해 주세요."
    try:
        digest=hashlib.sha256(dll.read_bytes()).digest()
        info.append("sha256="+digest.hex())
    except OSError as exc:
        return "Python.Runtime.dll을 읽을 수 없어요. "+retry,str(exc)
    try:
        record=next(lib.glob("pythonnet-*.dist-info/RECORD"))
        with record.open(encoding="utf8") as f:
            expected=next(row[1] for row in csv.reader(f) if row[0].endswith("/Python.Runtime.dll"))
        if expected.startswith("sha256=") and expected[7:]!=base64.urlsafe_b64encode(digest).decode().rstrip("="):
            return "Python.Runtime.dll이 손상됐어요. "+retry,"\n".join(info)
    except (StopIteration,OSError,ValueError,IndexError):
        info.append("RECORD unavailable")
    try:
        zone=Path(str(dll)+":Zone.Identifier").read_bytes()
        if re.search(rb"ZoneId=[34]",zone):
            info.append("Internet zone")
            return ("Windows가 다운로드한 DLL로 표시했어요. 공식 배포본인지 확인한 뒤 ZIP 속성에 ‘차단 해제’가 있으면 적용하고 새 폴더에 모두 압축 풀기 후 실행해 주세요.", "\n".join(info))
    except OSError:
        pass
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full") as key:
            info.append(".NET Release="+str(winreg.QueryValueEx(key,"Release")[0]))
    except OSError:
        info.append(".NET Release unavailable")
    return "Windows .NET과의 연결에 실패했어요. 새 로컬 폴더에 모두 압축 풀기 후에도 반복되면 아래 진단 파일을 보내 주세요.", "\n".join(info)


def run():
    event=claim_window()
    if event is None:
        return
    stop=threading.Event()
    try:
        _run_window(event,stop)
    finally:
        stop.set()
        kernel.CloseHandle(event)


def _run_window(event,stop):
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
    enabled=bridge.load_preferences().get("autoUpdate", True)
    import catalog
    catalog.start_updates(bridge._prefs_path().parent,enabled)
    window = webview.create_window(
        "Singlow",
        f"http://127.0.0.1:{port}/#desktop",
        js_api=bridge,
        width=1120,
        height=730,
        min_size=(480, 200),
        frameless=True, easy_drag=False,
        background_color="#171c25",
    )
    bridge._attach(window)
    def listen():
        while not stop.wait(.2):
            if kernel.WaitForSingleObject(event,0)==0:
                bridge._reveal()
    listener=threading.Thread(target=listen,daemon=True)
    def ready():
        if listener.ident is None:
            listener.start()
    update_once = threading.Lock()
    def begin_updates():
        if not update_once.acquire(blocking=False):
            return
        threading.Thread(target=_cleanup_legacy_speech, args=(updater.BASE,), daemon=True).start()
        updater.start(enabled)
        if enabled and updater.current:
            threading.Thread(target=install_components,daemon=True).start()
    window.events.loaded += begin_updates
    window.events.shown+=ready
    window.events.closed += bridge._end_watch
    window.events.closed += bridge.cancel
    window.events.closed += bridge.hide_overlay
    try:
        webview.start(
            gui="edgechromium", icon=str(updater.BASE / "singlow.ico")
        )
    finally:
        stop.set()
        if listener.ident is not None:listener.join(1)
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
        message,details=startup_help(error,Path(sys.executable).parent)
        (path / "startup.txt").write_text(error+"\n"+details, encoding="utf8")
        ctypes.windll.user32.MessageBoxW(
            0,
            f"{message}\n\n{path}\\startup.txt",
            "Singlow",
            16,
        )
