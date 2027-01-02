"""Local bilingual title metadata. Never infer authorship from result order."""
import gzip
import hashlib
import io
import os
import tempfile
import threading
import json
import re
from functools import lru_cache
from pathlib import Path

from wiki import key

ARTIST_NAMES = (
    ("스텔라이브", "StelLive", "Stel Live"),
    ("Christopher", "크리스토퍼"),
    ("Aseri", "아세리"),
    ("BTS", "방탄소년단", "방탄", "防弾少年団", "Bangtan Boys", "비티에스"),
    ("최예근 밴드", "최예근", "Choi Ye Geun Band", "Choi Ye Geun"),
    ("IU", "아이유"), ("BLACKPINK", "블랙핑크", "블핑"),
    ("SEVENTEEN", "세븐틴", "셉틴"), ("aespa", "에스파"),
    ("NewJeans", "뉴진스"), ("LE SSERAFIM", "르세라핌"),
)
_aliases = {key(name): group for group in ARTIST_NAMES for name in group}


def artist_names(name):
    return _aliases.get(key(name), (name,) if name else ())


def artist_search_names(name):
    names = artist_names(name)
    if len(names) > 1 or not name:
        return names
    try:
        _, artists = index()
    except (OSError, ValueError):
        return names
    k = key(name)
    candidates = artists.get(k, set())
    if not candidates and len(k) >= 2 and not k.isascii():
        candidates = {a for alias, values in artists.items() if alias.startswith(k) for a in values}
    if len(candidates) == 1:
        return tuple(dict.fromkeys((next(iter(candidates)), name)))
    return names

# Alternate spellings specific to this recording, not global artist aliases.
ORIGINALS = {
    "打上花火": dict(
        credit="DAOKO X 米津玄師", lead="DAOKO", roman="Uchiage Hanabi",
        titles=("타상연화", "우치아게 하나비"),
        artists=("DAOKO × 요네즈 켄시", "DAOKO X 요네즈 켄시",
                 "DAOKO × 米津玄師", "DAOKO X Kenshi Yonezu", "DAOKO & Kenshi Yonezu",
                 "Kenshi Yonezu & DAOKO", "米津玄師 × DAOKO"),
    ),
}


BUNDLED = Path(__file__).with_name("catalog.json.gz")
MAX_BYTES = 4 * 1024 * 1024
MAX_TEXT = 12 * 1024 * 1024
_active = None
_status = ""
_refresh_lock = threading.Lock()


def _decode(data):
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("Invalid catalog size")
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
        raw = f.read(MAX_TEXT+1)
    if len(raw)>MAX_TEXT:
        raise ValueError("Catalog too large")
    rows = json.loads(raw.decode("utf8"))
    def label(x):
        return isinstance(x,str) and 0<len(x)<=180 and "\n" not in x and "\r" not in x
    if not isinstance(rows,list) or not 1<=len(rows)<=100000:
        raise ValueError("Invalid catalog")
    for row in rows:
        if not (isinstance(row,list) and len(row)==4 and label(row[0]) and row[0].strip() and label(row[2]) and row[2].strip()
                and all(isinstance(v,list) and len(v)<=32 and all(map(label,v)) for v in (row[1],row[3]))):
            raise ValueError("Invalid song")
    return rows


def _build(rows):
    titles = {key("어른"): [(("어른",), artist_names("최예근 밴드"))]}
    for title in ("Twinkle", "트윙클"):
        titles[key(title)] = [(("Twinkle", "트윙클"), artist_names("스텔라이브"))]
    artists = {}
    videos = {}
    for title, aliases, artist, credits in rows:
        for alias in aliases:
            if re.fullmatch(r"yt:[a-zA-Z0-9_-]{11}",alias):
                videos[alias[3:]]=(title,artist)
        aliases=[a for a in aliases if a.strip() and not a.startswith("yt:")]
        if title == "プロローグ" and key(artist) == "uru":
            aliases = ["Prologue", *aliases]
            credits = [*credits, "우로"]
        names = tuple(dict.fromkeys((title, *aliases)))
        singers = tuple(dict.fromkeys((artist, *credits, *artist_names(artist))))
        if key(title) == "getcha" and key(artist) == "giga":
            singers += ("Giga & KIRA", "Giga, KIRA", "Giga × KIRA", "KIRA & Giga")
        if title in ORIGINALS:
            original = ORIGINALS[title]
            names += (*original["titles"], original["roman"])
            if artist == original["credit"]:
                # A solo recording and the duet have separate credits.
                singers = (artist, original["lead"], *original["artists"])
        for alias in names:
            if k := key(alias):
                titles.setdefault(k, []).append((names, singers))
        for alias in (artist, *credits):
            if k := key(alias):
                artists.setdefault(k, set()).add(artist)
    return (titles,artists), videos, len(rows)


def _blob(data):
    return hashlib.sha1(b"blob %d\0" % len(data)+data).hexdigest()


@lru_cache(maxsize=1)
def _initial():
    data=BUNDLED.read_bytes()
    return _blob(data), _build(_decode(data))


def _current():
    return _active or _initial()


def index():
    return _current()[1][0]


def video_credit(video_id):
    return _current()[1][1].get(video_id)


def status():
    return _status


def _restore(cache):
    global _active
    if not cache.is_file() or cache.stat().st_size>MAX_BYTES+40:
        return
    raw=cache.read_bytes()
    data=raw[40:]
    digest=_blob(data)
    if digest.encode()!=raw[:40]:
        return
    _active=(digest,_build(_decode(data)))


progress = None

def _report(phase, received=0, total=0):
    global progress
    progress = dict(phase=phase, received=received, total=total)


def _refresh(client,cache):
    global _active
    from updater import REPO
    api=f"https://api.github.com/repos/{REPO}/git"
    tree=client.get(api+"/trees/main").raise_for_status().json()["tree"]
    item=next(x for x in tree if x["path"]=="catalog.json.gz" and x["type"]=="blob")
    digest=item["sha"]
    if not re.fullmatch("[0-9a-f]{40}",digest) or not 0<item["size"]<=MAX_BYTES:
        raise ValueError("Invalid catalog entry")
    if digest==_current()[0]:
        return False
    bundled=BUNDLED.read_bytes()
    if digest==_blob(bundled):
        cache.unlink(missing_ok=True)
        _active=None
        return True
    _report("download",0,item["size"])
    data=bytearray()
    with client.stream("GET",api+"/blobs/"+digest,headers={"Accept":"application/vnd.github.raw+json"}) as r:
        r.raise_for_status()
        for chunk in r.iter_bytes():
            if len(data)+len(chunk)>item["size"]:
                raise ValueError("Catalog overflow")
            data.extend(chunk)
            _report("download",len(data),item["size"])
    _report("verify")
    if len(data)!=item["size"] or _blob(data)!=digest:
        raise ValueError("Incomplete catalog")
    rows=_decode(data)
    if len(rows)<len(_decode(bundled))//2:
        raise ValueError("Incomplete song list")
    built=_build(rows)
    cache.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache.parent) as folder:
        path=Path(folder)/"catalog"
        path.write_bytes(digest.encode()+data)
        os.replace(path,cache)
    _active=(digest,built)
    _initial.cache_clear()
    return True


def start_updates(folder,enabled):
    global _status
    cache=folder/"songs-v1.cache"
    try:
        _restore(cache)
    except Exception:
        pass
    if not enabled:
        _status="저장된 곡 정보 사용 중"
        return

    _report("check")
    def check():
        global _status
        import httpx
        with _refresh_lock:
            _status="곡 정보 확인 중"
            try:
                with httpx.Client(timeout=12,trust_env=False) as client:
                    changed=_refresh(client,cache)
                _report("ready" if changed else "idle")
                message="곡 정보 갱신 완료" if changed else "최신 곡 정보"
                _status=f"{message} · {_current()[1][2]:,}곡"
            except Exception:
                _report("failed" if progress["phase"]!="check" else "idle")
                _status="곡 정보 확인 실패 · 기존 목록 사용 중"

    threading.Thread(target=check,daemon=True,name="Singlow catalog").start()


def lookup(title, artist):
    try:
        titles, artists = index()
    except (OSError, ValueError):
        return [], artist
    aliases = artist_search_names(artist)
    candidates = set().union(*(artists.get(key(a), set()) for a in aliases))
    singer = aliases[0] if len(aliases) > 1 else next(iter(candidates)) if len(candidates) == 1 else artist
    matches = []
    for names, singers in titles.get(key(title), ()):
        if artist and not any(key(x) in {key(artist), key(singer)} for x in singers):
            continue
        if (names, singers) not in matches:
            matches.append((names, singers))
    return matches, singer


def annotate(track, matches):
    title = title_key(track["title"])
    artist = key(re.split(r"\s+feat\.?|[(（]|, ", track["artist"], flags=re.I)[0])
    for names, singers in matches:
        if not any(title == title_key(n) for n in names):
            continue
        track["titleMatch"] = True
        original = ORIGINALS.get(names[0])
        artists = {key(n) for n in singers}
        if artist and (artist in artists or key(track["artist"]) in artists):
            track["creditMatch"] = True
            track["titleAliases"] = names
            track["artistAliases"] = singers
            if original and singers[0] == original["credit"]:
                track["originalMatch"] = True
            break


def title_key(title):
    return key(re.split(r"[(（]|\s+(?:feat\.|ft\.|(?:featuring|feat|ft)\s)", title, flags=re.I)[0])
