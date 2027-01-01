"""Exercise the Windows bridge fallback with local, synthetic search results."""

import os
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path="/usr/bin/chromium", args=["--no-sandbox"]
    )
    page = browser.new_page(viewport={"width": 1120, "height": 730})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""window.pywebview={api:{
      load_preferences: async()=>JSON.parse(localStorage.getItem('prefs')||'{}'),
      save_preferences:async p=>localStorage.setItem('prefs',JSON.stringify(p)),
      media: async()=>{window.readMedia=true;return {position:12.5, duration:180,title:'【歌ってみた】 星空 / 夜音'}},
      capture:async()=>({error:'No audio match'}),
      overlay:async state=>window.shown=state,update_overlay:async state=>window.shown=state,
      cancel:async()=>{}
    }}""")
    queries = []
    roman = dict(
        title="星空",
        artist="夜音",
        duration=177,
        synced=True,
        text="[00:00.00]Kimi to itai yo\n[01:00.00]Kuraku tenurui heya de",
    )
    rows = [roman]

    def respond(route):
        queries.append(parse_qs(urlsplit(route.request.url).query)["q"][0])
        route.fulfill(json=rows)

    page.route("**/api/search?*", respond)
    page.goto(os.getenv("SINGLOW_URL", "http://127.0.0.1:3000/") + "#desktop")
    page.wait_for_function("!!window.shown")
    assert queries == ["星空 夜音"]
    assert page.inner_text("#kind") == "커버 추정 · 가나 변환"
    assert "키미토 이타이요" in page.inner_text("#stage")
    state = page.evaluate("window.shown")
    assert 12.5 <= state["position"] < 20 and state["face"] == 0
    assert state["lines"][1]["reading"] == "쿠라쿠 테누루이 헤야데"
    page.click("#settings")
    assert page.is_checked("#coverLookup")
    page.uncheck("#coverLookup")
    page.click("#done")
    page.wait_for_function("JSON.parse(localStorage.prefs).coverLookup===false")
    page.reload()
    page.wait_for_function(
        "document.querySelector('#notice').innerText==='No audio match'"
    )
    assert not page.evaluate("window.readMedia")
    page.click("#search")
    page.click("#coverSearch")
    page.wait_for_function("document.querySelector('#term').value==='星空 夜音'")
    page.click("#close")
    page.click("#settings")
    page.check("#coverLookup")
    page.click("#done")
    page.wait_for_function("JSON.parse(localStorage.prefs).coverLookup===true")
    rows.append(dict(roman, text="[00:00.00]こんばんは"))
    page.reload()
    page.wait_for_function("!!window.shown")
    assert page.evaluate("window.shown.lines[0].text") == "こんばんは"
    assert not errors, errors
    print(
        "Cover fallback, kana display, overlay, opt-out, manual search, Japanese priority PASS"
    )
