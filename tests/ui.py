import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    page = b.new_page(viewport={"width": 1120, "height": 730})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(
        """window.pywebview={api:{outputs:async()=>['Headphones [Loopback]'],load_preferences:async()=>JSON.parse(localStorage.getItem("prefs")||"{}"),
        save_preferences:async data=>localStorage.setItem("prefs",JSON.stringify(data)),
        overlay:async(state)=>{window.shown=state;window.openings=(window.openings||0)+1},update_overlay:async state=>{window.shown=state},hide_overlay:async()=>{window.shown=null},cancel:async()=>{},capture:async()=>{window.captures=(window.captures||0)+1;return ({title:'Sample',artist:'Test',offset:12,end:Date.now()})}}}"""
    )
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
    page.wait_for_function("window.shown?.playing && window.captures===1")
    assert page.evaluate("window.shown.motion===250 && window.shown.contrast")
    page.screenshot(path="../desk.jpg")
    page.click("#listen")
    page.click("#settings")
    page.uncheck("#autoListen")
    page.click("#done")
    page.wait_for_function("JSON.parse(localStorage.prefs)?.autoListen===false")
    page.reload()
    page.wait_for_timeout(170)
    assert not page.evaluate("window.captures")
    page.click("#larger")
    assert (
        page.evaluate("document.documentElement.style.getPropertyValue('--scale')")
        == "1.05"
    )
    page.click("#smaller")
    assert page.is_disabled("#play") and not page.locator("audio").count()
    assert page.is_visible("#waitingTitle")
    page.click("#search")
    page.fill("#term", "Sample")
    page.click("#query button")
    page.click("#results button")
    page.wait_for_function("!!window.shown && !window.shown.playing")
    page.click("#play")
    page.wait_for_function("document.getElementById('seek').valueAsNumber>0.1")
    page.click("#play")

    def measure(sec):
        return page.evaluate(
            """sec=>{let seek=document.querySelector('#seek');seek.value=sec;seek.dispatchEvent(new Event('input'));let r=[...document.querySelectorAll('.line')].find(l=>l.innerText.includes('星')).getBoundingClientRect();return [r.y+r.height/2,r.height]}""",
            sec,
        )

    coords = [measure(sec) for sec in [4.0, 4.5, 4.62, 4.75, 5.0]]
    print(coords)
    assert (
        coords[0] == coords[1]
        and coords[3] == coords[4]
        and coords[1][0] > coords[2][0] > coords[3][0]
        and coords[1][1] < coords[2][1] < coords[3][1]
    )
    assert page.evaluate("window.openings") == 1
    page.click("#plus")
    assert page.inner_text("#offset") == "+0.5초"
    page.wait_for_function(
        "!window.shown.playing && window.shown.offset===0.5 && window.shown.position===5"
    )
    page.click("#reading")
    page.wait_for_function("window.shown.lines[0].reading===''")
    page.click("#reading")
    page.click("#listen")
    page.select_option("#output", index=1)
    page.click("#pc")
    page.wait_for_selector("#panel", state="hidden")
    assert page.inner_text("#elapsed") == "0:20"
    page.wait_for_function(
        "window.openings===1 && window.shown.playing && window.shown.position>=20"
    )
    page.click("#settings")
    assert page.locator("#automatic").count() == 0
    page.select_option("#tone", "sage")
    page.fill("#strength", "81")
    page.click("#close")
    page.wait_for_function("window.shown?.opacity===0.81")
    assert page.evaluate("window.shown.lines[0].reading") == "콤반와"
    assert page.evaluate("window.shown.colors[1]") == "#bcd1c5"
    assert page.evaluate("window.shown.opacity") == 0.81
    assert 20 <= page.evaluate("window.shown.position") < 23
    page.click("#settings")
    page.fill("#originalColor", "#e6f3c2")
    page.fill("#readingHex", "D8CBAB")
    page.fill("#outlineHex", "#382125")
    page.fill("#weight", "3")
    page.fill("#size", "90")
    page.fill("#readingSize", "145")
    page.fill("#motion", "150")
    page.uncheck("#contrast")
    page.wait_for_function(
        "!window.shown.contrast && window.shown.scale===0.9 && window.shown.readingScale===1.45 && window.shown.motion===150"
    )
    page.check("#shadow")
    page.click("#done")
    page.wait_for_function("JSON.parse(localStorage.prefs)?.shadow===true")
    page.click("#overlay")
    page.wait_for_function("window.shown===null")
    page.reload()
    page.click("#settings")
    assert page.input_value("#readingSize") == "145"
    assert page.input_value("#size") == "90"
    assert page.input_value("#motion") == "150"
    assert not page.is_checked("#contrast")
    assert page.is_checked("#shadow")
    assert page.locator("#automatic").count() == 0
    assert page.input_value("#weight") == "3"
    assert page.input_value("#outlineHex") == "#382125"
    page.click("#done")
    page.click("#listen")
    assert "8초" not in page.inner_text("#panel")
    page.click("#pc")
    page.wait_for_selector("#panel", state="hidden")
    page.wait_for_function("window.shown?.playing")
    page.wait_for_function("window.openings===1")
    state = page.evaluate("window.shown")
    assert state["colors"] == ["#e6f3c2", "#d8cbab"]
    assert state["shadow"] and state["weight"] == 3 and state["outline"] == "#382125"
    page.click("#settings")
    page.click("#resetStyle")
    assert not page.is_checked("#shadow")
    page.click("#done")
    page.click("#listen")
    page.check("#repeat")
    page.click("#pc")
    page.wait_for_selector(".live")
    page.click("#listen")
    page.click("#search")
    page.click("#paste")
    page.fill(
        "#lyrics", "[00:00.00]君と歩いたこの道\n[00:03.00]Hello world\n[00:09.00]안녕"
    )
    page.click("#manual button")
    page.wait_for_selector("#panel", state="hidden")
    assert "키미토" in page.inner_text("#stage")
    page.click("#next")
    assert "헬로 월드" in page.locator(".line").first.inner_text()
    page.click("#list")
    page.locator("#all button").first.click()
    page.click("#settings")
    page.click("#extras summary")
    page.select_option("#lang", "ja")
    page.wait_for_timeout(250)
    page.click("#close")
    page.click("#search")
    page.fill("#term", "Auld Lang Syne")
    page.click("#query button")
    page.wait_for_selector("#results .song", timeout=18000)
    print("Search hits", page.locator("#results .song").count())
    page.goto(os.getenv("SINGLOW_URL", "http://127.0.0.1:3000/"))
    page.wait_for_selector("#waitingTitle")
    assert not page.evaluate("window.captures")
    assert not errors, errors
    print("PASS")
