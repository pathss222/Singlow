"""No clicks or typing. Simulate a browser changing songs under Windows."""

import os
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path="/usr/bin/chromium", args=["--no-sandbox"]
    )
    page = browser.new_page(viewport={"width": 1120, "height": 730})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""window.mediaData={title:'夜音 - 星空',position:15,duration:315}
    window.pywebview={api:{
        media:async()=>mediaData,
        capture:async()=>window.fail ? {error:'No match'} : new Promise(resolve=>window.finish=resolve),
        cancel:async()=>window.finish?.({error:'cancelled'}),
        load_preferences:async()=>({}),
        overlay:async s=>window.shown=s,update_overlay:async s=>window.shown=s,
        watch_playback:async (id,enabled,title)=>window.following=enabled?title:null
    }}""")
    queries = []

    def answer(route):
        query = parse_qs(urlsplit(route.request.url).query)["q"][0]
        queries.append(query)
        if query == "別の星 Singer":
            route.fulfill(status=502, json={"detail": "temporary failure"})
            return
        titles = {"夜音 星空": "星空", "別の星": "別の星", "세 번째": "세 번째"}
        title = titles.get(query)
        route.fulfill(
            json=[
                dict(
                    title=title,
                    artist="夜音",
                    duration=180,
                    synced=True,
                    text=f"[00:00.00]{title}\n[00:30.00]테스트",
                )
            ]
            if title
            else []
        )

    page.route("**/api/search?*", answer)
    page.goto(os.getenv("SINGLOW_URL", "http://127.0.0.1:3000/") + "#desktop")
    page.wait_for_function(
        "window.shown?.playing && window.following===mediaData.title"
    )
    assert page.evaluate("shown.position>=15 && shown.position<20")
    assert queries == ["夜音 星空"]
    page.evaluate(
        "window.mediaData={title:'別の星 / Cover by A',artist:'Singer',position:null,duration:null}"
    )
    page.wait_for_function(
        "window.following===mediaData.title && window.shown?.lines[0].text==='別の星'",
        timeout=12000,
    )
    assert "시간 추정" in page.inner_text("#kind")
    assert "別の星" in queries
    page.wait_for_timeout(3500)
    assert queries.count("別の星") == 1
    assert float(page.input_value("#seek")) > 3
    page.evaluate(
        "window.fail=true;window.mediaData={title:'세 번째',position:36,duration:180}"
    )
    page.wait_for_function(
        "window.following===mediaData.title && window.shown?.position>=36",
        timeout=10000,
    )
    assert page.inner_text("#title") == "세 번째"
    assert not errors, errors
    print(
        "Automatic unmarked title, pending fingerprint, video switch, no clock, partial lookup failure, single title PASS"
    )
