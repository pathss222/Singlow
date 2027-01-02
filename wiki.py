"""Find a song's text on NamuWiki. Never load embeds, scripts, or arbitrary URLs."""

import asyncio
import re
import unicodedata
from html.parser import HTMLParser
from urllib.parse import quote, unquote, urlsplit

import httpx

ORIGIN = "https://namu.wiki"
HEADERS = {"User-Agent": "Singlow/1.1 (https://github.com/pathss222/Singlow)"}
HEADINGS = set("h1 h2 h3 h4 h5 h6".split())
IGNORE = {"script", "style", "svg", "iframe", "rt", "rp", "sup", "noscript"}
JP = re.compile(r"[ぁ-ヿ一-龯]")
KO = re.compile(r"[가-힣]")


def key(s):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", s).casefold())


def valid_page(name):
    return (
        0 < len(name) <= 150
        and not re.search(r"[\\?#\x00-\x1f]", name)
        and ":" not in re.sub(r"(?<=\d):(?=\d{2}(?!\d))", "", name)
        and all(p not in {"", ".", ".."} for p in name.split("/"))
    )


def page_name(url):
    parsed = urlsplit(url)
    if parsed.netloc not in ("", "namu.wiki") or not parsed.path.startswith("/w/"):
        return ""
    name = unquote(parsed.path[3:]).strip()
    return name if valid_page(name) else ""


class WikiPage(HTMLParser):
    """Only accept lyric tables or explicitly labelled expandable lyric blocks."""

    def __init__(self):
        super().__init__()
        self.article = False
        self.skip = []
        self.heading = None
        self.summary = None
        self.section = False
        self.cell = None
        self.fold = None
        self.title = ""
        self.pages = []
        self.heading_links = []
        self.aliases = []
        self.categories = []
        self.blocks = []

    def handle_starttag(self, tag, attrs):
        if tag == "article":
            self.article = True
        if not self.article:
            return
        if tag in IGNORE:
            self.skip.append(tag)
        if self.skip:
            return
        if tag in HEADINGS:
            self.heading = []
            self.heading_links = []
            self.section = False
            self.cell = self.fold = None
        elif tag == "a":
            url = dict(attrs).get("href") or ""
            if url.startswith("/w/"):
                target = unquote(url[3:])
                if target.startswith("분류:"):
                    self.categories.append(target[3:])
                elif self.heading is not None and (title := page_name(url)):
                    self.pages.append(title)
                    self.heading_links.append(title)
        elif tag == "summary":
            self.summary = []
        elif tag == "td" and self.section:
            self.cell = []
        elif tag == "br":
            self.handle_data("\n")

    def handle_data(self, s):
        if not self.article or self.skip:
            return
        for dest in (self.heading, self.summary, self.fold, self.cell):
            if dest is not None:
                dest.append(s)
                break

    def handle_endtag(self, tag):
        if not self.article:
            return
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
            return
        if tag == "article":
            self.article = False
        elif tag in HEADINGS and self.heading is not None:
            name = re.sub(r"\[(?:편집|\d+)\]", "", "".join(self.heading)).strip()
            if tag == "h1":
                self.title = name
            elif self.heading_links and re.search(
                r"의\s*(?:음악|노래|악곡|싱글|곡)\s+", name
            ):
                # Disambiguation headings can name several originals. Only
                # suggest linked titles to the listener, never auto-select one.
                target = self.heading_links[-1]
                original = re.sub(r"\([^()]*\)$", "", target).strip()
                if key(name).endswith(key(original)) and key(original) != key(
                    self.title
                ):
                    self.aliases.append(original)
            self.section = key(re.sub(r"^[\d. ]+", "", name)) in {
                "가사",
                "가사및해석",
                "lyrics",
            }
            self.heading = None
        elif tag == "summary" and self.summary is not None:
            if key("".join(self.summary)) in {
                "가사보기",
                "가사",
                "가사펼치기접기",
                "lyrics",
            }:
                self.fold = []
            self.summary = None
        elif tag == "details" and self.fold is not None:
            self.blocks.append("".join(self.fold))
            self.fold = None
        elif tag == "td" and self.cell is not None:
            self.blocks.append("".join(self.cell))
            self.cell = None


def lyrics(block):
    rows = []
    for raw in block.splitlines():
        line = " ".join(re.sub(r"\[\d+\]|\u200b", "", raw).split())
        if line and not re.fullmatch(r"\[.*\]", line):
            rows.append(line)
    if not (
        4 <= len(rows) <= 1200 and max(map(len, rows)) <= 350 and len(block) <= 60000
    ):
        return None
    # A common format is original / Hangul pronunciation / translation.
    # Leave pronunciation to the existing reading engine. Never display translations as cues.
    japanese = sum(bool(JP.search(line)) for line in rows)
    korean = sum(bool(KO.search(line)) for line in rows)
    if japanese >= 2 and korean >= japanese:
        originals = [line for line in rows if not KO.search(line)]
        if len(originals) < 3 or len(originals) * 5 > len(rows) * 3:
            return None
        rows = originals
    return "\n".join(rows)


def match_artist(page, query):
    title = page.title
    base = re.sub(r"\([^()]*\)$", "", title).strip()
    q, t = key(query), key(base)
    if not t or not (q.startswith(t) or q.endswith(t)):
        return None
    rest = q[len(t) :] if q.startswith(t) else q[: -len(t)]
    if not rest:
        return None
    for cat in page.categories:
        artist = re.split(r"의 노래$|의 음반$|/", cat)[0]
        if key(artist) == rest and re.search(
            r"의 (?:노래|음반)$|/(?:노래|음반|싱글|수록곡|악곡)", cat
        ):
            return artist
    return None


async def fetch(client, path, params=None):
    async with client.stream("GET", path, params=params) as response:
        if response.status_code == 404:
            return None
        response.raise_for_status()
        if "text/html" not in response.headers.get("content-type", ""):
            raise ValueError("unexpected response")
        buf = bytearray()
        async for chunk in response.aiter_bytes():
            buf.extend(chunk)
            if len(buf) > 4_000_000:
                raise ValueError("oversized page")
    page = WikiPage()
    await asyncio.to_thread(page.feed, buf.decode("utf8"))
    if not page.title:
        raise ValueError("unknown markup")
    return page


def from_page(page, path, artist=None):
    for block in page.blocks:
        if text := lyrics(block):
            return dict(
                title=page.title,
                artist=artist or "가수 정보 없음",
                text=text,
                synced=False,
                source=ORIGIN + path,
            )


async def lookup(client, query, auto=False):
    query = query.strip()
    direct = query.startswith(ORIGIN + "/w/")
    if direct:
        name = page_name(query)
        if auto or not name:
            return []
        names = [name]
    else:
        if not key(query) or re.search(r"://|www\.|@|[\x00-\x1f]", query):
            return []
        if not auto and len(query) <= 45 and valid_page(query) and " " not in query:
            path = "/w/" + quote(query, safe="/")
            page = await fetch(client, path)
            if page and key(page.title) == key(query):
                if page.aliases:
                    return [{"alias": title} for title in dict.fromkeys(page.aliases)][
                        :3
                    ]
                if match := from_page(page, path):
                    return [match]
        results = await fetch(client, "/Search", {"q": query})
        if not results:
            return []
        q = key(query)
        names = []
        for name in results.pages:
            t = key(re.sub(r"\([^()]*\)$", "", name))
            if t and (q.startswith(t) or q.endswith(t)) and name not in names:
                names.append(name)
        names.sort(key=lambda n: key(n) != q)
        if len(names) > 2 and auto:
            return []
    matches = []
    for name in names[:2]:
        path = "/w/" + quote(name, safe="/")
        page = await fetch(client, path)
        if not page or key(page.title) != key(name):
            continue
        artist = match_artist(page, query)
        if auto and not artist and len(names) == 1 and key(name) == key(query):
            # A title alone is usable only for a unique, exact song page.
            artists = {cat.removesuffix("의 노래").strip() for cat in page.categories
                       if cat.endswith("의 노래")}
            if len(artists) == 1:
                artist = artists.pop()
        if not direct and not artist and (auto or key(name) != key(query)):
            continue
        if direct and page.aliases:
            return [{"alias": title} for title in dict.fromkeys(page.aliases)][:3]
        if match := from_page(page, path, artist):
            matches.append(match)
            if artist and all(key(k) in {key(name), key(artist)} for k in names):
                break
    return matches if not auto or len(matches) == 1 else []


async def wiki_search(query, auto=False):
    async with (
        asyncio.timeout(12),
        httpx.AsyncClient(
            base_url=ORIGIN, headers=HEADERS, timeout=6, follow_redirects=False
        ) as client,
    ):
        return await lookup(client, query, auto)
