"""Portable bootstrap. Updates contain application files only, never the runtime."""
import hashlib
import io
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
from zipfile import ZipFile

BASE = Path(__file__).resolve().parent
CACHE = BASE / "singlow-update.bin"
REPO = "pathss222/Singlow"
ASSET = "Singlow-Update-v1.zip"
LIMIT = 12 * 1024 * 1024
FILES = {"VERSION", "catalog.json.gz", "catalog-LICENSE.txt", "desktop.py",
         "main.py", "catalog.py", "overlay.py", "layered.py", "media_session.py",
         "reading.py", "vocals.py", "wiki.py"}
current = ""
status = ""
progress = None


def report(phase, tag="", received=0, total=0):
    global progress
    progress = dict(phase=phase, tag=tag, received=received, total=total)



def version(tag):
    if not re.fullmatch(r"v[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}", tag):
        raise ValueError("Invalid version")
    return tuple(map(int, tag[1:].split(".")))


def unpack(data, target=None):
    with ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        if (len(names) > 150 or len(set(n.lower() for n in names)) != len(names)
                or not FILES.union({"public/index.html", "public/app.js", "public/style.css"}).issubset(names)
                or sum(i.file_size for i in z.infolist()) > LIMIT * 3):
            raise ValueError("Invalid package")
        for name in names:
            if name not in FILES and not re.fullmatch(
                r"public/[a-zA-Z0-9_-]+\.(?:js|css|html|svg|txt|woff2)", name
            ):
                raise ValueError("Unexpected file")
            content = z.read(name)
            if name.endswith(".py"):
                compile(content, name, "exec")
            if target:
                path = target / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(content)
        tag = z.read("VERSION").decode("ascii").strip()
        version(tag)
        return tag


def stage(client, installed, cache):
    response = client.get(f"https://api.github.com/repos/{REPO}/releases/latest")
    response.raise_for_status()
    release = response.json()
    tag = release["tag_name"]
    if release["draft"] or release["prerelease"] or version(tag) <= version(installed):
        return "최신 버전이에요."
    asset = next((a for a in release["assets"] if a["name"] == ASSET), None)
    if not asset:
        return "새 버전은 전체 ZIP을 다시 받아 주세요."
    if not 0 < asset["size"] <= LIMIT:
        raise ValueError("Invalid size")
    url = f"https://github.com/{REPO}/releases/download/{tag}/{ASSET}"
    report("download", tag, 0, asset["size"])
    data = bytearray()
    for _ in range(4):
        with client.stream("GET", url) as r:
            if r.is_redirect:
                url = r.next_request.url
                if url.scheme != "https" or not url.host.endswith(".githubusercontent.com"):
                    raise ValueError("Unexpected redirect")
                continue
            r.raise_for_status()
            for chunk in r.iter_bytes():
                data.extend(chunk)
                if len(data) > asset["size"]:
                    raise ValueError("Excess data")
                report("download", tag, len(data), asset["size"])
            break
    report("verify", tag)
    digest = hashlib.sha256(data)
    if len(data) != asset["size"] or asset["digest"] != "sha256:" + digest.hexdigest():
        raise ValueError("Update integrity check failed")
    if unpack(data) != tag:
        raise ValueError("Wrong release")
    with tempfile.TemporaryDirectory(dir=cache.parent) as folder:
        temp = Path(folder) / "verified"
        temp.write_bytes(digest.digest() + data)
        os.replace(temp, cache)
    report("ready", tag)
    return f"다음 실행 때 {tag} 적용 예정"


def check():
    global status
    try:
        import httpx
        with httpx.Client(timeout=12, trust_env=False, follow_redirects=False) as client:
            status = stage(client, current, CACHE)
            if progress["phase"]=="check":
                report("idle")
    except Exception:
        report("failed" if progress and progress["phase"] in ("download", "verify") else "idle")
        status = "업데이트를 확인하지 못했어요. 다음 실행 때 다시 확인해요."


def start(enabled):
    global status
    if current and enabled:
        report("check")
        status = "업데이트 확인 중"
        threading.Thread(target=check, daemon=True).start()


def activate(cache, folder, base):
    with cache.open("rb") as f:
        digest, data = f.read(32), f.read(LIMIT + 1)
    if len(data) > LIMIT or hashlib.sha256(data).digest() != digest:
        raise ValueError("Damaged cache")
    tag = unpack(data, folder)
    return tag if version(tag) > version(base) else base


def launch(run):
    global current
    try:
        current = (BASE / "VERSION").read_text(encoding="ascii").strip()
        version(current)
    except (OSError, ValueError):
        current = ""
        return run()
    if not CACHE.is_file():
        return run()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        try:
            tag = activate(CACHE, Path(tmp), current)
        except Exception:
            return run()
        if tag == current:
            return run()
        current = tag
        sys.path.insert(0, tmp)
        try:
            import desktop
            desktop.run()
        except Exception:
            # Restart with the bundled application if a patch cannot boot.
            import subprocess
            try:
                if CACHE.is_file() and activate(CACHE, None, "v0.0.0") == tag:
                    CACHE.unlink()
            except Exception:
                pass
            subprocess.Popen([sys.executable, "-B", str(BASE / "desktop.py"), "--base"])
