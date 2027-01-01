import {
  prefs,
  preferencesReady,
  resizeCaptions,
  styleControls,
  shadeControl,
  bindPreferences,
} from './preferences.js'
import { parse, position } from './lyrics.js'
import { pickSong, pickCover, coverParts, mediaQuery, isJapanese } from './tracks.js'
import { nextPhrase, introCue, additionalTime } from './interlude.js'
import { sample } from './capture.js'

const $ = (id) => document.getElementById(id)
const icon = (name) => `<svg aria-hidden="true"><use href="icons.svg#${name}"/></svg>`
document.querySelectorAll('[data-icon]').forEach((n) => (n.outerHTML = icon(n.dataset.icon)))
const desktop = location.hash === '#desktop'
const panel = $('panel'),
  stage = $('stage'),
  root = document.documentElement
let selectedOutput = ''
let overlayActive = false,
  refreshTimer,
  playbackRevision = 0
let watchToken = Date.now(),
  watching = false,
  mediaState = null,
  manualHold = false,
  mediaShift = null,
  rate = 1
let restartTimer,
  vocalToken = Date.now(),
  vocalActive = false,
  vocalFailed = false,
  hold = null,
  corrected = false,
  waiting = false
let song = { lines: [], duration: 0 },
  playing = false,
  base = 0,
  anchor = 0,
  offset = 0,
  lang = 'auto'
let current = -1,
  nodes = [],
  noticeTimer,
  request,
  dirty = true
const clamp = (n, a, b) => Math.min(b, Math.max(a, n))
const format = (n) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0')
function notice(msg) {
  $('notice').textContent = msg
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => ($('notice').textContent = ''), 3600)
}
function open(heading, html) {
  request?.abort()
  request = new AbortController()
  $('heading').textContent = heading
  $('content').innerHTML = html
  if (!panel.open) panel.showModal()
  panel.scrollTop = 0
  return request.signal
}
function close() {
  request?.abort()
  panel.close()
}
$('close').onclick = close
panel.oncancel = () => request?.abort()
panel.onclick = (e) => {
  if (e.target === panel && !panel.matches(':hover')) close()
}
async function api(path, options = {}) {
  let r
  try {
    r = await fetch('/api/' + path, options)
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw Error(
      desktop
        ? 'PC의 자막 서비스 연결이 끊겼어요. Singlow를 다시 열어 주세요.'
        : '네트워크 연결을 확인하고 다시 시도해 주세요.',
    )
  }
  if (!r.headers.get('content-type')?.includes('json'))
    throw Error('연결 오류 (' + r.status + '). 새로고침하거나 윈도우 앱에서 시도해 주세요.')
  const data = await r.json()
  if (!r.ok) throw Error(typeof data.detail === 'string' ? data.detail : '입력한 내용을 확인해 주세요.')
  return data
}
async function readings(lines, language, signal) {
  return api('reading?display=true', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lines: lines.map((l) => l.raw ?? l.text), lang: language }),
  })
}
function setReadings(lines, sounds) {
  lines.forEach((line, i) => {
    line.raw ??= line.text
    const row = sounds[i]
    line.text = row.text ?? line.raw
    line.reading = row.reading ?? row
    line.romanized = !!row.romanized
  })
}
function updateKind() {
  if (!song.lines.length) return
  $('resumeVerse').hidden = !waiting || !playing
  if (waiting && playing) {
    $('kind').textContent = hold?.intro ? '첫 소절 대기' : '간주 대기'
    return
  }
  const converted = song.lines.some((l) => l.romanized)
  $('kind').textContent = [
    song.coverId ? '커버 추정' : song.synced ? '싱크 가사' : '예상 시간',
    song.coverId && (song.estimated || !song.synced) ? '시간 추정' : '',
    converted ? '가나 변환' : '',
    mediaState && !mediaState.playing ? '재생 대기' : vocalActive ? '자동 싱크' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function runningClock() {
  return base + (playing ? ((performance.now() - anchor) * rate) / 1000 : 0)
}
function clock() {
  return hold ? Math.min(runningClock(), hold.limit) : runningClock()
}
function watchVocals(restart = false) {
  if (!desktop || !song || !window.pywebview?.api?.watch_vocals) return
  const enabled = prefs.vocalSync && playing && song.synced && !vocalFailed
  if (enabled === vocalActive && !(restart && enabled)) return
  const debounce = restart && enabled && vocalActive
  vocalActive = enabled
  clearTimeout(restartTimer)
  const token = ++vocalToken
  const start = () => {
    window.pywebview.api.watch_vocals(token, enabled, selectedOutput, !!hold).catch(() => {
      if (enabled) window.singlowVocal({ token, kind: 'unavailable' })
    })
  }
  // Dragging the seek bar should not open a new audio stream at each pixel.
  if (debounce) restartTimer = setTimeout(start, 220)
  else start()
}
function clearHold() {
  hold = null
  waiting = false
  dirty = true
  updateKind()
}
function resumeVerse(age = null) {
  if (!hold) return
  const now = runningClock()
  const delay = additionalTime(hold, now, age ?? 0, age !== null)
  if (delay !== 0) {
    base = now - delay
    anchor = performance.now()
    if (mediaShift !== null) mediaShift -= delay
    else if (song.coverId) mediaShift = -delay
    corrected = true
    playbackRevision++
  }
  clearHold()
  draw()
  if (overlayActive) sendCaptions()
}
$('resumeVerse').onclick = () => {
  if (!hold || !playing) return
  // A manual release can also occur just before the scheduled cue.
  const target = hold.cue
  resumeVerse()
  if (clock() < target) seek(target)
  watchVocals(true)
}
window.singlowVocal = (event) => {
  if (event.token !== vocalToken || !vocalActive || !playing) return
  if (event.kind === 'unavailable') {
    vocalFailed = true
    vocalActive = false
    updateKind()
    resumeVerse()
    notice('보컬 감지를 사용할 수 없어 기본 싱크로 재생해요.')
    return
  }
  const age = (event.age + Math.max(0, Date.now() - event.sent) / 1000) * rate
  if ((event.kind === 'gap' || event.kind === 'intro') && !hold) {
    const cue = event.kind === 'intro' ? introCue : nextPhrase
    hold = cue(song.lines, runningClock(), age, offset)
    if (hold) {
      playbackRevision++
      draw()
      if (overlayActive) sendCaptions()
    }
  } else if (event.kind === 'voice') resumeVerse(age)
}

function watchPlayback(enabled) {
  if (!desktop || !window.pywebview?.api?.watch_playback) return
  if (!enabled && !watching) return
  watching = enabled
  window.pywebview.api.watch_playback(++watchToken, enabled, song.coverId || null).catch(() => {})
}

function mediaTime(state) {
  if (!Number.isFinite(state?.position)) return null
  const elapsed = state.playing ? Math.max(0, Date.now() - state.sent) / 1000 : 0
  return state.position + state.rate * elapsed
}

// The native monitor pushes transitions even when WebView timers are throttled.
window.singlowPlayback = (state) => {
  if (!watching || state.token !== watchToken) return
  const pos = mediaTime(state)
  const currentTime = runningClock()
  if (pos !== null && mediaShift === null) {
    // Preserve the fingerprint alignment if a video has a pre-roll or an intro.
    mediaShift = song.coverId || !state.playing ? 0 : currentTime - pos
    song.estimated = false
  }
  const jumped = mediaState && pos !== null && Math.abs(pos + mediaShift - currentTime) > 1.25
  mediaState = state
  updateKind()
  if (manualHold) return
  if (jumped || state.lost) clearHold()
  base = clamp(pos === null ? currentTime : pos + mediaShift, 0, hold ? Infinity : song.duration)
  rate = state.rate
  anchor = performance.now()
  setPlaying(state.playing && (!!hold || base < song.duration))
  if (jumped) watchVocals(true)
  draw()
  // Send the frozen frame now, without waiting for a background JS timer.
  if (overlayActive) sendCaptions()
}

function setPlaying(on) {
  playbackRevision++
  playing = on
  scheduleDraw()
  watchVocals()
  if (song) updateKind()
  refreshCaptions()
  $('play').innerHTML = icon(on ? 'pause' : 'play')
  $('play').classList.toggle('playing', on)
  $('play').title = on ? '일시 정지' : '재생'
  $('play').setAttribute('aria-label', $('play').title)
}
function pause() {
  base = runningClock()
  setPlaying(false)
}
function play() {
  manualHold = false
  if (mediaState && !mediaState.playing && !mediaState.lost) {
    notice('재생 중인 앱에서 음악을 다시 틀면 자막도 이어져요.')
    return
  }
  if (!watching) watchPlayback(true)
  if (clock() >= song.duration - 0.02) seek(0)
  anchor = performance.now()
  setPlaying(true)
}
function seek(value) {
  if (hold) clearHold()
  if (playing) watchVocals(true)
  base = clamp(value, 0, song.duration)
  const pos = mediaTime(mediaState)
  if (pos !== null) mediaShift = base - pos
  anchor = performance.now()
  refreshCaptions()
  draw()
}
function sync(value) {
  const old = offset
  offset = clamp(value, -60, 60)
  refreshCaptions()
  if (hold) {
    hold.cue += old - offset
    hold.limit = Math.max(0, hold.limit + old - offset)
  }
  $('offset').textContent = (offset > 0 ? '+' : '') + offset.toFixed(1) + '초'
  draw()
}
function jump(i) {
  seek(song.lines[clamp(i, 0, song.lines.length - 1)].time - offset + 0.001)
}
$('play').onclick = () => {
  if (playing) {
    manualHold = true
    return pause()
  }
  play()
  if (desktop) showOverlay()
}
$('smaller').onclick = () => resizeCaptions(-5)
$('larger').onclick = () => resizeCaptions(5)
$('prev').onclick = () => jump(current - 1)
$('next').onclick = () => jump(current + 1)
$('minus').onclick = () => sync(offset - 0.5)
$('plus').onclick = () => sync(offset + 0.5)
$('offset').onclick = () => sync(0)
$('seek').oninput = (e) => seek(+e.target.value)
$('reading').onchange = () => {
  stage.classList.toggle('no-reading', !$('reading').checked)
  refreshCaptions()
  dirty = true
  draw()
}
function makeLine(l) {
  const el = document.createElement('div')
  el.className = 'line'
  el.innerHTML = '<div class="original"></div><div class="hangul"></div>'
  el.firstChild.textContent = l.text
  el.firstChild.lang = song.japanese ? 'ja' : 'ko'
  el.lastChild.textContent = l.reading
  return el
}
// Interpolate from the actual playback clock. A seek or pause is frame-accurate.
function layout(index) {
  const shown = song.lines.slice(index, index + 3)
  if (waiting) shown[0] = { text: '♪ ♪ ♪', reading: '' }
  nodes = shown.map(makeLine)
  stage.replaceChildren(...nodes)
  let h = stage.clientHeight
  for (let node of nodes) {
    const box = node.getBoundingClientRect()
    node.fit = Math.min(
      1,
      Math.min(h * 0.415, innerWidth < 601 ? 146 : 210) / box.height,
      box.width / node.scrollWidth,
    )
  }
  dirty = false
}
let frame, tick, previousProgress
function scheduleDraw(delay = 0) {
  if (frame) return
  clearTimeout(tick)
  const request = () => {
    frame = requestAnimationFrame(() => {
      frame = null
      draw()
    })
  }
  if (delay) tick = setTimeout(request, delay)
  else request()
}
function invalidate() {
  dirty = true
  scheduleDraw()
}
function draw() {
  if (!song.lines.length) {
    dirty = false
    return
  }
  const time = clamp(clock(), 0, song.duration)
  const atBreak = !!hold && time >= hold.limit
  if (atBreak !== waiting) {
    waiting = atBreak
    dirty = true
    updateKind()
  }
  if (playing && time >= song.duration) {
    pause()
    base = song.duration
  }
  const { index, progress: p } = position(song.lines, time + offset, prefs.motion)
  const layoutChanged = index !== current || dirty
  if (layoutChanged) {
    current = index
    layout(index)
  }
  if (layoutChanged || previousProgress !== p) {
    previousProgress = p
    const h = stage.clientHeight
    const top = h * 0.395,
      bottom = top + Math.min(h * 0.395, innerWidth < 601 ? 137 : 192)
    const size = innerWidth < 601 ? 0.72 : 0.6
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const y = [
        top - (bottom - top) * p * 0.64,
        bottom - (bottom - top) * p,
        bottom + (bottom - top) * 0.26 * (1 - p),
      ][i]
      const z = [1 - 0.3 * p, size + (1 - size) * p, size][i]
      node.style.transform = `translateY(calc(${y}px - 50%)) scale(${node.fit * z})`
      node.style.opacity =
        prefs.opacity * [Math.max(0, 1 - 1.3 * p), 0.62 + 0.38 * p, 0.62 * Math.max(0, 2 * p - 1)][i]
    }
  }
  if ($('elapsed').textContent !== format(time)) $('elapsed').textContent = format(time)
  $('seek').value = time
  $('seek').style.setProperty('--pct', (time / song.duration) * 100 + '%')
  // Only animate while moving a line. Paused or held lyrics need no polling.
  if (!playing || atBreak) return
  const next = song.lines[index + 1]?.time ?? Infinity
  const untilMove = next - time - offset - Math.min(0.5, next - song.lines[index].time)
  scheduleDraw(p === 1 || untilMove > 0.16 * rate ? 100 : 0)
}
new ResizeObserver(invalidate).observe(stage)
document.fonts.ready.then(invalidate)
function load(track, at = 0, autoplay = false) {
  setPlaying(false)
  song = track
  enableControls(true)
  $('kind').hidden = false
  vocalFailed = false
  corrected = false
  clearHold()
  watchPlayback(false)
  manualHold = false
  mediaState = null
  mediaShift = null
  rate = 1
  $('title').textContent = song.title
  $('artist').textContent = song.artist
  updateKind()
  $('duration').textContent = format(song.duration)
  $('seek').max = song.duration
  current = -1
  offset = 0
  seek(at)
  sync(0)
  if (autoplay) play()
}
async function select(track, match = null) {
  const signal = open('가사 준비 중', '<p>한글 발음을 만들고 있어요…</p>')
  try {
    const data = parse(track.text, track.duration)
    const sound = track.readings || (await readings(data.lines, lang, signal))
    if (signal.aborted) return
    setReadings(data.lines, sound)
    const elapsed = match ? (performance.now() - match.start) / 1000 : 0
    load(
      {
        ...track,
        ...data,
        japanese: lang === 'ja' || isJapanese(track) || data.lines.some((l) => l.romanized),
        coverId: match?.coverId,
        estimated: match?.estimated,
      },
      match ? Math.max(0, match.offset + elapsed) : 0,
      !!match,
    )
    close()
    if (desktop) await showOverlay(false)
    else if (match) refreshCaptions()
    if (!data.synced) notice('시간 정보가 없어 줄마다 같은 시간을 배정했어요.')
    else if (match?.estimated) notice('재생 위치를 받지 못해 제목을 감지한 시점부터 자막을 시작했어요.')
    else if (match?.coverId)
      notice('원곡 가사를 재생 위치에 맞췄어요. 편곡에 따라 싱크를 조절해 주세요.')
    else if (match) notice('곡을 찾았어요. 싱크 버튼으로 자막 시간을 조절해 보세요.')
    else notice('음악을 따로 틀고 재생 버튼으로 자막을 시작하세요.')
  } catch (e) {
    if (!signal.aborted) errorBox(e.message)
  }
}
function errorBox(msg) {
  open(
    '가사를 열 수 없어요',
    '<p id="msg"></p><button class="primary pill" id="retry">다시 검색</button>',
  )
  $('msg').textContent = msg
  $('retry').onclick = () => search()
}
function addRow(parent, title, detail, badge, action) {
  const btn = document.createElement('button')
  btn.className = 'song'
  btn.innerHTML = '<span></span><small></small>'
  btn.firstChild.textContent = title
  if (detail) {
    const em = document.createElement('em')
    em.textContent = detail
    btn.firstChild.append(em)
  }
  btn.lastChild.textContent = badge
  btn.onclick = action
  parent.append(btn)
  return btn
}
$('list').onclick = () => {
  open('전체 가사', '<div id="all"></div>')
  song.lines.forEach((l, i) => {
    const row = addRow($('all'), l.text, $('reading').checked ? l.reading : '', format(l.time), () => {
      jump(i)
      close()
    })
    if (i === current) row.classList.add('active')
  })
  $('all').querySelector('.active')?.scrollIntoView({ block: 'center' })
}
function search(query = '', match = null, message = '') {
  const signal = open(
    match ? '인식한 곡의 가사 찾기' : '노래 검색',
    `
    <form class="row" id="query"><input class="text" id="term" placeholder="노래 제목 또는 아티스트" aria-label="검색어" required maxlength="180"><button class="primary pill">검색</button></form>
    <p id="hint"></p>
    ${desktop && !match ? '<button class="soft" id="coverSearch">재생 중인 커버곡 제목 가져오기</button>' : ''}
    <div id="results"></div>
    <button class="soft" id="paste">${icon('file-text')} 가사 직접 넣기</button>`,
  )
  if ($('coverSearch'))
    $('coverSearch').onclick = async () => {
      const media = await mediaInfo(signal)
      if (signal.aborted) return
      const parts = coverParts(media?.title, true)
      if (!parts.length) {
        $('hint').textContent = 'Windows에서 재생 제목을 읽지 못했어요. 원곡 제목을 입력해 주세요.'
        return
      }
      search(parts.join(' '), mediaMatch(media), '곡명과 가수를 확인하고 검색을 눌러 주세요.')
    }
  $('term').value = query
  $('hint').textContent = message || 'LRCLIB에서 가사를 찾아요. 원곡은 다른 앱에서 재생해 주세요.'
  $('paste').onclick = () => paste(match)
  $('term').focus()
  let seq = 0
  $('query').onsubmit = async (e) => {
    e.preventDefault()
    const q = $('term').value.trim()
    if (!q) return
    const token = ++seq
    $('results').replaceChildren()
    $('hint').textContent = '가사를 찾고 있어요…'
    try {
      const found = await api('search?q=' + encodeURIComponent(q), { signal })
      if (signal.aborted || seq !== token) return
      $('hint').textContent = found.length
        ? '곡을 고르면 자막을 불러와요.'
        : '결과가 없어요. 제목을 짧게 입력해 보세요.'
      found
        .sort((a, b) => b.synced - a.synced || Number(isJapanese(b)) - Number(isJapanese(a)))
        .forEach((t) =>
          addRow(
            $('results'),
            t.title,
            t.artist + ' · ' + format(t.duration || 0),
            (isJapanese(t) ? '일본어 · ' : '') + (t.synced ? '싱크 가사' : '일반 가사'),
            () => select(t, match),
          ),
        )
    } catch (e) {
      if (!signal.aborted && seq === token) $('hint').textContent = e.message
    }
  }
}
function paste(match) {
  open(
    '가사 직접 넣기',
    `<form class="stack" id="manual">
    <input class="text" id="name" placeholder="노래 제목" maxlength="120">
    <input type="file" id="file" accept=".txt,.lrc,text/plain" aria-label="LRC 또는 텍스트 파일">
    <textarea class="text" id="lyrics" placeholder="[00:00.00]첫 번째 가사&#10;[00:05.00]두 번째 가사" maxlength="60000" required></textarea>
    <input class="text" type="number" min="1" max="36000" id="length" placeholder="곡 길이 (초, 선택)">
    <p>시간 표시가 없는 가사는 곡 길이에 맞춰 균등하게 나눠요. 길이를 비워 두면 한 줄당 4초로 계산해요.</p>
    <button class="primary pill">자막 만들기</button></form>`,
  )
  $('name').value = match?.title || ''
  $('file').onchange = async () => {
    const f = $('file').files[0]
    if (f && f.size <= 250000) {
      $('lyrics').value = await f.text()
      $('name').value ||= f.name.replace(/\.[^.]*$/, '')
    } else if (f) $('lyrics').placeholder = '250KB 이하의 파일을 선택해 주세요.'
  }
  $('manual').onsubmit = (e) => {
    e.preventDefault()
    select(
      {
        title: $('name').value || '내 가사',
        artist: match?.artist || '직접 입력',
        text: $('lyrics').value,
        duration: +$('length').value,
      },
      match,
    )
  }
}
$('search').onclick = () => search()
$('settings').onclick = () => {
  const signal = open(
    '자막 설정',
    `
    <div class="stack">
      ${styleControls}
      <details id="extras"><summary>언어 및 배경 설정</summary>
      ${shadeControl}
      <label class="field">가사 언어<select id="lang"><option value="auto">자동 감지</option><option value="ja">일본어</option><option value="zh">중국어</option></select></label>
      <p id="tips">일본어 로마자는 히라가나로 변환해요. 자동 감지가 틀리면 일본어를 선택해 주세요. 이름이나 낯선 단어는 실제 발음과 다를 수 있어요.</p>
</details>
    </div>`,
  )
  const preview = song.lines[current]?.reading ? song.lines[current] : song.lines.find((l) => l.reading)
  $('previewText').textContent = preview?.text || 'Hello world'
  $('previewReading').textContent = preview?.reading || '헬로 월드'
  bindPreferences(close)
  $('lang').value = lang
  $('lang').onchange = async (e) => {
    const next = e.target.value
    e.target.disabled = true
    try {
      const sounds = await readings(song.lines, next, signal)
      if (signal.aborted) return
      lang = next
      setReadings(song.lines, sounds)
      updateKind()
      song.japanese = lang === 'ja' || isJapanese(song) || song.lines.some((l) => l.romanized)
      $('previewText').textContent = preview?.text || ''
      $('previewReading').textContent = preview?.reading || ''
      refreshCaptions()
      invalidate()
    } catch {
      if (!signal.aborted) {
        $('lang').value = lang
        $('tips').textContent = '발음을 변환할 수 없어요.'
      }
    } finally {
      e.target.disabled = false
    }
  }
}
$('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await root.requestFullscreen()
  } catch {
    notice('이 브라우저에서는 전체 화면을 지원하지 않아요.')
  }
}
document.onfullscreenchange = () => {
  $('full').innerHTML = icon(document.fullscreenElement ? 'minimize' : 'maximize')
  $('full').title = document.fullscreenElement ? '전체 화면 종료' : '전체 화면'
}
document.onkeydown = (e) => {
  if (panel.open || e.ctrlKey || e.metaKey || e.altKey) return
  const action = { '/': 'search', ' ': 'play', ArrowLeft: 'prev', ArrowRight: 'next', f: 'full' }[e.key]
  if (
    !action ||
    e.target.matches('input') ||
    (e.target.matches('button') && e.key === ' ' && e.target.matches(':focus-visible'))
  )
    return
  e.preventDefault()
  $(action).click()
}
function listen(message = '') {
  if (desktop) {
    const signal = open(
      '컴퓨터 소리 인식',
      `<p id="reason" class="highlight"></p>
      <div class="stack">
        <label class="field">출력 장치<select id="output"><option value="">Windows 기본 장치</option></select></label>
        <button id="pc" class="primary pill">${icon('monitor-speaker')} 컴퓨터 소리로 인식</button>
        <label class="field">연속 인식 <input id="repeat" type="checkbox"></label>
        <p>선택한 스피커나 이어폰으로 나가는 모든 소리가 대상이에요. 연속 인식 중에는 곡이 바뀌는지 주기적으로 확인해요. 커버곡 자동 검색이 켜져 있으면 재생 제목과 아티스트에서도 검색어를 가져와요. 원음은 PC에 저장하거나 전송하지 않아요. 곡을 찾기 위해 소리의 특징을 Shazam으로 보내고, 가사는 LRCLIB에서 검색해요.</p>
        <button class="soft" id="manualSearch">${icon('search')} 제목으로 검색</button>
      </div>`,
    )
    $('reason').textContent = message || '유튜브에서 음악을 재생해 주세요. 마이크는 사용하지 않아요.'
    $('manualSearch').onclick = () => search()
    const refresh = async () => {
      try {
        const devices = await window.pywebview.api.outputs()
        if (signal.aborted) return
        for (const name of devices)
          $('output').add(new Option(name.replace(/\s*\[Loopback\]$/i, ''), name))
        if (!devices.includes(selectedOutput)) selectedOutput = ''
        $('output').value = selectedOutput
      } catch {
        if (!signal.aborted && !message)
          $('reason').textContent = '출력 목록을 불러올 수 없어요. Windows 기본 장치로 시도해 주세요.'
      }
    }
    if (window.pywebview?.api) refresh()
    else window.addEventListener('pywebviewready', refresh, { once: true, signal })
    $('pc').onclick = () => {
      if (!window.pywebview?.api) {
        $('reason').textContent = '프로그램을 시작하고 있어요. 잠시 후 다시 눌러 주세요.'
        return
      }
      selectedOutput = $('output').value
      if ($('repeat').checked) {
        close()
        startAuto()
      } else identify('pc')
    }
    return
  }
  open(
    '노래 인식',
    `<p class="highlight" id="reason"></p><div class="stack">
    ${navigator.mediaDevices?.getDisplayMedia ? '<button class="primary pill" id="tab">' + icon('monitor-speaker') + ' 유튜브 탭 소리 인식</button>' : '<button class="soft" id="copy">Chrome에서 열 링크 복사</button>'}
    <button class="soft" id="mic">${icon('mic')} 마이크로 인식</button>

    <p>인식할 때만 잠시 소리를 받아요. 앱 서버가 소리에서 특징을 추출해 Shazam에 보내며 녹음은 저장하지 않아요. 가사는 LRCLIB에서 찾아요.</p>
    <button class="soft" id="manualSearch">${icon('search')} 제목으로 검색</button></div>`,
  )
  $('reason').textContent =
    message ||
    ($('tab') ? '탭을 선택할 때 ‘탭 오디오 공유’를 켜 주세요.' : '스피커 가까이에서 원곡을 들려주세요.')
  if ($('copy'))
    $('copy').onclick = async () => {
      await navigator.clipboard.writeText(location.href)
      $('copy').textContent = '복사 완료'
    }
  $('mic').onclick = () => identify('mic')
  if ($('tab')) $('tab').onclick = () => identify('tab')
  $('manualSearch').onclick = () => search()
}
async function mediaInfo(signal) {
  try {
    const media = await window.pywebview.api.media()
    if (media?.title && !signal.aborted) return media
  } catch {
    // Older Windows versions may not expose a media session.
  }
}
function mediaMatch(media) {
  const estimated = !Number.isFinite(media.position)
  return {
    coverId: media.title,
    start: performance.now(),
    offset: estimated ? 0 : media.position,
    estimated,
  }
}
// Suppress repeated empty lookups for the same playing video. Never cache failures.
let missedTitle = null
async function findCover(media, query, signal) {
  if (missedTitle?.title === media.title && performance.now() < missedTitle.until) return
  missedTitle = null
  let successful = 0
  const { parts, marked } = query
  const timing = mediaMatch(media)
  const tracks = []
  const find = async (q) => {
    const rows = await api('search?q=' + encodeURIComponent(q.slice(0, 180)), { signal })
    successful++
    tracks.push(...rows)
  }
  // A singer's channel name or a translated title can make the combined query fail.
  const combined = parts.slice(0, 2).join(' ')
  await Promise.allSettled([find(combined)])
  signal.throwIfAborted()
  let track = pickCover(tracks, parts, media.duration, marked)
  if (!track?.synced && parts.length > 1 && prefs.coverLookup) {
    await Promise.allSettled(parts.map(find))
    signal.throwIfAborted()
    track = pickCover(tracks, parts, media.duration, marked)
  }
  if (!tracks.length && successful === (parts.length === 1 ? 1 : parts.length + 1)) {
    missedTitle = { title: media.title, until: performance.now() + 90000 }
  }
  if (!track || !prefs.coverLookup) return
  // Avoid selecting a previous video after an ad, skip or pause during the search.
  const current = await mediaInfo(signal)
  if (current?.title !== media.title) return
  const match = Number.isFinite(current.position) ? mediaMatch(current) : timing
  if (track.duration && match.offset >= track.duration) return
  return { ...match, title: track.title, artist: track.artist, track }
}
async function findSong(match, signal) {
  if (match.track) return { best: match.track, name: match.title }
  let name = match.title.replace(/\s*[(（\[].*$/, '').trim() || match.title
  const artist = match.artist.split(/, | & | feat\./i)[0]
  const find = async (q) => api('search?q=' + encodeURIComponent(q.slice(0, 180)), { signal })
  let found = await find(name + ' ' + artist)
  signal.throwIfAborted()
  let best = pickSong(found, name, artist)
  if (!best) {
    best = pickSong(await find(name), name, artist)
    signal.throwIfAborted()
  }
  if (!best && match.coverFallback) {
    const cover = await match.coverFallback()
    if (cover) {
      Object.assign(match, cover)
      best = cover.track
    }
  }
  return { best, name }
}
async function identify(source) {
  manualHold = true
  pause()
  const signal = open(
    '소리 기다리는 중',
    `<div class="pulse">${Array.from({ length: 11 }, (_, i) => '<b style="animation-delay:-' + i * 0.19 + 's"></b>').join('')}</div><p id="prompt">소리 사용을 허용해 주세요.</p><button id="cancel" class="soft">취소</button>`,
  )
  if (source === 'tab') $('prompt').textContent = '유튜브 탭을 선택하고 탭 오디오 공유를 켜 주세요.'
  $('cancel').onclick = close
  let match
  try {
    if (source === 'pc') {
      $('heading').textContent = '곡을 인식하는 중…'
      $('prompt').textContent = '음악을 계속 재생해 주세요.'
      signal.addEventListener('abort', () => window.pywebview.api.cancel(), { once: true })
      match = await nativeMatch(signal, undefined, () => {
        if (!signal.aborted) $('heading').textContent = '곡을 찾는 중…'
      })
    } else {
      const { pcm, start } = await sample(source, signal, () => {
        if (signal.aborted) return
        $('heading').textContent = '곡을 인식하는 중…'
        $('prompt').textContent = '음악을 계속 재생해 주세요.'
      })
      if (signal.aborted) return
      $('heading').textContent = '곡을 찾는 중…'
      $('prompt').textContent = '소리 수집이 끝났어요.'
      match = await api('identify', {
        method: 'POST',
        body: pcm,
        signal,
        headers: { 'Content-Type': 'application/octet-stream' },
      })
      match.start = start
    }
    if (signal.aborted) return
    $('heading').textContent = match.title
    $('prompt').textContent = match.artist + ' · 가사를 찾고 있어요.'
    const { best, name } = await findSong(match, signal)
    if (signal.aborted) return
    if (best) return select(best, match)
    search(name, match, match.artist + '의 곡을 찾았어요. 제목을 검색해 가사를 선택해 주세요.')
  } catch (e) {
    if (signal.aborted) return
    if (match) return search(match.title, match, match.artist + ' · ' + e.message)
    const reason = {
      NotAllowedError: '소리 공유를 허용한 뒤 다시 시도해 주세요.',
      NotFoundError: '사용할 수 있는 마이크를 찾지 못했어요.',
      NotReadableError: '다른 앱에서 소리 입력 장치를 사용 중인지 확인해 주세요.',
    }
    listen(reason[e.name] || e.message)
  }
}
$('microphone').onclick = () => listen()
$('listen').title = '재생 중인 탭의 소리만 인식해요. 화면은 전송하지 않아요.'
$('listen').onclick = () =>
  navigator.mediaDevices?.getDisplayMedia
    ? identify('tab')
    : listen('유튜브를 연 PC용 Chrome이나 Edge에서 이 링크를 열어 주세요.')
async function nativeMatch(signal, media, searching) {
  const bridge = window.pywebview.api
  // Start both paths together. A clear video title can win even if recognition
  // would return a different recording of the backing track.
  const audioResult = bridge
    .capture(selectedOutput)
    .catch((e) => ({ error: e.message || '소리 인식에 실패했어요.' }))
  if (media === undefined && prefs.coverLookup) media = await mediaInfo(signal)
  signal.throwIfAborted()
  const query = prefs.coverLookup && mediaQuery(media)
  let attempted = false
  const lookup = async () => {
    if (attempted || !query || !prefs.coverLookup) return
    attempted = true
    searching()
    // Keep a slow lyric service from stalling the sound recognition path.
    const timeout = new AbortController()
    const stop = () => timeout.abort()
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, 8000)
    try {
      return await findCover(media, query, timeout.signal)
    } catch {
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }
  if (query && (query.marked || query.parts.length > 1)) {
    const match = await lookup()
    if (match) {
      bridge.cancel()
      return match
    }
  }
  const result = await audioResult
  signal.throwIfAborted()
  if (result.error) {
    const cover = await lookup()
    if (cover) return cover
    if (query) throw Error('재생 제목과 소리로 원곡을 특정하지 못했어요.')
    throw Error(result.error)
  }
  return {
    ...result,
    coverFallback: lookup,
    start: performance.now() - (Date.now() - result.end) - 8000,
  }
}
let monitor = null
function stopAuto() {
  if (!monitor) return
  monitor.abort()
  window.pywebview.api.cancel()
  monitor = null
  idle(false)
  $('listen').innerHTML = icon('monitor-speaker') + 'PC 소리 인식'
  $('listen').classList.remove('live')
  notice(
    vocalActive ? '곡 인식을 껐어요. 자동 싱크는 자막 설정에서 끌 수 있어요.' : '연속 인식을 껐어요.',
  )
}
function realign(match) {
  if (manualHold || (mediaState && !mediaState.playing && !mediaState.lost)) return false
  if (mediaState?.lost) {
    corrected = false
    mediaState = null
    mediaShift = null
    rate = 1
    watchPlayback(true)
    updateKind()
  }
  if (match.estimated || ((hold || corrected) && playing)) return true
  const target = match.offset + (performance.now() - match.start) / 1000
  if (Math.abs(clock() - target) > 1.5) seek(target)
  if (!playing) play()
  return true
}
function startAuto() {
  if (monitor) return
  monitor = new AbortController()
  idle(true)
  const signal = monitor.signal
  $('listen').classList.add('live')
  $('listen').textContent = '● 연속 인식 · 중지'
  let firstMatch = true,
    lastTitle,
    nextAudio = 0
  async function check() {
    if (signal.aborted) return
    const paused = mediaState && !mediaState.playing && !mediaState.lost
    if (panel.open || (paused && !prefs.coverLookup)) {
      setTimeout(check, 2000)
      return
    }
    const revision = playbackRevision
    try {
      const media = prefs.coverLookup ? await mediaInfo(signal) : null
      if (signal.aborted || panel.open || revision !== playbackRevision) return
      if (paused && (!media || media.title === lastTitle || media.title === song.coverId)) return
      // Check title changes more often than we collect a sound fingerprint.
      if (media && media.title === song.coverId && !mediaState?.lost) {
        lastTitle = media.title
        return
      }
      if (lastTitle === media?.title && performance.now() < nextAudio) return
      lastTitle = media?.title
      nextAudio = performance.now() + 25000
      $('listen').textContent = '곡을 인식하는 중… · 중지'
      const searching = () => {
        if (!signal.aborted) $('listen').textContent = '곡을 찾는 중… · 중지'
      }
      const match = await nativeMatch(signal, media || null, searching)
      searching()
      if (signal.aborted || panel.open || revision !== playbackRevision) return
      if (
        song.lines.length &&
        match.title === song.title &&
        match.artist === song.artist &&
        song.coverId === match.coverId
      ) {
        if (!realign(match)) return
        if (firstMatch && desktop) await showOverlay()
        else refreshCaptions()
        firstMatch = false
        return
      }
      const best = (await findSong(match, signal)).best
      if (signal.aborted || panel.open || revision !== playbackRevision) return
      if (!best) {
        notice(match.title + ' · 가사를 찾지 못했어요.')
        return
      }
      if (match.coverId && match.coverId === song.coverId) {
        realign(match)
        return
      }
      firstMatch = false
      await select(best, match)
    } catch (e) {
      if (!signal.aborted && !panel.open && revision === playbackRevision) notice(e.message)
    } finally {
      if (!signal.aborted) {
        $('listen').textContent = '● 연속 인식 · 중지'
        setTimeout(check, prefs.coverLookup ? 3000 : Math.max(2000, nextAudio - performance.now()))
      }
    }
  }
  check()
}
if (desktop) {
  document.body.classList.add('desktop')
  $('microphone').hidden = true
  $('listen').innerHTML = icon('monitor-speaker') + 'PC 소리 인식'
  $('listen').title = '스피커 또는 이어폰에서 재생되는 소리 인식'
  $('listen').onclick = () => (monitor ? stopAuto() : listen())
  $('overlay').onclick = () => (overlayActive ? hideOverlay() : showOverlay())
}
function setOverlayActive(active) {
  $('overlay').hidden = false
  overlayActive = active
  $('overlay').textContent = active ? '자막 숨기기' : '투명 자막'
  $('overlay').title = active ? '화면 아래의 자막만 숨기기' : '화면 아래에 투명 자막 표시'
  $('overlay').setAttribute('aria-pressed', String(active))
}
async function hideOverlay() {
  $('overlay').disabled = true
  try {
    await window.pywebview.api.hide_overlay()
    setOverlayActive(false)
  } catch {
    notice('자막을 숨길 수 없어요. 다시 시도해 주세요.')
  } finally {
    $('overlay').disabled = false
  }
}
async function showOverlay(start = true) {
  if (!window.pywebview?.api?.overlay) {
    notice('창이 준비되면 다시 눌러 주세요.')
    return
  }
  $('overlay').hidden = false
  if (overlayActive) return refreshCaptions()
  if ($('overlay').disabled) return
  $('overlay').disabled = true
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    if (start && !playing && !manualHold && !mediaState) play()
    await window.pywebview.api.overlay(captionState())
    setOverlayActive(true)
    refreshCaptions()
  } catch {
    notice('투명 자막을 열 수 없어요. 프로그램의 압축을 모두 풀었는지 확인해 주세요.')
  } finally {
    $('overlay').disabled = false
  }
}
function captionState() {
  return {
    lines: song.lines.map(({ time, text, reading }) => ({
      time,
      text,
      reading: $('reading').checked ? reading : '',
    })),
    position: clock(),
    limit: hold?.limit ?? null,
    rate,
    offset,
    playing,
    duration: song.duration,
    colors: [prefs.original, prefs.reading],
    outline: prefs.outline,
    weight: prefs.weight,
    contrast: prefs.contrast,
    motion: prefs.motion,
    shadow: prefs.shadow,
    opacity: prefs.opacity,
    scale: prefs.scale,
    readingScale: prefs.readingScale,
    face: song.japanese ? 0 : lang === 'zh' || song.lines.some((l) => /[㐀-鿿]/.test(l.text)) ? 2 : 1,
    sent: Date.now(),
  }
}
function refreshCaptions() {
  if (!overlayActive || refreshTimer) return
  // Coalesce seek, playback and style changes from a single interaction.
  refreshTimer = setTimeout(sendCaptions, 35)
}
async function sendCaptions() {
  clearTimeout(refreshTimer)
  refreshTimer = null
  try {
    if (overlayActive) await window.pywebview.api.update_overlay(captionState())
  } catch {
    notice('투명 자막 업데이트에 실패했어요.')
  }
}
window.addEventListener('captionstyle', () => {
  if (!prefs.coverLookup) missedTitle = null
  if (!prefs.vocalSync) {
    vocalFailed = false
    if (hold) resumeVerse()
  }
  watchVocals()
  if (song) updateKind()
  invalidate()
  refreshCaptions()
})
function enableControls(enabled) {
  for (const id of ['play', 'prev', 'next', 'seek', 'list', 'minus', 'plus', 'offset'])
    $(id).disabled = !enabled
}
function idle(running) {
  if (song.lines.length || !desktop) return
  $('title').textContent = running ? '자동 인식 중' : '재생 대기'
  $('waitingInfo').textContent = running
    ? '곡을 찾으면 화면 아래에 투명 자막이 떠요.'
    : 'PC 소리 인식을 시작하거나 곡 제목을 검색해 주세요.'
}
enableControls(false)
idle(false)
if (desktop)
  preferencesReady.then(() => {
    if (prefs.autoListen && window.pywebview?.api?.capture) startAuto()
  })
