"""Check a simulated interlude across player, DOM, overlay and preferences."""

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
      load_preferences:async()=>({}), save_preferences: async obj=>window.saved=obj,
      capture:async()=>({error:'test'}),
      media:async()=>({title:'Sample Song / Cover',position:6,duration:170}),
      watch_playback:async token=>window.pToken=token,
      watch_vocals:async (token,on,device,waiting)=>{window.vToken=token;window.listening=on;window.rearm=waiting},
      overlay:async state=>window.shown=state,update_overlay:async state=>window.shown=state,
      cancel:async()=>{}
    }}
    window.vocal=(kind,age,token=window.vToken)=>singlowVocal({kind,age,token,sent:Date.now()})
    window.playState=(playing,position)=>singlowPlayback({playing,position,rate:1,lost:false,token:pToken,sent:Date.now()})
    """)
    track = dict(
        title="Sample Song",
        artist="Test",
        duration=170,
        synced=True,
        text="[00:00.00]첫 줄\n[00:07.00]두 번째 줄\n[00:11.00]세 번째 줄\n[00:15.00]마지막 줄",
    )
    page.route("**/api/search?*", lambda route: route.fulfill(json=[track]))
    page.goto(os.getenv("SINGLOW_URL", "http://127.0.0.1:3000/") + "#desktop")
    page.wait_for_function("window.shown && window.listening")
    page.evaluate("window.started=performance.now();playState(true,6);vocal('gap',2.6)")
    page.wait_for_selector("#resumeVerse")
    page.wait_for_timeout(1900)
    assert page.inner_text("#kind") == "간주 대기"
    assert abs(float(page.input_value("#seek")) - 6.49) < 0.02
    assert abs(page.evaluate("window.shown.limit") - 6.49) < 0.02
    assert "두 번째 줄" in page.inner_text("#stage")
    assert "♪ ♪ ♪" in page.locator(".line").first.inner_text()
    page.evaluate(
        "window.pauseAt=6+(performance.now()-started)/1000;playState(false,pauseAt)"
    )
    page.wait_for_function("!window.listening && !window.shown.playing")
    page.evaluate("playState(true,pauseAt)")
    page.wait_for_function("window.listening && window.rearm")
    page.evaluate("vocal('voice',.55)")
    page.wait_for_function("window.shown.limit===null")
    assert abs(page.evaluate("window.shown.position") - 7.55) < 0.05
    assert "두 번째 줄" in page.locator(".line").first.inner_text()
    previous_token = page.evaluate("window.vToken")
    page.evaluate("playState(true,pauseAt+3.6)")
    assert 11 < page.evaluate("window.shown.position") < 11.3
    # A seek retires the previous detector before the next stream starts.
    page.wait_for_function("previous => window.vToken > previous", arg=previous_token)
    page.evaluate("vocal('gap',2.5)")
    page.click("#resumeVerse")
    page.wait_for_function("window.shown.limit===null")
    page.click("#settings")
    page.uncheck("#vocalSync")
    page.wait_for_function("!window.listening && !window.saved.vocalSync")
    page.click("#done")
    page.evaluate("vocal('gap',2.6,window.vToken-1)")
    assert page.evaluate("window.shown.limit===null")
    assert not errors, errors
    print("Interlude, pause/resume, preserved shift, manual release, opt-out PASS")
    # A fresh session with a timed instrumental intro. No repeated artwork or audio.
    track.update(text="[00:08.00]첫 소절\n[00:14.00]다음 소절")
    page.reload()
    page.wait_for_function("window.shown && window.listening")
    page.evaluate("playState(true,6);vocal('intro',2.8)")
    page.wait_for_function("window.shown.limit!==null")
    assert abs(page.evaluate("window.shown.limit") - 7.49) < 0.02
    page.evaluate("vocal('voice',.6)")
    page.wait_for_function("window.shown.limit===null")
    assert abs(page.evaluate("window.shown.position") - 8.6) < 0.08
    page.evaluate("playState(true,34);vocal('intro',2.8)")
    assert page.evaluate("window.shown.limit===null")
    assert not errors, errors
    print("First entrance alignment and mid-song guard PASS")
