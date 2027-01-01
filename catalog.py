"""Local bilingual title metadata. Never infer authorship from result order."""
import gzip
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


@lru_cache(maxsize=1)
def index():
    titles = {key("어른"): [(("어른",), artist_names("최예근 밴드"))]}
    for title in ("Twinkle", "트윙클"):
        titles[key(title)] = [(("Twinkle", "트윙클"), artist_names("스텔라이브"))]
    artists = {}
    with gzip.open(Path(__file__).with_name("catalog.json.gz"), "rt", encoding="utf8") as f:
        for title, aliases, artist, credits in json.load(f):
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
    return titles, artists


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
            if original and singers[0] == original["credit"]:
                track["originalMatch"] = True
            break


def title_key(title):
    return key(re.split(r"[(（]|\s+(?:feat\.|ft\.|(?:featuring|feat|ft)\s)", title, flags=re.I)[0])
