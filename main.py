import asyncio
import mimetypes
import re
import ssl
import wave
from io import BytesIO
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from shazamio import Shazam

from reading import captions
from catalog import lookup, annotate, artist_names, artist_search_names, ORIGINALS
from wiki import key, wiki_search

# Windows can have a legacy .js registry association, which blocks ES modules.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
root = Path(__file__).parent
gate = asyncio.Semaphore(2)


class Lyrics(BaseModel):
    lines: list[str] = Field(max_length=1200)
    lang: Literal["ja", "zh", "auto"] = "auto"


@app.post("/api/reading")
def reading(body: Lyrics, display: bool = False):
    if sum(map(len, body.lines)) > 60000 or any(len(s) > 1500 for s in body.lines):
        raise HTTPException(400, "가사가 너무 길어요. 짧게 나눠 주세요.")
    rows = captions(body.lines, body.lang)
    return rows if display else [r["reading"] for r in rows]


@app.get("/api/credit")
def credit(first: str = Query(max_length=180), second: str = Query(max_length=180)):
    # Resolve the order locally. A channel name alone is not evidence of authorship.
    pairs = set()
    for title, artist in ((first, second), (second, first)):
        matches, _ = lookup(title, artist)
        pairs.update((names[0], singers[0]) for names, singers in matches)
    if len(pairs) == 1:
        title, artist = pairs.pop()
        return dict(title=title, artist=artist)
    return None


@app.get("/api/search")
async def search(q: str = Query(min_length=1, max_length=180), artist: str = "", manual: bool = False,
                 expanded: bool = False, artist_only: bool = False):
    if len(artist) > 180:
        raise HTTPException(400, "가수 이름이 너무 길어요.")
    matches, singer = await asyncio.to_thread(lookup, q, artist) if expanded and not artist_only else ([], artist)
    artist_terms = await asyncio.to_thread(artist_search_names, q) if artist_only else artist_names(q)
    try:
        async with httpx.AsyncClient(
            timeout=12, verify=ssl.create_default_context()
        ) as c:
            async def find(params):
                r = await c.get(
                    "https://lrclib.net/api/search", params=params,
                    headers={"User-Agent": "Singlow/1.0 (personal karaoke subtitle viewer)"},
                )
                r.raise_for_status()
                rows = r.json()
                if not isinstance(rows, list):
                    raise ValueError("Invalid search response")
                return rows

            if manual or expanded:
                requests = []
                def add(title, name=""):
                    params = {"track_name": title}
                    if name:
                        params["artist_name"] = name
                    if params not in requests:
                        requests.append(params)

                # Keep all credits for ranking, even when limiting outbound requests.
                for names, singers in matches[:10]:
                    original = ORIGINALS.get(names[0])
                    if original and singers[0] == original["credit"]:
                        add(names[0], original["lead"])
                        add(names[0])
                        add(original["roman"], original["lead"])
                        add(original["roman"])
                    add(names[0], singer or singers[0])
                    if singer and key(singer) != key(singers[0]):
                        add(names[0], singers[0])
                    add(names[0], singer)
                    if len(matches) > 1 and not singer:
                        roman = next((n for n in names[1:] if n.isascii() and n.isalpha()), None)
                        if roman:
                            add(roman)
                    if len(matches) == 1:
                        roman = next((n for n in names[1:] if n.isascii() and n.isalpha()), None)
                        latin = next((s for s in singers if s.isascii()), None)
                        if roman and latin:
                            add(roman, latin)
                        if latin and latin != singers[0]:
                            add(names[0], latin)
                    if not singer and key(names[0]) == key(q) and len(names) > 1:
                        add(names[1])
                if not artist_only:
                    add(q, artist)
                aliases = artist_names(singer)
                if artist:
                    for alias in aliases[:2]:
                        add(q, alias)
                elif expanded and len(artist_terms) > 1:
                    for alias in artist_terms[:2]:
                        if alias != q:
                            requests.append({"q": alias})
                if not artist_only and re.search(r"\d[:：]\d{2}", q):
                    add(re.sub(r"[:：]", " ", q), singer)
                    add(re.sub(r"[:：]", "", q), singer)
                if artist and singer != artist:
                    add(q, singer)
                if not artist:
                    requests.append({"q": q})
                batches = await asyncio.gather(*(find(p) for p in requests), return_exceptions=True)
                # Punctuation and featured artists can prevent a title search from
                # matching. Only keep the requested song from an artist search.
                if len(matches) == 1 or (not matches and singer):
                    names, singers = matches[0] if matches else ((q,), aliases)
                    def same_song(row):
                        if not (row.get("syncedLyrics") or row.get("plainLyrics")):
                            return False
                        candidate = dict(title=row.get("trackName") or "", artist=row.get("artistName") or "")
                        annotate(candidate, [(names, singers)])
                        return candidate.get("creditMatch", False)

                    if not any(same_song(row) for batch in batches if isinstance(batch, list) for row in batch):
                        try:
                            candidates = await find({"q": singers[0]})
                            batches.append([row for row in candidates if same_song(row)])
                        except (ValueError, httpx.HTTPError):
                            pass
                if all(isinstance(batch, Exception) for batch in batches):
                    raise batches[0]
                items = []
                seen = set()
                for batch in batches:
                    if not isinstance(batch, list):
                        continue
                    for row in batch:
                        if row.get("id") is not None:
                            if row["id"] in seen:
                                continue
                            seen.add(row["id"])
                        items.append(row)
            elif artist:
                items = await find({"track_name": q, "artist_name": artist})
            else:
                items = await find({"q": q})
    except (ValueError, httpx.HTTPError) as e:
        print("lyrics:", type(e).__name__, type(e.__cause__).__name__, flush=True)
        raise HTTPException(
            502, "가사 검색에 연결하지 못했어요. 직접 가사를 넣어 주세요."
        )
    tracks = [
        dict(
            title=x["trackName"],
            artist=x["artistName"],
            duration=x.get("duration"),
            text=x.get("syncedLyrics") or x["plainLyrics"],
            synced=bool(x.get("syncedLyrics")),
        )
        for x in items
        if x.get("syncedLyrics") or x.get("plainLyrics")
    ]
    if expanded:
        accepted = {key(a) for a in (aliases or (artist_terms if artist_only or len(artist_terms) > 1 else ()))}
        for track in tracks:
            annotate(track, matches or ([((q,), aliases)] if singer else []))
            if key(track["artist"]) in accepted:
                track["artistMatch"] = True
        if artist_only:
            tracks = [t for t in tracks if t.get("artistMatch") or
                      any(a and a in key(t["artist"]) for a in accepted)]
        return dict(tracks=tracks, references=[
            dict(title=names[0], artist=singers[0]) for names, singers in matches
        ])
    return tracks


class WikiRequest(BaseModel):
    query: str = Field(min_length=1, max_length=600)
    automatic: bool = False


@app.post("/api/wiki")
async def namu(body: WikiRequest):
    try:
        results = await wiki_search(body.query, body.automatic)
        if not results or "alias" not in results[0] or body.automatic:
            return results
        titles = [item["alias"] for item in results]
        candidates = await asyncio.gather(
            *(search(title) for title in titles), return_exceptions=True
        )
        if all(isinstance(rows, Exception) for rows in candidates):
            raise HTTPException(502, "원제를 찾았지만 가사 검색에 연결하지 못했어요.")
        return [
            dict(track, viaWiki=True)
            for title, rows in zip(titles, candidates)
            if isinstance(rows, list)
            for track in rows
            if key(track["title"]) == key(title)
        ]
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status == 403:
            raise HTTPException(403, "나무위키가 앱의 접근을 거부했어요. 가사를 직접 넣을 수 있어요.")
        if status == 429:
            raise HTTPException(429, "나무위키 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.")
        raise HTTPException(502, f"나무위키가 오류를 반환했어요 (HTTP {status}).")
    except (httpx.TimeoutException, TimeoutError):
        raise HTTPException(504, "나무위키 응답 시간이 초과됐어요.")
    except (ValueError, httpx.HTTPError):
        raise HTTPException(
            502, "나무위키 문서를 읽을 수 없어요. 잠시 후 다시 시도해 주세요."
        )


@app.get("/api/youtube")
async def video_info(video_id: str = Query(pattern=r"^[a-zA-Z0-9_-]{11}$")):
    from catalog import video_credit
    song = await asyncio.to_thread(video_credit,video_id)
    if song:
        return dict(title=song[0],artist=song[1],credit=dict(title=song[0],artist=song[1]))
    known = {
        "he2W_4xY5Zo": ("스텔라이브 (StelLive) | Twinkle", "StelLive"),
        "k_iuBjvLtLs": ("Aseri / ”am00:02”", "Aseri"),
    }
    if video_id in known:
        title, artist = known[video_id]
        return dict(title=title, artist=artist)
    # Request only the public title and uploader. Never load video, audio or iframe HTML.
    url = "https://www.youtube.com/watch?v=" + video_id
    try:
        async with httpx.AsyncClient(timeout=6) as client:
            result = await client.get(
                "https://www.youtube.com/oembed", params={"url": url, "format": "json"}
            )
            result.raise_for_status()
            meta = result.json()
            return {"title": meta["title"], "artist": meta.get("author_name", "")}
    except (ValueError, KeyError, TypeError, httpx.HTTPError):
        raise HTTPException(
            502, "유튜브 제목을 읽을 수 없어요. 곡명과 가수로 검색해 주세요."
        )


class Client:
    async def request(self, method, url, **kwargs):
        async with httpx.AsyncClient(
            timeout=12, verify=ssl.create_default_context()
        ) as c:
            r = await c.request(
                method, url, json=kwargs["json"], headers=kwargs["headers"]
            )
            r.raise_for_status()
            return r.json()


@app.post("/api/identify")
async def identify(request: Request):
    # Only accept 16 kHz mono signed 16-bit PCM, never containers or URLs.
    raw = bytearray()
    async for chunk in request.stream():
        if len(chunk) + len(raw) > 320000:
            raise HTTPException(413, "소리 길이를 확인해 주세요.")
        raw.extend(chunk)
    if len(raw) < 160000 or len(raw) % 2:
        raise HTTPException(400, "소리가 너무 짧아요. 다시 시도해 주세요.")
    async with gate:
        return await recognize_pcm(raw)


async def recognize_pcm(raw):
    buf = BytesIO()
    with wave.open(buf, "wb") as w:
        w.setparams((1, 2, 16000, 0, "NONE", ""))
        w.writeframes(raw)
    try:
        result = await asyncio.wait_for(
            Shazam(http_client=Client()).recognize(buf.getvalue()), 16
        )
    except (ValueError, httpx.HTTPError, TimeoutError, RuntimeError):
        raise HTTPException(
            502, "인식 서비스 연결이 불안정해요. 곡명으로 검색해 주세요."
        )
    track = result.get("track")
    if not track:
        raise HTTPException(
            404, "곡을 찾지 못했어요. 검색에서 원곡 제목을 입력해 주세요."
        )
    matches = result.get("matches") or [{}]
    return dict(
        title=track["title"],
        artist=track.get("subtitle", ""),
        offset=matches[0].get("offset", 0),
    )


app.mount("/", StaticFiles(directory=root / "public", html=True), name="app")
