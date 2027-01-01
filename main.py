import asyncio
import mimetypes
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


@app.get("/api/search")
async def search(q: str = Query(min_length=1, max_length=180)):
    try:
        async with httpx.AsyncClient(
            timeout=12, verify=ssl.create_default_context()
        ) as c:
            r = await c.get(
                "https://lrclib.net/api/search",
                params={"q": q},
                headers={
                    "User-Agent": "Singlow/1.0 (personal karaoke subtitle viewer)"
                },
            )
            r.raise_for_status()
            items = r.json()
    except (ValueError, httpx.HTTPError) as e:
        print("lyrics:", type(e).__name__, type(e.__cause__).__name__, flush=True)
        raise HTTPException(
            502, "가사 검색에 연결하지 못했어요. 직접 가사를 넣어 주세요."
        )
    return [
        dict(
            title=x["trackName"],
            artist=x["artistName"],
            duration=x.get("duration"),
            text=x.get("syncedLyrics") or x["plainLyrics"],
            synced=bool(x.get("syncedLyrics")),
        )
        for x in items
        if x.get("syncedLyrics") or x.get("plainLyrics")
    ][:18]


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
