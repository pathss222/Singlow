"""External playback and transparent captions, using a local bridge double."""

import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path="/usr/bin/chromium", args=["--no-sandbox"]
    )
    page = browser.new_page(viewport={"width": 1120, "height": 730})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""window.pywebview={api:{
    load_preferences:async()=>({}),
    capture:async()=>({title:'Sample',artist:'Test',offset:12,end:Date.now()}),
    watch_playback:async (token,enabled)=>{window.active=enabled; window.token=token},
    overlay:async state=>window.shown=state,update_overlay:async state=>window.shown=state,
    hide_overlay:async()=>window.shown=null,cancel:async()=>{}
    }}
    window.pushClock = (playing,position,rate=1,token=window.token)=>window.singlowPlayback({
      token,playing,position,rate,sent:Date.now(),lost:false
    })""")
    page.route(
        "**/api/search?q=Sample*",
        lambda route: route.fulfill(
            json=[
                dict(
                    title="Sample",
                    artist="Test",
                    duration=50,
                    synced=True,
                    text="[00:00.00]こんばんは\n[00:05.00]星\n[00:25.00]空",
                )
            ]
        ),
    )
    page.goto(os.getenv("SINGLOW_URL", "http://127.0.0.1:3000/") + "#desktop")
    page.wait_for_function("window.active && window.shown?.playing")
    page.evaluate("pushClock(true,30)")
    page.click("#plus")
    page.evaluate("pushClock(false,31)")
    page.wait_for_function("!window.shown.playing")
    paused = page.evaluate("window.shown.position")
    assert 20.9 <= paused < 23 and page.evaluate("window.shown.offset") == 0.5
    page.wait_for_timeout(1300)
    assert abs(float(page.input_value("#seek")) - paused) < 0.02
    assert "재생 대기" in page.inner_text("#kind")
    page.evaluate("pushClock(false,42)")
    assert abs(page.evaluate("window.shown.position") - paused - 11) < 0.01
    page.click("#overlay")
    page.click("#overlay")
    page.wait_for_function("window.shown && !window.shown.playing")
    page.evaluate("pushClock(true,42,1.5)")
    page.wait_for_function("window.shown.playing && window.shown.rate===1.5")
    page.wait_for_timeout(550)
    assert float(page.input_value("#seek")) > paused + 11.4
    page.evaluate("pushClock(false,0,1,window.token-1)")
    assert page.evaluate("window.shown.playing")
    page.click("#play")
    page.wait_for_function("!window.shown.playing")
    page.evaluate("pushClock(false,45);pushClock(true,45)")
    assert not page.evaluate("window.shown.playing")
    assert not errors, errors
    print(
        "External pause, frozen seek, video offset, overlay reopen, resume, rate, stale event and manual hold PASS"
    )
