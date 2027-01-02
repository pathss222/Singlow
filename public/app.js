import { startLandscape } from './landscape.js'
import {
  prefs,
  preferencesReady,
  pendingPreferences,
  setSearchGenre,
  resizeCaptions,
  styleControls,
  shadeControl,
  bindPreferences,
  settingTabs, combo,
} from './preferences.js'
import { studio } from './studio.js'
import { parse, position } from './lyrics.js'
import {
  pickSong,
  splitPair,
  matchesPair,
  sameRecording,
  pickCover,
  coverParts,
  importTitles,
  originalCredit,
  rankResults,
  mediaQuery,
  isJapanese,
  youtubeId,
  titleVariants,
  pickVariant,
  normalize,
} from './tracks.js'
import { detectedBreak } from './interlude.js'
import { sample } from './capture.js'

const $ = (id) => document.getElementById(id)
const icon = (name) => `<svg aria-hidden="true"><use href="icons.svg#${name}"/></svg>`
document.querySelectorAll('[data-icon]').forEach((n) => (n.outerHTML = icon(n.dataset.icon)))
const desktop = location.hash === '#desktop'
const panel = $('panel'),
  stage = $('stage'),
  root = document.documentElement
let selectedOutput = ''
const captureTarget = () => prefs.targetApp ? 'app:' + prefs.targetApp : selectedOutput
let background=false, practicing=false, previousKeys='', lastApp='', customWords={}
const isBackground=()=>desktop && (background || document.hidden)
window.singlowBackground=flag=>{
  background=flag
  if(!flag)window.dispatchEvent(new Event('landscapeWake'))
  if(flag && practicing) leaveStudio()
  if(flag && !practicing && prefs.coverLookup){
    if($('query') || $('styleControls') || $('all') || $('shelf'))close()
    wakeRecognition?.()
  }
}
let overlayActive = false,
  refreshTimer,
  playbackRevision = 0
let watchToken = Date.now(),
  watching = false,
  mediaState = null,
  manualHold = false,
  mediaShift = null,
  localShift = 0,
  scrubTime = null,
  seekRevision = 0,
  rate = 1
let restartTimer,
  vocalToken = Date.now(),
  vocalActive = false,
  vocalFailed = false,
  hold = null,
  driftSample = null,
  clockSample = null,
  adjustment = 0,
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
async function localSong(title, artist) {
  if (!desktop || !title) return
  try {
    return await window.pywebview?.api?.song_info?.(title, artist)
  } catch {
    return undefined
  }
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
  const terms=Object.keys(customWords).sort((a,b)=>b.length-a.length)
  const source=lines.map(l=>l.raw??l.text)
  const replaced=source.map(s=>{
    for(const word of terms){
      const literal=word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
      s=s.replace(new RegExp(/^[a-z]+$/i.test(word)?'\\b'+literal+'\\b':literal,'giu'),customWords[word])
    }
    return s
  })
  const result=await api('reading?display=true', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lines: replaced, lang: language }),
  })
  return result.map((r,i)=>source[i]===replaced[i]?r:{...r,text:source[i],reading:r.reading||replaced[i].replace(/[^가-힣ㄱ-ㅎㅏ-ㅣ\s.,!?…-]/gu,'')})
}
async function dictionary(){
  customWords=await window.pywebview?.api?.custom_data?.('dictionary') || {}
  const old=song
  if(old.lines.length){
    const rows=await readings(old.lines,lang)
    if(song===old){setReadings(old.lines,rows);applyEdits(old);refreshCaptions();invalidate()}
  }
}
window.addEventListener('dictionaryChanged',()=>dictionary().catch(()=>notice('발음 사전을 열지 못했어요.')))
function setReadings(lines, sounds) {
  lines.forEach((line, i) => {
    line.raw ??= line.text
    const row = sounds[i]
    line.text = row.text ?? line.raw
    line.reading = row.reading ?? row
    line.romanized = !!row.romanized
  })
}
let detectionTimer
function fixedSync(){return !!(alignment.manual || alignment.finished)}
function finishDetection(label){
  alignment.finished=label
  driftSample=clockSample=null
  playbackRevision++
  if(hold)clearHold()
  watchVocals()
  updateKind()
  draw()
  refreshCaptions()
}
function updateKind() {
  if (!song.lines.length) return
  const searching=playing && !fixedSync() && !waiting && vocalActive && ((prefs.vocalSync && song.adaptVocals))
  $('kind').classList.toggle('searching',!!searching)
  $('resumeVerse').hidden = !waiting || !playing
  if(searching){
    $('kind').textContent='보컬 찾는 중…'
    return
  }
  if (waiting && playing) {
    $('kind').textContent = hold?.intro ? '첫 소절 대기' : '간주 대기'
    return
  }
  const converted = song.lines.some((l) => l.romanized)
  $('kind').textContent = [
    song.source ? '일반 가사' : song.coverId ? '커버 추정' : song.synced ? '싱크 가사' : '예상 시간',
    (song.source || song.coverId) && (song.estimated || !song.synced) ? '시간 추정' : '',
    converted ? '가나 변환' : '',
    mediaState && !mediaState.playing ? '재생 대기' : alignment.manual ? '직접 맞춤' : alignment.finished ? alignment.finished : vocalActive ? '자동 싱크' : '',
    song.synced ? (song.coverId?'편곡 확인 필요':'시간 정보 있음') : '시간 추정',
  ]
    .filter(Boolean)
    .join(' · ')
}
function elapsedTime() {
  return playing ? ((performance.now() - anchor) * rate) / 1000 : 0
}
function appliedAdjustment(elapsed) {
  return clamp(adjustment, -elapsed * 0.2, elapsed * 0.2)
}
function runningClock() {
  const elapsed = elapsedTime()
  return base + elapsed + appliedAdjustment(elapsed)
}
function clock() {
  return hold ? Math.min(runningClock(), hold.limit) : runningClock()
}
let alignment = {tempo:1,shift:0}
let ended = false, endTimer, timingWrites = Promise.resolve()
function setEnded(value) {
  if (ended === value) return
  ended = value
  stage.classList.toggle('ended', value)
  if (value) wakeRecognition?.()
  refreshCaptions()
}
function checkEnding(state) {
  clearTimeout(endTimer)
  if (state.lost || state.stopped || (!state.playing && Number.isFinite(state.position) &&
      state.position >= song.duration - .4)) {
    const track = song
    endTimer = setTimeout(() => {
      if (track === song && mediaState === state && !playing) setEnded(true)
    }, 1200)
  } else if (state.playing) setEnded(false)
}
function resetAlignment() {
  alignment = {tempo:1,shift:0}
}
function lyricOffset() {
  // Keep vocal detection and the media clock on the unshifted timeline.
  const automatic = desktop && prefs.vocalSync && song.synced && song.adaptVocals && !vocalFailed
  return offset + alignment.shift - (automatic ? 0.3 : 0)
}
function watchVocals(restart = false) {
  if (!desktop || !song || !window.pywebview?.api?.watch_vocals) return
  // A fingerprinted recording already has a timed track. A quiet passage in
  // that recording must not shift its timestamps.
  const enabled = (prefs.vocalSync && playing && song.synced && ((song.adaptVocals && !fixedSync()) || practicing) && !vocalFailed)
  if(hold && playing && !(prefs.vocalSync && song.adaptVocals && song.synced))clearHold()
  if (enabled === vocalActive && !(restart && enabled)) return
  const debounce = restart && enabled && vocalActive
  vocalActive = enabled
  clearTimeout(detectionTimer)
  clearTimeout(restartTimer)
  const token = ++vocalToken
  if(enabled && !fixedSync())detectionTimer=setTimeout(()=>{
    if(token===vocalToken && playing && !fixedSync() && vocalActive)
      finishDetection('기본 싱크 · 다시 맞추기 가능')
  },30000)
  const start = () => {
    window.pywebview.api.watch_vocals(token, enabled, captureTarget(), !!hold).catch(() => {
      if (enabled) window.singlowVocal({ token, kind: 'unavailable' })
    })
  }
  // Dragging the seek bar should not open a new audio stream at each pixel.
  if (debounce) restartTimer = setTimeout(start, 220)
  else start()
}
function clearHold() {
  clockSample = null
  hold = null
  waiting = false
  dirty = true
  updateKind()
}
function holdDeadline() {
  return hold ? hold.cue + hold.grace : Infinity
}
function expireHold() {
  if (!hold || runningClock() < holdDeadline()) return false
  // A missed vocal onset must not turn into a permanent timing shift.
  clearHold()
  refreshCaptions()
  return true
}
function resumeVerse(age = null) {
  if (!hold) return
  if (expireHold()) {
    draw()
    return
  }
  const now = runningClock()
  const shift=now-(age ?? 0)-hold.cue
  // A classifier can miss a sung passage. Never turn time spent waiting
  // into a permanent offset without a manual anchor.
  if (age===null && hold.cue<song.duration)
    alignment.shift-=shift*alignment.tempo
  clearHold()
  draw()
  refreshCaptions()
}
$('resumeVerse').onclick = () => {
  if (!hold || !playing) return
  // A manual release can also occur just before the scheduled cue.
  resumeVerse()
  finishDetection('직접 맞춤')
}
window.singlowVocal = (event) => {
  if (event.token !== vocalToken || !vocalActive || !playing) return
  if(event.kind==='meter'){
    if(practicing)practiceVoice={on:event.voice,stamp:performance.now()}
    return
  }
  if(fixedSync())return
  if (event.kind === 'unavailable') {
    vocalFailed = true
    vocalActive = false
    updateKind()
    clearHold()
    refreshCaptions()
    draw()
    notice('보컬 감지를 사용할 수 없어 기본 싱크로 재생해요.')
    return
  }
  const age = (event.age + Math.max(0, Date.now() - event.sent) / 1000) * rate
  if (!(prefs.vocalSync && song.synced && song.adaptVocals)) return
  if (expireHold()) draw()
  if ((event.kind==='onset' || event.kind==='voice')){
    if(hold)resumeVerse(age)
    finishDetection('보컬 확인 완료')
    return
  }
  if ((event.kind === 'gap' || event.kind === 'intro') && !hold) {
    if (alignment.manual || !song.lines.length) return
    hold = detectedBreak(song.lines,runningClock(),age,offset+alignment.shift,alignment.tempo,song.duration)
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
  window.pywebview.api.watch_playback(++watchToken, enabled, song.coverId || song.mediaTitle || null).catch(() => {})
}

function mediaTime(state) {
  if (!Number.isFinite(state?.position)) return null
  const elapsed = state.playing ? Math.max(0, Date.now() - state.sent) / 1000 : 0
  return state.position + state.rate * elapsed
}

function hasCoverClock() {
  return !!song.coverId && !mediaState?.lost &&
    (Number.isFinite(mediaState?.position) || !song.estimated)
}

// Windows normally reports only transitions. Compare fresh samples against the
// lyric clock even when the player has been running continuously.
function verifyCoverClock(position) {
  if(fixedSync())return
  const previous = clockSample
  clockSample = null
  if (!Number.isFinite(position) || position < 0 || !playing || manualHold ||
      hold || rate !== 1 || mediaState?.lost || !song.synced) return
  const now = performance.now()
  const currentTime = runningClock()
  const target = position + (mediaShift ?? 0)
  const delta = target - currentTime
  if (target < 0 || target >= song.duration || Math.abs(delta) < 0.45 ||
      Math.abs(adjustment - appliedAdjustment(elapsedTime())) > 0.05) return
  clockSample = { now, position, delta }
  if (!previous || now - previous.now > 4500 || position <= previous.position ||
      Math.abs(delta - previous.delta) > 0.3) return
  clockSample = null
  driftSample = null
  song.estimated = false
  const smooth = Math.abs(delta) <= 1.5
  base = smooth ? currentTime : target
  adjustment = smooth ? delta : 0
  anchor = now
  playbackRevision++
  draw()
  if (overlayActive) sendCaptions()
}

// The native monitor pushes transitions even when WebView timers are throttled.
window.singlowPlayback = (state) => {
  if (!watching || state.token !== watchToken) return
  if (mediaState?.token === state.token && state.sent < mediaState.sent) return
  const pos = mediaTime(state)
  const currentTime = runningClock()
  if (pos !== null && mediaShift === null) {
    // Preserve the fingerprint alignment if a video has a pre-roll or an intro.
    mediaShift = song.coverId || !state.playing ? 0 : currentTime - pos
    song.estimated = false
  }
  const delta = pos === null ? 0 : pos + mediaShift - currentTime
  const jumped = mediaState && Math.abs(delta) > 1.25
  const smooth = mediaState && playing && state.playing && !jumped && !hold && pos !== null
  if (mediaState && (mediaState.playing !== state.playing || mediaState.lost !== state.lost))
    wakeRecognition?.()
  mediaState = state
  checkEnding(state)
  clockSample = null
  updateKind()
  if (manualHold && !state.lost && !state.stopped) return
  if (state.lost || state.stopped) manualHold = false
  if (jumped || state.lost) { clearHold() }
  driftSample = null
  adjustment = smooth ? delta : 0
  base = clamp(smooth ? currentTime : currentTime + delta, 0, hold ? Infinity : song.duration)
  rate = state.rate
  anchor = performance.now()
  setPlaying(state.playing && (!!hold || base < song.duration))
  if (state.playing && base >= song.duration && !hold) setEnded(true)
  if (jumped) watchVocals(true)
  draw()
  // Send the frozen frame now, without waiting for a background JS timer.
  if (overlayActive) sendCaptions()
}

function setPlaying(on) {
  playbackRevision++
  playing = on
  $('app').classList.toggle('performing',on)
  scheduleDraw()
  watchVocals()
  if (song) updateKind()
  refreshCaptions()
  $('play').innerHTML = icon(on ? 'pause' : 'play')
  $('play').classList.toggle('playing', on)
  document.querySelector('.track .cover').classList.toggle('sounding', on)
  $('play').title = on ? '일시 정지' : '재생'
  $('play').setAttribute('aria-label', $('play').title)
}
function pause() {
  base = runningClock()
  adjustment = 0
  driftSample = null
  setPlaying(false)
}
function play() {
  setEnded(false)
  manualHold = false
  if (mediaState && !mediaState.playing && !mediaState.lost) {
    notice('재생 중인 앱에서 음악을 다시 틀면 자막도 이어져요.')
    return
  }
  if (!watching) watchPlayback(true)
  if (clock() >= song.duration - 0.02) {
    manualSync = false
    seek(0)
  }
  anchor = performance.now()
  setPlaying(true)
  if (!panel.open) wakeRecognition?.()
}
function seek(value, mode = 'auto') {
  clearTimeout(endTimer)
  setEnded(false)
  clockSample = null
  adjustment = 0
  driftSample = null
  if (hold) clearHold()
  if (playing) watchVocals(true)
  base = clamp(value, 0, song.duration)
  const pos = mediaTime(mediaState)
  if (pos !== null && mode !== 'linked') {
    if (mode === 'local') localShift += base - pos - (mediaShift ?? 0)
    else localShift = 0
    mediaShift = base - pos
  }
  anchor = performance.now()
  refreshCaptions()
  draw()
}
// Only explicit navigation restores saved sections. Media clock corrections
// and vocal holds may also seek while the user is adjusting the same line.
let manualSync = false
function sectionAt(time) {
  return song.points?.findLast(p => p[0] <= time)?.[1] || 0
}
function saveSections() {
  const id = song.libraryId, points = song.points.map(p => [...p])
  timingWrites = timingWrites.then(() => window.pywebview.api.library_timing(id, points))
    .catch(() => notice('구간 싱크를 저장하지 못했어요.'))
}
function sync(value, remember = true) {
  const old = offset
  offset = clamp(value, -60, 60)
  if (remember && song.libraryId) {
    manualSync = true
    const now = Math.floor(clock() * 10) / 10
    const last = song.points.findLast(p => p[0] <= now)
    if (last && now - last[0] < 2) last[1] = offset
    else song.points.push([now, offset])
    song.points.sort((a,b) => a[0] - b[0])
    saveSections()
  }
  refreshCaptions()
  if (hold) {
    hold.cue += (old - offset)/alignment.tempo
    hold.limit = Math.max(0, hold.limit + (old - offset)/alignment.tempo)
  }
  $('offset').textContent = (offset > 0 ? '+' : '') + offset.toFixed(1) + '초'
  if (remember) draw()
}
async function controlMedia(action, seconds = null) {
  const token = watchToken
  await pendingPreferences()
  if (!prefs.linkPlayback || !watching || token !== watchToken ||
      mediaState?.token !== token || mediaState.lost) return false
  try {
    return await window.pywebview.api.control_media(
      token, song.coverId || song.mediaTitle || song.title, action, seconds)
  } catch {
    return false
  }
}
async function userSeek(value) {
  const revision = ++seekRevision, token = watchToken
  if (desktop && prefs.linkPlayback) {
    const shift = (mediaShift ?? 0) - localShift
    const target = Math.max(0, clamp(value, 0, song.duration) - shift)
    const previous = mediaState
    const moved = await controlMedia('seek', target)
    if (revision !== seekRevision || token !== watchToken || !prefs.linkPlayback) return
    if (moved) {
      if (mediaState === previous) mediaState = { ...previous, position: target, sent: Date.now() }
      mediaShift = shift
      localShift = 0
      manualSync = false
      return seek(target + shift, 'linked')
    }
    if(practicing && mediaState && !mediaState.lost)return false
    notice('재생 앱의 위치를 바꿀 수 없어 자막만 이동했어요.')
  }
  manualSync = false
  seek(value, 'local')
}
function jump(i) {
  const target = song.lines[clamp(i, 0, song.lines.length - 1)].time
  userSeek((target - sectionAt(target) - (lyricOffset() - offset))/alignment.tempo + 0.001)
}
$('play').onclick = async () => {
  if (desktop && prefs.linkPlayback && watching && !(manualHold && mediaState?.playing)) {
    const token = watchToken, wasPlaying = playing
    const ok = await controlMedia(wasPlaying ? 'pause' : 'play')
    if (token !== watchToken || !prefs.linkPlayback || playing !== wasPlaying) return
    if (ok) {
      manualHold = false
      // The Windows monitor supplies the actual pause/resume position.
      if (wasPlaying) pause()
      else showOverlay()
      return
    }
    notice('재생 앱을 제어할 수 없어요. 재생 앱에서 직접 조작해 주세요.')
  }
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
$('resync').hidden = !desktop
$('resync').onclick = async () => {
  const button = $('resync')
  const track = song, revision = ++seekRevision
  let token = watchToken
  const valid = () => song === track && token === watchToken && revision === seekRevision
  button.disabled = true
  button.setAttribute("aria-busy","true")
  try {
    const media = await mediaInfo(new AbortController().signal)
    if (!valid()) return
    if (media && !sameRecording(track,media)) return notice('재생 중인 곡과 자막이 달라요. 곡을 다시 확인해 주세요.')
    if (media && track.manualSelection && !track.coverId && !track.mediaTitle) {
      bindSelectedMedia(track,media)
      token = watchToken
    }
    let target = media?.position
    if (!Number.isFinite(target) && mediaState && !mediaState.lost && !mediaState.playing)
      target = mediaTime(mediaState)
    if (!Number.isFinite(target) && monitor && playing) {
      notice('곡 위치를 확인하고 있어요.')
      const result = await window.pywebview.api.capture(captureTarget())
      if (!valid() || !playing || !monitor) return
      const [title, artist] = track.fingerprint || [track.title, track.artist]
      if (result.busy) return notice('곡 인식 중이에요. 잠시 후 다시 눌러 주세요.')
      if (normalize(result.title || '') === normalize(title) &&
          normalize(result.artist || '') === normalize(artist) && Number.isFinite(result.offset))
        target = result.offset + (Date.now() - result.end + (result.sampleMs ?? 5000)) / 1000
    }
    if (!Number.isFinite(target) || target < 0 || target >= track.duration)
      return notice('재생 위치를 확인할 수 없어요. 음악을 재생한 뒤 다시 눌러 주세요.')
    playbackRevision++
    localShift = 0
    resetAlignment()
    vocalFailed=false
    if (Number.isFinite(media?.position)) {
      mediaShift = 0
      if (mediaState) mediaState = { ...mediaState, position: target, sent: Date.now() }
      seek(target, 'linked')
    } else seek(target)
    if (overlayActive) sendCaptions()
    updateKind()
    notice('현재 재생 위치에 자막을 맞췄어요.')
  } catch {
    if (valid()) notice('재생 위치를 확인할 수 없어요.')
  } finally {
    button.removeAttribute("aria-busy")
    button.disabled = !song.lines.length
  }
}
$('seek').oninput = (e) => {
  if (!desktop || !prefs.linkPlayback) return userSeek(+e.target.value)
  scrubTime = +e.target.value
  draw()
}
$('seek').onchange = (e) => {
  if (scrubTime === null) return
  scrubTime = null
  userSeek(+e.target.value)
}
$('seek').onpointercancel = $('seek').onblur = () => { scrubTime = null }
$('reading').onchange = () => {
  stage.classList.toggle('no-reading', !$('reading').checked)
  refreshCaptions()
  dirty = true
  draw()
}
function makeLine(l) {
  const el = document.createElement('div')
  el.style.opacity='0'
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
  const h = stage.clientHeight
  const mobile = innerWidth < 601
  // Reserve space for two original lines plus pronunciation before shrinking.
  const lineHeight = parseFloat(getComputedStyle(nodes[0].firstChild).lineHeight)
  const readingHeight = parseFloat(getComputedStyle(nodes[0].lastChild).lineHeight)
  const normalHeight = lineHeight * 2 + ($('reading').checked ? readingHeight + 10 : 0)
  const available = h * (mobile ? 0.42 : 0.47)
  const fit = Math.min(1, available / normalHeight)
  // Give wrapped lines the full visual width even when the stage is short.
  if (fit > 0 && fit < 1) {
    for (const node of nodes) {
      node.style.width = 100 / fit + '%'
      node.style.left = (100 - 100 / fit) / 2 + '%'
    }
  }
  for (let node of nodes) {
    const box = node.getBoundingClientRect()
    node.fit = Math.min(
      fit,
      available / Math.max(1, box.height),
      stage.clientWidth / Math.max(1, node.scrollWidth),
    )
  }
  for (const node of nodes) node.fittedHeight = node.offsetHeight * node.fit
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
  if (playing) expireHold()
  const time = clamp(clock(), 0, song.duration)
  if (song.libraryId && !manualSync && offset !== sectionAt(time)) sync(sectionAt(time), false)
  const atBreak = !!hold && time >= hold.limit
  if (atBreak !== waiting) {
    waiting = atBreak
    dirty = true
    updateKind()
  }
  if (playing && time >= song.duration) {
    pause()
    base = song.duration
    setEnded(true)
  }
  if(practicing){
    if(playing)scheduleDraw(100)
    return
  }
  const { index, progress } = position(song.lines, time * alignment.tempo + lyricOffset(), prefs.motion)
  const p=atBreak ? 0 : progress
  const layoutChanged = index !== current || dirty
  if (layoutChanged) {
    current = index
    layout(index)
    if (panel.open && $('all')) highlightLyrics()
  }
  if (layoutChanged || previousProgress !== p) {
    previousProgress = p
    const h = stage.clientHeight
    const top = h * 0.395,
      bottom = top + Math.min(h * 0.41, Math.max(innerWidth < 601 ? 137 : 192,
        ...nodes.map(node => node.fittedHeight * 0.88)))
    const size = innerWidth < 601 ? 0.72 : 0.6
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const y = [
        top - (bottom - top) * p,
        bottom - (bottom - top) * p,
        bottom + (bottom - top) * (1 - p),
      ][i]
      const z = [1 - 0.3 * p, size + (1 - size) * p, size][i]
      node.style.transform = `translateY(calc(${y}px - 50%)) scale(${node.fit * z})`
      node.style.opacity =
        prefs.opacity * [Math.max(0, 1 - 1.3 * p), 0.62 + 0.38 * p, 0.62 * Math.max(0, 2 * p - 1)][i]
    }
  }
  const displayTime = scrubTime ?? (waiting ? clamp(runningClock(),0,song.duration) : time)
  if ($('elapsed').textContent !== format(displayTime)) $('elapsed').textContent = format(displayTime)
  $('seek').value = displayTime
  $('seek').style.setProperty('--pct', (displayTime / song.duration) * 100 + '%')
  if (!playing) return
  if (atBreak) {
    scheduleDraw(150)
    return
  }
  const next = song.lines[index + 1]?.time ?? Infinity
  const untilMove = next - time * alignment.tempo - lyricOffset() - Math.min(0.5, next - song.lines[index].time)
  scheduleDraw(p === 1 || untilMove > 0.16 * rate * alignment.tempo ? 100 : 0)
}
new ResizeObserver(invalidate).observe(stage)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && song.lines.length) draw()
})
document.fonts.ready.then(invalidate)
function load(track, at = 0, autoplay = false) {
  setPlaying(false)
  song = track
  resetAlignment()
  $('wrongSong').hidden = !desktop
  updateStar()
  scrubTime = null
  localShift = 0
  seekRevision++
  enableControls(true)
  $('kind').hidden = false
  vocalFailed = false
  driftSample = null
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
  manualSync = false
  offset = 0
  seek(at)
  sync(sectionAt(at), false)
  if (autoplay) play()
}
function bindSelectedMedia(track,media){
  track.mediaTitle=media.title
  track.estimated=!Number.isFinite(media.position)
  mediaShift=0
  mediaState=null
  if(media.duration>0 && media.duration<=36000){
    track.duration=media.duration
    $('duration').textContent=format(track.duration)
    $('seek').max=track.duration
  }
  watchPlayback(true)
}
async function select(track, match = null, autoSignal = null) {
  const signal = open('가사 준비 중', '<p>한글 발음을 만들고 있어요…</p>')
  try {
    const data = parse(track.text, track.duration)
    // Keep the player running to the end of a longer arrangement.
    if(match?.coverId && data.synced && Number.isFinite(match.mediaDuration) && match.mediaDuration>0)
      data.duration=match.mediaDuration
    // A page can take several seconds to load. Never start an old video's text.
    if ((track.source || isBackground()) && match?.coverId) {
      const media = await mediaInfo(signal)
      if (signal.aborted) return
      if (media?.title !== match.coverId) {
        close()
        return
      }
      if (Number.isFinite(media.position)) Object.assign(match, mediaMatch(media))
    }
    const sound = track.readings || (await readings(data.lines, lang, signal))
    if (signal.aborted) return
    setReadings(data.lines, sound)
    if (desktop && window.pywebview?.api?.remember_track) {
      try {
        await timingWrites
        if (signal.aborted) return
        const entry = await window.pywebview.api.remember_track({
          title: track.title, artist: track.artist || '', text: track.text,
          edition: match?.coverKey || match?.coverId || track.edition || '',
          duration: data.duration, source: track.source || '', readings: track.readings || null,
        })
        if (signal.aborted) return
        data.libraryId = entry.id
        data.points = entry.points || []
        data.favorite = !!entry.favorite
        data.edits = JSON.parse(entry.edits)
        applyEdits(data)
      } catch {
        if (signal.aborted) return
        notice('보관함에 저장하지 못했어요.')
      }
    }
    if(isBackground() && (match?.coverId || match?.mediaTitle)){
      const latest=await mediaInfo(signal)
      if(signal.aborted)return
      if(latest?.title!==(match.coverId||match.mediaTitle)){close();wakeRecognition?.();return}
      if(match.coverId && Number.isFinite(latest.position))Object.assign(match,mediaMatch(latest))
    }
    if(autoSignal && (await ottActive() || autoSignal.aborted || signal.aborted)){
      if(!signal.aborted)close()
      return
    }
    if(desktop && !match && !autoSignal){
      const media=await mediaInfo(signal)
      if(signal.aborted)return
      if(sameRecording(track,media)){
        match={...mediaMatch(media),adaptVocals:true}
        if(media.duration>0 && media.duration<=36000)data.duration=media.duration
      }
    }
    const elapsed = match ? (performance.now() - match.start) / 1000 : 0
    load(
      {
        ...track,
        ...data,
        japanese: lang === 'ja' || isJapanese(track) || data.lines.some((l) => l.romanized),
        automaticSelection: !!autoSignal,
        manualSelection:desktop && !autoSignal,
        coverId: match?.coverId,
        mediaTitle: match?.mediaTitle,
        remix: /\b(?:remix|rmx)\b|리믹스|リミックス/i.test(match?.coverId || match?.mediaTitle || track.title),
        fingerprint: match && !match.coverId ? [match.title, match.artist] : null,
        adaptVocals: !match || /\b(?:remix|rmx)\b|리믹스|リミックス/i.test(match.coverId || match.mediaTitle || track.title) || (match.adaptVocals ??
          (!!match.coverId || !!mediaQuery({ title: match.mediaTitle })?.marked)),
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
    if (!signal.aborted) {
      if(isBackground())close()
      else errorBox(e.message)
    }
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
function applyEdits(track) {
  for (const [index, edit] of Object.entries(track.edits || {})) {
    const line = track.lines[index]
    if (line && line.time === edit.time) Object.assign(line, edit)
  }
}
function renderFavorite(star, active) {
  if (!star.firstElementChild) star.innerHTML = icon('favorite-star')
  star.setAttribute('aria-pressed', String(!!active))
  star.title = active ? '즐겨찾기 해제' : '즐겨찾기 추가'
  star.setAttribute('aria-label', star.title)
}
function updateStar() {
  const star = $('favorite')
  star.hidden = !song.libraryId
  renderFavorite(star, song.favorite)
}
async function toggleStar(track) {
  const next = !track.favorite
  try {
    if (!await window.pywebview.api.library_star(track.id, next)) throw Error()
    if (song.libraryId === track.id) {
      song.favorite = next
      updateStar()
    }
    return true
  } catch { notice('즐겨찾기를 저장하지 못했어요.'); return false }
}
$('favorite').onclick = () => toggleStar({ id: song.libraryId, favorite: song.favorite })
$('library').hidden = !desktop
$('library').onclick = () => showLibrary(false)
async function showLibrary(stars) {
  const signal = open('보관함', `<div class="shelfTabs">
    <button class="soft" id="recent" aria-pressed="${!stars}">최근 재생</button>
    <button class="soft" id="stars" aria-pressed="${stars}">즐겨찾기</button></div>
    <p id="shelfInfo">이 PC에서 연 최근 50곡과 즐겨찾기·수정한 곡을 보관해요.</p>
    <div id="shelf"></div>`)
  $('recent').onclick = () => showLibrary(false)
  $('stars').onclick = () => showLibrary(true)
  try {
    const rows = await window.pywebview.api.library_list(stars)
    if (signal.aborted) return
    const shelf = $('shelf'), info = $('shelfInfo'), help = info.textContent
    const updateInfo = () => {
      info.textContent = shelf.children.length ? help :
        stars ? '곡 옆의 별을 눌러 즐겨찾기에 추가하세요.' : '아직 재생한 곡이 없어요.'
    }
    let pendingDelete
    function dropRow(row) {
      const top = panel.scrollTop
      const neighbor = row.nextElementSibling || row.previousElementSibling
      const focused = row.contains(document.activeElement)
      if (row.contains(pendingDelete)) pendingDelete = null
      row.remove()
      if (!pendingDelete) updateInfo()
      if (focused) (neighbor?.firstElementChild || $(stars ? 'stars' : 'recent')).focus({preventScroll:true})
      panel.scrollTop = top
    }
    if (!rows.length) updateInfo()
    for (const item of rows) {
      const row = document.createElement('div')
      row.className = 'shelfRow'
      $('shelf').append(row)
      addRow(row, item.title, item.artist, item.edited ? '수정됨' : '', async () => {
        const track = await window.pywebview.api.library_track(item.id)
        if (!signal.aborted && track) select(track)
      }).title = '가사 열기'
      const star = document.createElement('button')
      renderFavorite(star, item.favorite)
      star.onclick = async () => {
        star.disabled = true
        const ok = await toggleStar(item)
        if (signal.aborted) return
        star.disabled = false
        if (!ok) { info.textContent = '즐겨찾기를 저장하지 못했어요.'; return }
        item.favorite = !item.favorite
        renderFavorite(star, item.favorite)
        if (stars && !item.favorite) dropRow(row)
      }
      const remove = document.createElement('button')
      remove.textContent = '삭제'
      remove.onclick = async () => {
        if (pendingDelete !== remove) {
          if (pendingDelete) pendingDelete.textContent = '삭제'
          pendingDelete = remove
          remove.textContent = '확인'
          $('shelfInfo').textContent = '확인을 누르면 이 곡의 보관 기록과 수정한 가사도 지워져요.'
          return
        }
        remove.disabled = true
        try {
          await window.pywebview.api.library_remove(item.id)
        } catch {
          if (!signal.aborted) {
            remove.disabled = false
            info.textContent = '삭제하지 못했어요. 다시 시도해 주세요.'
          }
          return
        }
        if (song.libraryId === item.id) {
          song.libraryId = null
          updateStar()
        }
        if (!signal.aborted) dropRow(row)
      }
      row.append(star, remove)
    }
  } catch {
    if (!signal.aborted) $('shelfInfo').textContent = '보관함을 열지 못했어요.'
  }
}
function editLine(i) {
  const track = song, line = track.lines[i]
  const signal = open('가사와 발음 수정', `<form id="lineForm" class="stack">
    <label>원문 · ${format(line.time)}<textarea id="editText" class="text" maxlength="1000" required></textarea></label>
    <label>한글 발음<textarea id="editSound" class="text" maxlength="1500"></textarea></label>
    <button type="button" class="soft" id="convertLine">원문에서 발음 다시 만들기</button>
    <p id="editInfo">이 곡의 해당 줄에만 저장돼요. 시간을 유지해요.</p>
    <div class="shelfTabs"><button type="button" class="soft" id="backList">취소</button>
    <button class="primary pill">저장</button></div></form>`)
  $('editText').value = line.text
  $('editSound').value = line.reading || ''
  $('backList').onclick = () => $('list').click()
  $('convertLine').onclick = async () => {
    const text = $('editText').value
    try {
      const [result] = await readings([{text}], lang, signal)
      if (!signal.aborted && $('editText').value === text) $('editSound').value = result.reading || ''
    } catch { if (!signal.aborted) $('editInfo').textContent = '발음을 변환하지 못했어요.' }
  }
  $('lineForm').onsubmit = async e => {
    e.preventDefault()
    const text = $('editText').value.trim(), reading = $('editSound').value.trim()
    if (!text || /[^\p{Script=Hangul}\p{P}\s]/u.test(reading)) {
      $('editInfo').textContent = '원문을 입력하고 발음에는 한글과 문장 부호만 사용해 주세요.'
      return
    }
    const edits = { ...track.edits, [i]: { time: line.time, text, reading } }
    try {
      if (track !== song || !await window.pywebview.api.library_edit(track.libraryId, edits)) throw Error()
      if (track !== song) return
      track.edits = edits
      applyEdits(track)
      invalidate()
      refreshCaptions()
      if (!signal.aborted) $('list').click()
    } catch { if (!signal.aborted) $('editInfo').textContent = '저장하지 못했어요. 다시 시도해 주세요.' }
  }
}
let browseUntil = 0
function highlightLyrics(opening = false) {
  const all = $('all')
  const row = all.children[current]
  if (!row || row.hasAttribute('aria-current')) return
  all.querySelector('[aria-current]')?.removeAttribute('aria-current')
  row.setAttribute('aria-current', 'true')
  if (opening || performance.now() > browseUntil)
    row.scrollIntoView({ block: 'center', behavior: opening ? 'instant' : 'smooth' })
}
$('list').onclick = () => {
  open('전체 가사', '<div id="lyricTools"><button class="soft" id="alignLine" aria-pressed="false">지금 부르는 줄 맞추기</button><button class="soft" id="editMode" hidden>가사·발음 수정</button><button class="soft" id="segments" hidden>구간 싱크</button></div><div id="all"></div><p id="credit" hidden></p>')
  $('segments').hidden = !song.libraryId
  $('segments').onclick = () => {
    open('구간 싱크', '<p>− 또는 +로 맞추면 현재 구간에 저장돼요. 숫자를 누르면 0초로 맞춰요. 직접 조정한 값은 재생 위치를 옮기거나 곡을 다시 시작할 때까지 유지돼요.</p><div id="points"></div><button class="soft" id="returnList">전체 가사로 돌아가기</button>')
    $('returnList').onclick = () => $('list').click()
    const render = () => {
      $('points').replaceChildren()
      if (!song.points.length) $('points').textContent = '저장한 구간이 없어요.'
      song.points.forEach(([at, value], index) => {
        addRow($('points'), format(at) + '부터', (value > 0 ? '+' : '') + value.toFixed(1) + '초', '삭제', () => {
          song.points.splice(index, 1)
          manualSync = false
          saveSections()
          draw()
          refreshCaptions()
          render()
        })
      })
    }
    render()
  }
  let editing = false, matching = false
  $('alignLine').hidden=!desktop
  $('alignLine').onclick=()=>{
    matching=!matching
    $('alignLine').textContent=matching?'줄 선택 취소':'지금 부르는 줄 맞추기'
    $('alignLine').setAttribute('aria-pressed',matching)
    $('heading').textContent=matching?'지금 들리는 줄을 누르세요':'전체 가사'
    $('editMode').disabled=matching
    browseUntil=matching?Infinity:0
  }
  $('editMode').hidden = !song.libraryId
  $('editMode').onclick = () => {
    editing = !editing
    $('alignLine').disabled=editing
    $('editMode').textContent = editing ? '줄 선택 · 취소' : '가사·발음 수정'
    browseUntil = editing ? Infinity : 0
    $('all').classList.toggle('editing', editing)
  }
  if (song.source) {
    $('credit').hidden = false
    $('credit').textContent =
      '가사 출처 · 원문 기여자 · ' +
      decodeURI(song.source) +
      ' · 줄 정리 및 발음 변환 · 문서는 CC BY-NC-SA 2.0 KR, 가사는 별도 저작권이 적용될 수 있어요.'
  }
  browseUntil = 0
  const all = $('all')
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    panel.addEventListener(event, () => { if (!editing && !matching) browseUntil = performance.now() + 5000 },
      { passive: true, signal: request.signal })
  song.lines.forEach((l, i) => {
    const row = document.createElement('button')
    row.textContent = l.text
    row.title = format(l.time) + '로 이동'
    if ($('reading').checked && l.reading && l.reading !== l.text) {
      const reading = document.createElement('span')
      reading.textContent = l.reading
      row.append(reading)
    }
    row.onclick = () => {
      if (matching) {
        clearHold()
        const now=runningClock()
        const last=alignment.manual
        const ratio=last && now-last.at>=8 ? (l.time-last.target)/(now-last.at) : 0
        const adjusted=ratio>=.75 && ratio<=1.3
        if(adjusted)alignment.tempo=ratio
        alignment.manual={at:now,target:l.time}
        watchVocals()
        alignment.shift+=l.time-now*alignment.tempo-lyricOffset()+.01
        close()
        updateKind()
        invalidate()
        draw()
        if(overlayActive)sendCaptions()
        notice(adjusted?'이 재생의 가사 속도까지 맞췄어요.':'이 줄에 맞췄어요. 8초 뒤 다른 줄을 맞추면 속도도 조절돼요.')
        return
      }
      if (editing) return editLine(i)
      jump(i)
      close()
    }
    all.append(row)
  })
  highlightLyrics(true)
}
const pasteHelp = '‘가사 직접 넣기’를 눌러 가사를 붙여넣거나 TXT·LRC 파일을 열어 주세요.'
async function resolveCredit(parts, signal) {
  if (!parts?.[1]) return
  try {
    return await api('credit?' + new URLSearchParams({ first: parts[0], second: parts[1] }), { signal })
  } catch {
    signal.throwIfAborted()
  }
}
let dismissedCover = null
function search(query = '', match = null, message = '', submit = false, imported = []) {
  const repeat = match?.coverId && match.coverId === dismissedCover
  if (repeat) {
    query = ''
    message = ''
    submit = false
  }
  const signal = open(
    match ? '인식한 곡의 가사 찾기' : '노래 검색',
    `
    <form class="row" id="query" autocomplete="off">
      <input class="text" id="term" placeholder="곡명 또는 링크" aria-label="곡명 또는 링크" maxlength="600">
      <input class="text" id="searchArtist" placeholder="가수 (선택)" aria-label="원곡 가수 (선택)" maxlength="180">
      <button class="primary pill">검색</button>
    </form>
    <label class="field genre-field">우선 장르
      <select id="searchGenre">
        <option value="all">전체</option>
        <option value="jp">J-POP</option>
        <option value="kr">K-POP</option>
        <option value="en">영어 팝</option>
        <option value="zh">C-POP</option>
      </select>
    </label>
    <p id="hint"></p>
    <p id="reference" hidden></p>
    <div class="search-options">
    <button class="soft" id="songPage" hidden></button>
    ${match?.coverKey ? '<label class="field switch-field">이 영상에서 선택한 가사 기억하기<input id="rememberCover" type="checkbox" checked></label><button class="soft" id="forgetCover" hidden>저장한 가사 지우기</button>' : ''}
    <div id="results"></div>
    <div class="lyrics-actions">
      <button class="soft" id="importAgain" hidden>현재 곡 다시 찾기</button>
      <button class="soft" id="paste">${icon('file-text')} 가사 직접 넣기</button>
    </div>
    </div>`,
  )
  $('term').value = query
  if (match?.coverKey) {
    const forget = $('forgetCover')
    window.pywebview.api.saved_cover?.(match.coverKey).then(row => {
      if (!signal.aborted && row) forget.hidden = false
    })
    forget.onclick = async () => {
      await window.pywebview.api.forget_cover(match.coverKey)
      forget.hidden = true
      if (!signal.aborted) $('hint').textContent = '이 영상에 저장한 가사를 지웠어요.'
    }
  }
  signal.addEventListener('abort', () => {
    if (match?.coverId) dismissedCover = match.coverId
    $('content').replaceChildren()
  }, { once: true })
  if (repeat) {
    $('importAgain').hidden = false
    $('importAgain').onclick = () => {
      close()
      dismissedCover = null
      $('coverSearch').click()
    }
  }
  $('searchGenre').value = prefs.searchGenre
  $('searchGenre').onchange = (e) => {
    setSearchGenre(e.target.value)
    if ($('results').childElementCount) renderGroups()
  }
  let renderGroups = () => {}
  let suggestedArtist = '', artistEdited=false
  function resetReference() {
    $('query').removeAttribute('aria-busy')
    $('songPage').hidden = true
    $('reference').hidden = true
    $('results').replaceChildren()
  }
  $('term').oninput = () => {
    resetReference()
    if (suggestedArtist && $('searchArtist').value === suggestedArtist)
      $('searchArtist').value = ''
    suggestedArtist = ''
    imported = []
    artistEdited=false
    seq++
  }
  $('searchArtist').oninput = () => {
    artistEdited=true
    resetReference()
    suggestedArtist = ''
    seq++
  }
  $('hint').textContent = message || '곡명, 가수 또는 유튜브 링크를 입력해 주세요.'
  $('paste').onclick = () => paste(match, $('term').value.trim(), $('searchArtist').value.trim())
  $('term').focus()
  let seq = 0
  $('query').onsubmit = (e) => {
    e.preventDefault()
    run(false)
  }
  if (submit) run(false)
  async function run(wikiOnly) {
    let q = $('term').value.trim()
    let artist = $('searchArtist').value.trim()
    const artistOnly = !q && !!artist
    if (artistOnly) {
      q = artist
      artist = ''
    }
    let noLyrics = '일치하는 가사를 찾지 못했어요. 곡명이나 원곡 가수를 확인해 주세요. ' + pasteHelp
    if (artistOnly) noLyrics = '이 가수의 가사를 찾지 못했어요. 곡명을 함께 입력해 보세요.'
    if (!q) {
      $('hint').textContent = '곡명, 가수 또는 유튜브 링크를 입력해 주세요.'
      $('term').focus()
      return
    }
    const token = ++seq
    const stale = () => signal.aborted || seq !== token
    resetReference()
    $('results').scrollTop = 0
    $('query').setAttribute('aria-busy','true')
    $('hint').textContent = '가사를 찾고 있어요…'
    try {
      let videoCredit
      let context = match?.coverId || match?.mediaTitle || match?.title
      if (/^https?:\/\//i.test(q)) {
        const id = youtubeId(q)
        if (id) {
          $('hint').textContent = '유튜브에서 곡 제목을 확인하고 있어요…'
          const video = await api('youtube?video_id=' + id, { signal })
          if (stale()) return
          context = video.title
          videoCredit = video.credit
          const names = videoCredit ? [videoCredit.title] : importTitles(video)
          if (!names.length) {
            $('term').select()
            throw Error('영상 제목에서 곡명을 찾지 못했어요. 링크 대신 원곡 제목을 입력해 주세요.')
          }
          imported = names
          q = names[0].slice(0, 180)
          $('term').value = q
        } else if (q.startsWith('https://namu.wiki/w/')) wikiOnly = true
        else throw Error('곡명이나 유튜브 영상 링크를 입력해 주세요.')
      }
      const bracket = videoCredit || originalCredit(context)
      const inferred = !artistEdited && !artistOnly && !wikiOnly && !artist && (
        (bracket && [bracket.title, bracket.translated].includes(q) ? bracket : null)
        || originalCredit(q) || await resolveCredit(splitPair(q) || (q === imported[0] && imported), signal))
      if (stale()) return
      if (inferred?.title && inferred.artist) {
        q = $('term').value = inferred.title
        suggestedArtist = artist = $('searchArtist').value = inferred.artist
      }
      const explicitCredit = inferred || (suggestedArtist && !artistEdited && artist===suggestedArtist)
      const info = !artistOnly && !wikiOnly && await localSong(q, artist)
      if (stale()) return
      if (info?.page) {
        const button = $('songPage')
        button.hidden = false
        button.textContent = info.title + ' · ' + info.artist + '  —  ' + info.page + '에서 보기 ↗'
        button.onclick = () => window.pywebview.api.open_song_page(info.title, info.artist)
        noLyrics = '곡을 찾았어요. 자동 자막이 없으면 곡 페이지를 확인하거나 가사를 직접 넣어 주세요.'
      }
      let variants = titleVariants(q)
      if (!wikiOnly && !variants.length) {
        const fromVideo = titleVariants(context)
        if (fromVideo.some((v) => normalize(v) === normalize(q))) variants = fromVideo
      }
      const pair = !artist && !variants.length && splitPair(q)
      const terms = pair ? new Set([pair[1], pair[0], pair.join(' '), q])
        : variants.length ? variants : q === imported[0] ? imported : [q]
      const fallback = desktop && !artistOnly
      let found = info?.saved ? [info.saved] : []
      let failure
      if (!wikiOnly && !found.length) {
        const attempts = Array.from(terms, term => [term, artist])
        if (artist && !info?.page) attempts.push([q, ''])
        for (const [term, filter] of attempts) {
          try {
            const params = new URLSearchParams({ q: term.slice(0, 180), expanded: 'true', artist: filter })
            if (artistOnly) params.set('artist_only', 'true')
            const response = await api('search?' + params, { signal })
            if (stale()) return
            failure = null
            const rows = response.tracks ?? response
            if (response.references?.length) {
              const ref = $('reference')
              ref.hidden = false
              ref.textContent = response.references.length > 3
                ? '동명곡이 여러 개예요. 가수 이름으로 좁혀 보세요.'
                : '곡 정보 · ' + response.references.map(r => r.title + ' — ' + r.artist).join(' / ')
              if (response.references.length === 1 && !info?.page) {
                if (imported.includes(term)) imported = [term]
                noLyrics = '곡은 확인했지만 불러올 가사가 없어요. ' + pasteHelp
              }
            }
            found = explicitCredit ? rows.filter(t => (filter && t.creditMatch) || matchesPair(t,term,artist))
              : info?.page && artist ? rows.filter(t => t.creditMatch)
              : artistOnly ? rows
              : pair && term !== q
              ? rows.filter(t => matchesPair(t, ...pair))
              : variants.length || term !== q || imported.includes(term)
                ? rows.filter((t) => t.titleMatch || normalize(t.title) === normalize(term)) : rows
            if (artist && !filter && !artistOnly) {
              const exact = found.filter(t=>matchesPair(t,q,artist))
              if(exact.length)found=exact
              else if(explicitCredit)found=[]
              else if(found.length)found=found.filter(t=>t.titleMatch || normalize(t.title)===normalize(q))
            }
            if (found.length) {
              if (!pair && !artistOnly) $('term').value = q = term
              break
            }
            if (!inferred && response.references?.length === 1 && imported.includes(term) && !variants.length) break
          } catch (e) {
            failure = e
          }
          if (stale()) return
        }
        if (!found.length && !fallback && failure) throw failure
      }
      if (wikiOnly || (!found.length && fallback)) {
        $('hint').textContent = '다른 출처에서 가사를 확인하고 있어요…'
        try {
          const name = inferred ? q : variants.at(-1) || (pair ? pair.join(' ') : q)
          const wikiQuery = info?.page && artist ? info.title + ' ' + info.artist
            : artist && !name.startsWith('https://') ? name + ' ' + artist : name
          found = await wikiRequest(wikiQuery, false, signal)
          if(explicitCredit)found=found.filter(t=>matchesPair(t,q,artist))
        } catch (e) {
          if (stale()) return
          if (wikiOnly) throw Error('이 문서에서 가사를 가져올 수 없어요. ' + pasteHelp)
          throw Error(failure ? '가사 검색에 연결할 수 없어요. ' + pasteHelp : noLyrics)
        }
        if (stale()) return
        if (!found.length) throw Error(failure ? '가사 검색에 연결할 수 없어요. ' + pasteHelp : noLyrics)
      }
      if (!found.length && failure) throw failure
      const groups = rankResults(found, q, artist, prefs.searchGenre)
      $('hint').textContent = found[0]?.viaWiki
        ? '원제로 검색했어요. 가수와 곡을 확인해 주세요.'
        : found[0]?.source
          ? '시간 정보가 없어 곡 길이에 맞춰 자막 시간을 추정해요.'
          : found.length
            ? artist && !found.some(t=>t.artistMatch || matchesPair(t,q,artist) || (explicitCredit && t.creditMatch))
              ? '곡명으로 찾은 결과예요. 원곡 가수를 확인해 주세요.'
              : variants.length
              ? '원제 후보 ‘' + q + '’로 찾았어요. 가수를 확인해 주세요.'
              : groups.length + '곡을 찾았어요. ' + (artistOnly || artist || groups.length < 5
                ? '곡을 고르면 자막을 불러와요.'
                : '원하는 곡이 없으면 가수도 입력하고 다시 검색해 주세요.')
            : noLyrics
      if (!$('reference').hidden && found.length && !found.some(t => t.creditMatch) && !found[0].source)
        $('hint').textContent = '곡 정보와 가수가 일치하는 가사는 찾지 못했어요. 아래 결과에서 가수를 확인해 주세요.'
      const renderResult = (parent, t) =>
        addRow(
          parent,
          t.title,
          t.source ? decodeURI(t.source) : (t.local ? '내 PC에 저장됨 · ' : '') + t.artist + ' · ' + format(t.duration || 0),
          t.source
            ? '일반 가사 · 시간 추정'
            : (isJapanese(t) ? '일본어 · ' : '') + (t.synced ? '싱크 가사' : '일반 가사'),
          async () => {
            if (match?.coverId) {
              const media = await mediaInfo(signal)
              if (stale()) return
              if (media?.title !== match.coverId) {
                $('hint').textContent = '재생 중인 곡이 바뀌었거나 멈췄어요. 다시 재생해 주세요.'
                return
              }
              const chosen = { ...t, duration: t.synced ? t.duration : media.duration || t.duration }
              const active = mediaMatch(media)
              if ($('rememberCover')?.checked && window.pywebview.api.save_song) {
                try {
                  const saved = await window.pywebview.api.save_song(t.title, t.artist, t.text,
                    chosen.duration || 0, !!t.synced, active.coverKey)
                  if (!saved) throw Error()
                  missedTitle = null
                } catch {
                  if (!stale()) notice('이 영상에 가사를 저장하지 못했어요.')
                }
                if (stale()) return
              }
              return select(chosen, active)
            }
            select(t, match)
          },
        )
      renderGroups = (rows = rankResults(found, q, artist, prefs.searchGenre)) => {
        $('results').replaceChildren()
        $('results').scrollTop = 0
        for (const [first, ...others] of rows) {
          renderResult($('results'), first)
          if (!others.length) continue
          const details = document.createElement('details')
          const summary = document.createElement('summary')
          summary.textContent = '다른 버전 ' + others.length + '개'
          details.append(summary)
          for (const t of others) renderResult(details, t)
          $('results').append(details)
        }
      }
      renderGroups(groups)
    } catch (e) {
      if (!stale()) $('hint').textContent = e.message
    } finally {
      if (!stale()) $('query').removeAttribute('aria-busy')
    }
  }
}
function paste(match, suggested = '', singer = '') {
  const signal = open(
    '가사 직접 넣기',
    `<form class="stack" id="manual">
    <input class="text" id="name" placeholder="노래 제목" maxlength="120">
    <input class="text" id="manualArtist" placeholder="가수 (선택)" maxlength="180">
    <input type="file" id="file" accept=".txt,.lrc,text/plain" aria-label="LRC 또는 텍스트 파일">
    <textarea class="text" id="lyrics" placeholder="[00:00.00]첫 번째 가사&#10;[00:05.00]두 번째 가사" maxlength="60000" required></textarea>
    <input class="text" type="number" min="1" max="36000" id="length" placeholder="곡 길이 (초, 선택)">
    <p>시간 표시가 없는 가사는 곡 길이에 맞춰 균등하게 나눠요. 길이를 비워 두면 한 줄당 4초로 계산해요.</p>
    ${desktop ? '<label class="field switch-field">이 PC에 저장하고 다음에 다시 사용<input type="checkbox" id="rememberSong"></label>' : ''}
    <button class="primary pill">자막 만들기</button></form>`,
  )
  $('name').value = (/^https?:/i.test(suggested) ? '' : suggested.slice(0, 120)) || match?.title || ''
  $('manualArtist').value = singer || match?.artist || ''
  if (match?.coverKey && $('rememberSong')) {
    $('rememberSong').checked = true
    $('rememberSong').parentNode.firstChild.textContent = '이 영상에 가사 저장하기'
  }
  $('file').onchange = async () => {
    const f = $('file').files[0]
    if (f && f.size <= 250000) {
      $('lyrics').value = await f.text()
      $('name').value ||= f.name.replace(/\.[^.]*$/, '')
    } else if (f) $('lyrics').placeholder = '250KB 이하의 파일을 선택해 주세요.'
  }
  $('manual').onsubmit = async (e) => {
    e.preventDefault()
    const title = $('name').value.trim(), artist = $('manualArtist').value.trim()
    const text = $('lyrics').value, duration = +$('length').value || match?.mediaDuration || 0
    if ($('rememberSong')?.checked) {
      if (!title) return $('name').focus()
      try {
        const parsed = parse(text, duration)
        if (!await window.pywebview.api.save_song(title, artist, text, parsed.duration, parsed.synced, match?.coverKey || ''))
          throw Error()
        missedTitle = null
      } catch {
        if (!signal.aborted) notice('저장하지 못했어요. 내용을 확인하거나 저장을 끄고 다시 시도해 주세요.')
        return
      }
      if (signal.aborted) return
    }
    select(
      {
        title: title || '내 가사',
        artist: artist || '직접 입력',
        text, duration,
      },
      match,
    )
  }
}
$('reload').onclick = async () => {
  $('reload').disabled = true
  monitor?.abort()
  request?.abort()
  clearTimeout(restartTimer)
  clearTimeout(refreshTimer)
  watching = vocalActive = overlayActive = false
  try {
    await pendingPreferences()
    if (desktop) await window.pywebview?.api?.reset_session?.()
  } finally {
    location.reload()
  }
}
$('search').onclick = () => search()
$('wrongSong').onclick=()=>search(song.title,null,'원곡 제목이나 가수를 바꿔 다시 검색해 주세요.',true)
$('mini').hidden=!desktop
async function miniArtwork(){
  const box=document.querySelector('.cover')
  box.style.backgroundImage=''
  const active=song
  if(!document.body.classList.contains('mini'))return
  const url=await window.pywebview.api.thumbnail(song.coverId||song.mediaTitle||song.title||'')
  if(url && active===song && document.body.classList.contains('mini'))box.style.backgroundImage='url('+url+')'
}
new MutationObserver(miniArtwork).observe($('title'),{childList:true})
$('mini').onclick=async()=>{
  const on=document.body.classList.toggle('mini')
  $('mini').textContent=on?'돌아가기':'미니'
  await window.pywebview.api.mini_player(on)
  miniArtwork()
  invalidate()
}
let practiceController, practiceVoice=null
function leaveStudio(){
  practiceController?.abort()
}
$('leavePractice').onclick=leaveStudio
$('practice').hidden=!desktop
$('practice').onclick=async()=>{
  if(practicing)return
  practicing=true
  const auto=!!monitor, hadOverlay=overlayActive
  const api=window.pywebview.api
  let detached=false, resumeLocal=false
  practiceVoice=null
  const transport={
    read(){
      const time=clamp(clock(),0,song.duration)
      return {time:waiting?clamp(runningClock(),0,song.duration):time,lyric:time*alignment.tempo+lyricOffset(),playing,waiting,ended,
        linked:!!mediaState && !mediaState.lost, lost:!!mediaState?.lost,
        voice:practiceVoice && performance.now()-practiceVoice.stamp<800 ? practiceVoice.on:null}
    },
    at(stamp){
      const base=(stamp-lyricOffset()+offset)/alignment.tempo
      return Math.max(0,(stamp-lyricOffset()+offset-sectionAt(base))/alignment.tempo)
    },
    async toggle(){
      if(mediaState && !mediaState.lost && !prefs.linkPlayback)return false
      await $('play').onclick()
      return true
    },
    async seek(time){
      if(mediaState && !mediaState.lost && !prefs.linkPlayback)return false
      return (await userSeek(time))!==false
    },
    detach(){
      if(detached)return
      detached=true
      resumeLocal=playing
      if(playing)pause()
      watchPlayback(false)
      mediaState=null
      api.practice_meter?.(false)
    }
  }
  const controller=practiceController=new AbortController()
  const page=$('practicePage')
  $('app').hidden=true
  page.hidden=false
  page.scrollTop=0
  $('leavePractice').focus()
  controller.signal.addEventListener('abort',()=>{
    page.hidden=true
    $('practiceBody').replaceChildren()
    $('app').hidden=false
    $('practice').focus()
    practicing=false
    invalidate()
    draw()
    api.practice_meter?.(false)
    practiceVoice=null
    if(detached && resumeLocal && !playing)play()
    watchVocals()
    if(hadOverlay && !overlayActive) showOverlay(false)
    if(auto && !monitor)startAuto()
  },{once:true})
  if(auto)stopAuto(true)
  if(song.lines.length){
    api.practice_meter?.(true)
    watchVocals()
    if(!watching && (song.coverId || song.mediaTitle))watchPlayback(true)
  }
  if(hadOverlay)await hideOverlay()
  if(controller.signal.aborted){if(hadOverlay && !overlayActive)showOverlay(false);return}
  try{await studio(song,$('practiceBody'),controller.signal,song.lines.length?transport:null)}
  catch{controller.abort();notice('연습 모드를 열지 못했어요.')}
}
$('settings').onclick = () => {
  const signal = open(
    '설정',
    `
    <div class="stack">
      ${styleControls}
      ${desktop ? '<button class="soft" id="audioSetup">출력 장치 및 인식 방식</button>' : ''}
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
  if(desktop)settingTabs()
  bindPreferences(close)
  if ($('audioSetup')) $('audioSetup').onclick = () => listen()
  $('lang').value = lang
  $('lang').onchange = async (e) => {
    const next = e.target.value
    e.target.disabled = true
    try {
      const sounds = await readings(song.lines, next, signal)
      if (signal.aborted) return
      lang = next
      setReadings(song.lines, sounds)
      applyEdits(song)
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
window.singlowKey=id=>{
  if(prefs.shortcuts && !panel.open && !practicing && song.lines.length && Object.hasOwn(prefs.keys,id))$(id).click()
}
document.onkeydown = (e) => {
  if(practicing){
    if(e.key==='Escape')leaveStudio()
    return
  }
  if(!prefs.shortcuts)return
  if(!panel.open && !prefs.outsideKeys){
    const key=combo(e), id=Object.keys(prefs.keys).find(k=>prefs.keys[k]===key)
    if(id){e.preventDefault();window.singlowKey(id);return}
  }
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
        <label class="field">자동 인식 <input id="repeat" type="checkbox" checked></label>
        <p>선택한 스피커나 이어폰으로 나가는 모든 소리가 대상이에요. 연속 인식 중에는 곡이 바뀌는지 주기적으로 확인해요. 커버곡 자동 검색이 켜져 있으면 재생 제목과 아티스트에서도 검색어를 가져와요. 원음은 PC에 저장하거나 전송하지 않아요. 곡을 찾기 위해 소리의 특징을 Shazam으로 보내고, 가사를 찾지 못하면 곡명과 가수로 다른 사이트에서도 검색해요.</p>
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
      } else {
        if (monitor) stopAuto()
        identify('pc')
      }
    }
    return
  }
  open(
    '노래 인식',
    `<p class="highlight" id="reason"></p><div class="stack">
    ${navigator.mediaDevices?.getDisplayMedia ? '<button class="primary pill" id="tab">' + icon('monitor-speaker') + ' 유튜브 탭 소리 인식</button>' : '<button class="soft" id="copy">Chrome에서 열 링크 복사</button>'}
    <button class="soft" id="mic">${icon('mic')} 마이크로 인식</button>

    <p>인식할 때만 잠시 소리를 받아요. 앱 서버가 소리에서 특징을 추출해 Shazam에 보내며 녹음은 저장하지 않아요. 곡명과 가수로 가사를 검색해요.</p>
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
    coverKey: JSON.stringify([media.title.trim(), media.artist?.trim() || '', Math.round(media.duration || 0)]),
    mediaDuration: media.duration,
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
  const credit = query.credit || (!query.variants && await resolveCredit(parts, signal))
  if (credit) query.credit = credit
  const timing = mediaMatch(media)
  if (isBackground()) {
    const names = [...new Set([credit?.title, ...(query.variants || []),
      credit?.translated, ...importTitles(media), ...parts.slice(0, credit ? 1 : 2)]
      .filter(t=>t && normalize(t)!==normalize(credit?.artist || media.artist || '')))]
    const attempts = []
    if(!credit && !query.variants && parts.length===2){
      attempts.push([parts[1],parts[0]],[parts[0],parts[1]])
    }
    for (const name of names.slice(0,4)) {
      if (credit?.artist) attempts.push([name,credit.artist])
      attempts.push([name,''])
    }
    for (const [name,artist] of attempts) {
      signal.throwIfAborted()
      if(!isBackground() || !prefs.coverLookup) break
      const local=await localSong(name,artist)
      let chosen=local?.saved
      if(credit && chosen && !matchesPair(chosen,name,credit.artist))chosen=null
      if(!chosen){
        try{
          const params=new URLSearchParams({q:name.slice(0,180),artist,expanded:'true'})
          const response=await api('search?'+params,{signal})
          const rows=(response.tracks||response).filter(t=>{
            if(!credit && artist && !matchesPair(t,name,artist) && !t.creditMatch)return false
            if(credit && !((artist && t.creditMatch) || matchesPair(t,name,credit.artist)))return false
            return t.creditMatch || t.titleMatch || normalize(t.title)===normalize(name)
          })
          chosen=rankResults(rows,name,artist,prefs.searchGenre)[0]?.[0]
        }catch{signal.throwIfAborted()}
      }
      if(chosen){
        const latest=await mediaInfo(signal)
        if(latest?.title!==media.title || !prefs.coverLookup || !isBackground())return
        const session=Number.isFinite(latest.position)?mediaMatch(latest):timing
        if(!session.mediaDuration && chosen.duration && session.offset>=chosen.duration)continue
        return {...session,track:chosen,title:chosen.title,artist:chosen.artist,adaptVocals:true}
      }
    }
    if(isBackground()){
      missedTitle={title:media.title,until:performance.now()+30000}
      return
    }
  }
  const tracks = []
  const find = async (q, expand = false) => {
    const params = new URLSearchParams({ q: q.slice(0, 180), expanded: String(expand) })
    const response = await api('search?' + params, { signal })
    const rows = response.tracks ?? response
    successful++
    tracks.push(...rows)
  }
  let track = credit && (await localSong(credit.title, credit.artist))?.saved
  signal.throwIfAborted()
  if (credit && !track) {
    const params = new URLSearchParams({ q: credit.title, artist: credit.artist, expanded: 'true' })
    try {
      const { tracks: rows } = await api('search?' + params, { signal })
      const exact = rows.filter(t => t.creditMatch || matchesPair(t, credit.title, credit.artist))
      track = rankResults(exact, credit.title, credit.artist)[0]?.[0]
    } catch {
      signal.throwIfAborted()
    }
  }
  // An explicit original credit must not fall through to title-only matching.
  if (credit && !track) return
  if (!track && query.variants) {
    for (const term of query.variants) {
      await Promise.allSettled([find(term, true)])
      signal.throwIfAborted()
      if (!prefs.coverLookup) return
      track = rankResults(tracks.filter(t => t.originalMatch), term)[0]?.[0] ||
        pickVariant(tracks, term, media.duration)
      if (track || tracks.some((t) => normalize(t.title) === normalize(term))) break
    }
  } else if (!track) {
    const combined = parts.slice(0, 2).join(' ')
    await Promise.allSettled([find(combined, marked && parts.length === 1)])
    signal.throwIfAborted()
    track = pickCover(tracks, parts, media.duration, marked)
    if (!track?.synced && parts.length > 1 && prefs.coverLookup) {
      await Promise.allSettled(parts.map((part, i) => find(part, marked && i === 0)))
      signal.throwIfAborted()
      track = pickCover(tracks, parts, media.duration, marked)
    }
  }
  if (marked && !query.variants) {
    const credited = tracks.filter(t => t.creditMatch)
    const artists = new Set(credited.map(t => normalize(t.artist)))
    if (credited.some(t => t.originalMatch))
      track = rankResults(credited.filter(t => t.originalMatch), parts[0])[0][0]
    else if (artists.size === 1) track = pickVariant(credited, credited[0].title, media.duration)
    else if (artists.size > 1 && !track?.creditMatch) track = undefined
  }
  if (
    !tracks.length &&
    successful === (query.variants?.length ?? (parts.length === 1 ? 1 : parts.length + 1))
  ) {
    missedTitle = { title: media.title, until: performance.now() + 90000 }
  }
  if (!track || !prefs.coverLookup) return
  // Avoid selecting a previous video after an ad, skip or pause during the search.
  const current = await mediaInfo(signal)
  if (current?.title !== media.title) return
  const match = Number.isFinite(current.position) ? mediaMatch(current) : timing
  if (!match.mediaDuration && track.duration && match.offset >= track.duration) return
  const similarLength = media.duration && track.duration &&
    Math.abs(media.duration - track.duration) <= Math.max(3, track.duration * 0.02)
  return {
    ...match, title: track.title, artist: track.artist, track,
    adaptVocals: marked || !similarLength,
  }
}
function wikiRequest(query, automatic, signal) {
  return api('wiki', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, automatic }),
  })
}
let lastWikiMiss, wikiRetryAt = 0
async function wikiFallback(parts, signal, media) {
  if (!desktop || !parts?.[0] || signal.aborted) return
  const query = parts.slice(0, 2).filter(Boolean).join(' ').slice(0, 180)
  if (performance.now() < wikiRetryAt) return
  if (lastWikiMiss?.query === query && performance.now() < lastWikiMiss.until) return
  if (media) {
    const current = await mediaInfo(signal)
    if (current?.title !== media.title || !prefs.coverLookup) return
  }
  let rows
  try {
    rows = await wikiRequest(query, true, signal)
  } catch {
    signal.throwIfAborted()
    // Only pause automatic wiki requests. Manual lookup and audio recognition stay available.
    wikiRetryAt = performance.now() + 180000
    return
  }
  signal.throwIfAborted()
  if (rows.length !== 1) {
    lastWikiMiss = { query, until: performance.now() + 180000 }
    return
  }
  const track = rows[0]
  if (media) {
    if (!prefs.coverLookup) return
    const current = await mediaInfo(signal)
    if (!current || current.title !== media.title || !prefs.coverLookup) return
    return {
      ...mediaMatch(current),
      title: track.title,
      artist: track.artist,
      track: { ...track, duration: current.duration },
    }
  }
  return track
}
async function findSong(match, signal) {
  if (match.track) return { best: match.track, name: match.title }
  let name = recognizedTitle(match)
  let artist = match.artist.split(/, | & | feat\./i)[0]
  const pair = splitPair(name)
  const credit = originalCredit(match.title) || await resolveCredit(pair, signal)
  if (credit) {
    name = credit.title
    artist = credit.artist
  } else if (pair && normalize(artist)) {
    if (normalize(pair[1]) === normalize(artist)) name = pair[0]
    else if (normalize(pair[0]) === normalize(artist)) name = pair[1]
  }
  const saved = artist && (await localSong(name, artist))?.saved
  signal.throwIfAborted()
  if (saved) return { best: saved, name }
  let best, failure
  const searches = [
    { q: name.slice(0, 180), artist: artist.slice(0, 180), expanded: 'true' },
    { q: (name + ' ' + artist).slice(0, 180) },
    { q: name.slice(0, 180) },
  ]
  for (const params of searches) {
    try {
      const result = await api('search?' + new URLSearchParams(params), { signal })
      const rows = result.tracks ?? result
      best = pickSong(rows, name, artist) ||
        (artist && result.references?.length === 1 && rows.find(t => t.creditMatch))
      failure = null
    } catch (e) {
      failure = e
    }
    signal.throwIfAborted()
    if (best) break
  }
  signal.throwIfAborted()
  if (!best && match.coverFallback) {
    const cover = await match.coverFallback()
    if (cover) {
      Object.assign(match, cover)
      best = cover.track
    }
  }
  if (!best) {
    const cover = await match.wikiCover?.([name, artist])
    if (cover) {
      Object.assign(match, cover)
      best = cover.track
    } else best = await wikiFallback([name, artist], signal)
    if (best && !cover && match.mediaTitle && prefs.coverLookup) {
      const media = await mediaInfo(signal)
      if (media?.title !== match.mediaTitle) return { best: null, name }
      best.duration = media.duration || match.mediaDuration
    }
  }
  if (!best && failure) throw failure
  return { best, name }
}
function recognizedTitle(match) {
  const parts = coverParts(match.title, true, match.artist)
  return titleVariants(match.title)[0] || (parts.length === 1 && parts[0]) ||
    match.title.replace(/\s*[(（\[].*$/, '').trim() || match.title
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
    if (match) return search(recognizedTitle(match), match, match.artist + ' · ' + e.message)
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
  if (media === undefined && prefs.coverLookup) media = await mediaInfo(signal)
  if (media?.title && prefs.coverLookup && !isMix(media) && bridge.saved_cover) {
    const timing = mediaMatch(media)
    const track = await bridge.saved_cover(timing.coverKey).catch(() => null)
    signal.throwIfAborted()
    const parsed=mediaQuery(media)
    const credit=parsed?.credit || (parsed && !parsed.variants && await resolveCredit(parsed.parts,signal))
    // Leave saved choices intact but skip conflicting namesakes.
    const compatible=!credit || (track && (matchesPair(track,credit.title,credit.artist) || sameRecording(track,media)))
    if (track && compatible && prefs.coverLookup) {
      const current = await mediaInfo(signal)
      if (current?.title && mediaMatch(current).coverKey === timing.coverKey)
        return { ...mediaMatch(current), title: track.title, artist: track.artist, track, adaptVocals: true }
    }
  }
  // Start both paths together. A clear video title can win even if recognition
  // would return a different recording of the backing track.
  const audioResult = bridge
    .capture(captureTarget())
    .catch((e) => ({ error: e.message || '소리 인식에 실패했어요.' }))
  signal.throwIfAborted()
  const query = prefs.coverLookup && !isMix(media) && mediaQuery(media)
  let attempted = false
  const lookup = async () => {
    if (attempted || !query || !prefs.coverLookup) return
    attempted = true
    searching()
    // Keep a slow lyric service from stalling the sound recognition path.
    const timeout = new AbortController()
    const stop = () => timeout.abort()
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, isBackground()?14000:5200)
    try {
      return await findCover(media, query, timeout.signal)
    } catch {
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }
  const wikiCover = async (recognized = []) => {
    if (!query || !prefs.coverLookup) return
    // Alternative spellings describe the same song, not a title/artist pair.
    const parts = query.credit ? [query.credit.title, query.credit.artist]
      : query.variants || query.parts
    const terms = query.variants && !query.credit ? parts.slice(0, 2).map(t => [t]) : [parts]
    for (const term of terms) {
      if (normalize(term.join(' ')) === normalize(recognized.join(' '))) continue
      const result = await wikiFallback(term, signal, media)
      if (result && (!query.credit || matchesPair(result.track,query.credit.title,query.credit.artist))) return result
    }
  }
  if (query && (isBackground() || query.marked || query.parts.length > 1)) {
    const match = await lookup()
    if (match) {
      bridge.cancel()
      return match
    }
  }
  const result = await audioResult
  signal.throwIfAborted()
  if (query?.credit && prefs.coverLookup && !result.error &&
      (normalize(result.title || '') !== normalize(query.credit.title) ||
       normalize(result.artist || '') !== normalize(query.credit.artist))) {
    const original = await lookup() || await wikiCover()
    if (original) return original
    throw Error('원곡과 가수가 일치하는 가사를 찾지 못했어요. 커버곡 찾기에서 확인해 주세요.')
  }
  if (result.error) {
    const cover = await lookup()
    if (cover) return cover
    if ((result.retry || result.busy) && monitor?.signal === signal) {
      const error = Error()
      error.retry = true
      throw error
    }
    if (query && prefs.coverLookup) {
      const wiki = await wikiCover()
      if (wiki) return wiki
      throw Error('재생 제목과 소리로 원곡 가사를 확인하지 못했어요.')
    }
    throw Error(result.error)
  }
  return {
    ...result,
    coverFallback: lookup,
    wikiCover,
    mediaDuration: isMix(media)?null:media?.duration,
    mediaTitle: isMix(media)?null:media?.title,
    start: performance.now() - (Date.now() - result.end) - (result.sampleMs ?? 5000),
  }
}
let monitor = null, wakeRecognition = null
function stopAuto(quiet=false) {
  if (!monitor) return
  driftSample = null
  monitor.abort()
  wakeRecognition = null
  window.pywebview.api.cancel()
  monitor = null
  idle(false)
  $('listen').innerHTML = icon('monitor-speaker') + '자동 인식 시작'
  $('listen').classList.remove('live')
  if(quiet)return
  notice(
    vocalActive ? '곡 인식을 껐어요. 자동 싱크는 자막 설정에서 끌 수 있어요.' : '연속 인식을 껐어요.',
  )
}
// A single fingerprint can point at the wrong repetition of a chorus.
// Require two independent, consistent readings before moving the lyric clock.
function checkAlignment(match) {
  if(fixedSync())return
  const now = performance.now()
  const [title, artist] = song.fingerprint || [song.title, song.artist]
  if (!playing || manualHold || hold || rate !== 1 || !song.synced ||
      !normalize(artist) || normalize(match.artist || '') !== normalize(artist) ||
      normalize(match.title || '') !== normalize(title) ||
      !Number.isFinite(match.offset) || match.offset <= 0 || !Number.isFinite(match.start)) {
    driftSample = null
    return
  }
  const target = match.offset + (now - match.start) / 1000
  const delta = target - runningClock()
  if (Math.abs(delta) < 0.65 || Math.abs(delta) > 15 || target >= song.duration) {
    driftSample = null
    return
  }
  const previous = driftSample
  driftSample = { delta, now }
  if (!previous || now - previous.now > 35000 || Math.abs(previous.delta - delta) > 0.45) return
  driftSample = null
  if (Math.abs(delta) > 2) {
    seek(target)
    if (mediaState && !Number.isFinite(mediaState.position)) mediaShift = null
    return
  }
  base = runningClock()
  anchor = now
  adjustment = delta
  const pos = mediaTime(mediaState)
  if (pos !== null) {
    localShift = 0
    mediaShift = target - pos
  }
  refreshCaptions()
  draw()
}
function realign(match) {
  if (manualHold || (mediaState && !mediaState.playing && !mediaState.lost)) return false
  if (mediaState?.lost) {
    driftSample = null
    mediaState = null
    mediaShift = null
    rate = 1
    watchPlayback(true)
    updateKind()
  }
  if (playing && fixedSync())return true
  if (match.estimated || hold) {if(ended && !playing)play();return true}
  const target = match.offset + (performance.now() - match.start) * rate / 1000
  if (playing && !match.coverId && song.synced) {
    checkAlignment(match)
    return true
  }
  if (playing && Number.isFinite(mediaState?.position)) return true
  if (Math.abs(clock() - target) > 1.5) seek(target)
  if (!playing) play()
  return true
}
function isMix(media) {
  return prefs.mixMode && media && (media.duration>900 ||
    (media.duration>420 && /playlist|노래\s*모음|플레이리스트|메들리|메들레|mix tape|作業用/i.test(media.title)))
}
async function ottActive(){
  if (!prefs.skipOTT || !window.pywebview?.api?.ott_active) return false
  try {return await window.pywebview.api.ott_active(prefs.targetApp || '')}
  catch {return false}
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
    nextAudio = 0,
    lastCheckedSong = null,
    candidateTitle = null, suspendedSong = null, ottPaused=false,
    timer, scheduleId = 0,
    pending = false,
    wake = false
  function schedule(ms) {
    clearTimeout(timer)
    const id = ++scheduleId
    const run = () => {
      if (id === scheduleId && !signal.aborted && !pending) check()
    }
    const bridge = window.pywebview?.api
    if (!bridge?.wait_recognition) timer = setTimeout(run, ms)
    else bridge.wait_recognition(ms).then(run, () => {
      if (!signal.aborted && id === scheduleId) timer = setTimeout(run, ms)
    })
  }
  wakeRecognition = () => {
    nextAudio = 0
    missedTitle = null
    if (pending) {
      wake = true
      return
    }
    schedule(250)
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  async function checkOTT(){
    const blocked=await ottActive()
    if(signal.aborted)return true
    if(blocked){
      if(!ottPaused && song.automaticSelection && !manualHold && !practicing){
        suspendedSong=song
        watchPlayback(false)
        if(playing)pause()
        clearHold()
        setEnded(true)
      }
      ottPaused=true
      nextAudio=0
      lastTitle=candidateTitle=null
      return true
    }
    if(ottPaused){
      ottPaused=false
      nextAudio=0
      missedTitle=null
      $('listen').textContent='● 연속 인식 · 중지'
    }
    return false
  }
  async function check() {
    if (signal.aborted) return
    if (panel.open) {
      schedule(1500)
      return
    }
    pending = true
    wake = false
    let retrying = false
    const revision = playbackRevision
    try {
      if(await checkOTT())return
      const media = (prefs.coverLookup || song.manualSelection) ? await mediaInfo(signal) : null
      if (signal.aborted || panel.open || revision !== playbackRevision) return
      if(song.manualSelection && !song.coverId && !song.mediaTitle && !ended){
        if(!media)return
        if(sameRecording(song,media)){
          bindSelectedMedia(song,media)
          if(Number.isFinite(media.position) && !manualHold)seek(media.position,'linked')
        }else if(playing && !mediaState?.lost){
          // A manual selection may be made before the video starts.
          return
        }
      }
      const expected=song.coverId || song.mediaTitle
      const ad=prefs.skipAds && media && /^(광고|advertisement|sponsored|広告|ad)(?:$|[\s|:·-])/i.test(media.title)
      const changedTitle=media?.title && expected && media.title!==expected
      // A single poll can belong to a notification or a transient browser tab.
      if ((changedTitle || ad) && playing && !manualHold) {
        if (candidateTitle!==media.title) {
          candidateTitle=media.title
          nextAudio=0
          return
        }
        suspendedSong=song
        pause()
        setEnded(true)
        nextAudio=0
        return
      }
      candidateTitle=null
      if (ad) { nextAudio=0; return }
      if (suspendedSong && suspendedSong!==song) suspendedSong=null
      if (expected && media?.title===expected && !manualHold && !playing &&
          (suspendedSong===song || mediaState?.lost) && Number.isFinite(media.position)) {
        // media() reports actively playing sessions only. Resume on their clock.
        const target=media.position+(mediaShift ?? 0)
        if (target>=0 && target<song.duration) {
          suspendedSong=null
          mediaState=null
          watchPlayback(true)
          seek(target,'linked')
          play()
          return
        }
      }
      if(song.manualSelection && expected && (!media || media.title===expected))return
      if (prefs.coverLookup && !media && expected && playing && mediaState?.playing && !isMix({duration:song.duration,title:expected})) return
      if (expected && media?.title===expected && !isMix(media) && !song.coverId && playing) {
        if (Number.isFinite(mediaShift)) verifyCoverClock(media.position)
        return
      }
      if (hold && expireHold()) draw()
      const paused = mediaState && !mediaState.playing && !mediaState.lost && !mediaState.stopped
      // Verify timing without repeating the title lookup or replacing a cover
      // with a different recording picked up by the audio matcher.
      if (media && media.title === song.coverId && !mediaState?.lost && !paused &&
          (!ended || !Number.isFinite(media.position) || media.position > song.duration - 1)) {
        lastTitle = media.title
        verifyCoverClock(media.position)
        if (!playing || fixedSync() || manualHold || hold || !song.synced || rate !== 1 || Number.isFinite(media.position)) return
        if (lastCheckedSong !== song) {
          lastCheckedSong = song
          nextAudio = performance.now() + 10000
        }
        if (performance.now() < nextAudio) return
        nextAudio = performance.now() + 25000
        const result = await window.pywebview.api.capture(captureTarget())
        if (signal.aborted || panel.open || revision !== playbackRevision || song !== lastCheckedSong) return
        const currentMedia = await mediaInfo(signal)
        if (signal.aborted || panel.open || revision !== playbackRevision || currentMedia?.title !== media.title) return
        checkAlignment({
          ...result,
          start: performance.now() - (Date.now() - result.end) - (result.sampleMs ?? 5000),
        })
        if (driftSample) nextAudio = performance.now() + 1000
        return
      }
      if (lastTitle === media?.title && performance.now() < nextAudio) return
      lastTitle = media?.title
      nextAudio = performance.now() + (isMix(media)?9000:25000)
      $('listen').textContent = '곡 검색 중…'
      const searching = () => {
        if (!signal.aborted) $('listen').textContent = '곡 검색 중…'
      }
      const match = await nativeMatch(signal, media || null, searching)
      if(await checkOTT())return
      if(media?.title && isBackground() && (await mediaInfo(signal))?.title!==media.title)return
      searching()
      if (signal.aborted || panel.open || revision !== playbackRevision) return
      if (
        song.lines.length &&
        match.title === (song.fingerprint?.[0] || song.title) &&
        match.artist === (song.fingerprint?.[1] || song.artist) &&
        song.coverId === match.coverId
      ) {
        if (!realign(match)) return
        if (driftSample) nextAudio = performance.now() + 1000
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
      if(await checkOTT() || revision!==playbackRevision || panel.open)return
      await select(best, match, signal)
      nextAudio = performance.now() + 10000
    } catch (e) {
      retrying = !!e.retry
      if (retrying) nextAudio = 0
      if (e.message && !signal.aborted && !panel.open && revision === playbackRevision &&
          !(mediaState && !mediaState.playing && !mediaState.lost)) notice(e.message)
    } finally {
      pending = false
      if (!signal.aborted) {
        if (wake || (revision !== playbackRevision && !playing)) nextAudio = 0
        $('listen').textContent = ottPaused ? 'OTT 시청 중 · 인식 대기' : retrying && !panel.open ? '곡 검색 중…' : '● 연속 인식 · 중지'
        schedule(ottPaused ? 1500 : wake ? 250 : !nextAudio ? 1000 : prefs.coverLookup ? 1200 : Math.max(2000, nextAudio - performance.now()))
      }
    }
  }
  check()
}
if (desktop) {
  document.body.classList.add('desktop')
  $('coverSearch').hidden = false
  $('coverSearch').onclick = async () => {
    const signal = open('커버곡 찾기', '<p>재생 중인 영상 제목을 확인하고 있어요…</p>')
    const media = await mediaInfo(signal)
    if (signal.aborted) return
    const parts = importTitles(media)
    if (!parts.length) {
      search('', null, '영상 제목을 읽지 못했어요. 유튜브 링크나 원곡 제목을 입력해 주세요.')
      return
    }
    search(parts[0], mediaMatch(media), '', true, parts)
  }
  $('microphone').hidden = true
  $('listen').innerHTML = icon('monitor-speaker') + '자동 인식 시작'
  $('listen').title = '스피커 또는 이어폰에서 재생되는 소리 인식'
  $('listen').onclick = () => (monitor ? stopAuto() : startAuto())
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
  if(practicing)return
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
  const useSections = song.libraryId && !manualSync
  return {
    lines: song.lines.map(({ time, text, reading }) => ({
      time,
      text,
      reading: $('reading').checked ? reading : '',
    })),
    position: runningClock(),
    adjustment: adjustment - appliedAdjustment(elapsedTime()),
    limit: hold?.limit ?? null,
    release: hold ? holdDeadline() : null,
    rate,
    tempo: alignment.tempo,
    offset: lyricOffset() - (useSections ? offset : 0),
    sections: useSections ? song.points : [],
    ended,
    font:prefs.font, reverseText:prefs.reverseText, fade:prefs.fade,
    posX:prefs.posX,posY:prefs.posY,hideFull:prefs.hideFull,
    playing,
    duration: song.duration,
    colors: [prefs.original, prefs.reading],
    display: prefs.display,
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
function integrateSettings(){
  if(!desktop || !window.pywebview?.api)return
  const keys=prefs.shortcuts&&prefs.outsideKeys?prefs.keys:{}
  if(previousKeys!==JSON.stringify(keys)){
    previousKeys=JSON.stringify(keys)
    window.pywebview.api.set_keys?.(keys).then(failed=>{
      if($('keyStatus'))$('keyStatus').textContent=failed.length?'다른 앱에서 사용 중 · '+failed.join(', '):''
      if(failed.length)notice('등록하지 못한 단축키 · '+failed.join(', '))
    })
  }
  if(lastApp!==prefs.targetApp){
    lastApp=prefs.targetApp
    window.pywebview.api.cancel?.()
    watchVocals(true)
    pendingPreferences().then(()=>{if(watching)watchPlayback(true);wakeRecognition?.()})
  }
}
window.addEventListener('captionstyle', () => {
  integrateSettings()
  if (!prefs.coverLookup) missedTitle = null
  if (!prefs.vocalSync) {
    vocalFailed = false
    if (hold) clearHold()
  }
  watchVocals()
  if (song) updateKind()
  invalidate()
  refreshCaptions()
})
function enableControls(enabled) {
  for (const id of ['play', 'prev', 'next', 'seek', 'list', 'minus', 'plus', 'offset', 'resync'])
    $(id).disabled = !enabled
}
function idle(running) {
  if (song.lines.length || !desktop) return
  $('title').textContent = running ? '자동 인식 중' : '재생 대기'
  $('waitingInfo').textContent = running
    ? '곡을 찾으면 화면 아래에 투명 자막이 떠요.'
    : '자동 인식을 시작하거나 곡 제목을 검색해 주세요.'
}
enableControls(false)
idle(false)
if (desktop)
  preferencesReady.then(() => {
    if (window.pywebview?.api?.window_action) setupFrame()
    integrateSettings()
    if (prefs.autoUpdate && window.pywebview?.api?.update_status) followUpdates()
    dictionary().catch(()=>{})
    window.pywebview?.api?.is_background?.().then(window.singlowBackground)
    if (prefs.autoListen && window.pywebview?.api?.capture) startAuto()
  })

// The native workers keep running even when this compact progress panel is dismissed.
async function followUpdates() {
  const card = document.createElement('aside')
  card.className = 'update-flight'
  card.setAttribute('aria-label','자동 업데이트')
  card.innerHTML = `<header><span aria-hidden="true">${[12,24,34,19,10].map((n,i)=>
    `<i style="height:${n}px;animation-delay:-${i*.17}s"></i>`).join('')}</span>
    <strong>Singlow</strong><button aria-label="진행 상황 숨기기">×</button></header>`
  let dismissed = false
  function closeCard() {
    dismissed = true
    card.classList.add('depart')
    setTimeout(()=>card.remove(),350)
  }
  card.querySelector('button').onclick = closeCard
  const labels = {app:'앱', songs:'곡 정보', voice:'음성 인식'}
  const rows = new Map()
  let attempts = 0
  while (!dismissed) {
    let jobs
    try { jobs = (await window.pywebview.api.update_status()).jobs }
    catch { closeCard(); return }
    if (!jobs || dismissed) return
    let active = false
    for (const [key, label] of Object.entries(labels)) {
      const job = jobs[key]
      if (!job || job.phase === 'idle') continue
      const {phase, tag, received, total} = job
      if (phase === 'check') { active = true; continue }
      if (!rows.has(key)) {
        const row = document.createElement('div')
        row.innerHTML = '<b role="status"></b><output aria-live="off"></output><div role="progressbar"><i></i></div>'
        row.lastElementChild.setAttribute('aria-label',label+' 업데이트')
        card.append(row)
        rows.set(key,row)
      }
      const row = rows.get(key)
      const [message, amount, bar] = row.children
      const subject = tag ? 'Singlow '+tag : label
      const downloading = phase === 'download'
      const percent = downloading ? Math.floor(received*100/total) : 100
      const title = {
        download:subject+' 다운로드 중',
        verify:subject+' 파일 확인 중',
        ready:key === 'app' ? tag+' 준비 완료 · 다음 실행 때 적용돼요' : label+' 업데이트 완료',
        failed:label+' 업데이트 실패 · 다음 실행 때 다시 시도해요',
      }[phase]
      if (message.textContent !== title) message.textContent = title
      row.dataset.phase = phase
      amount.textContent = downloading ? percent+'%' : phase === 'ready' ? '✓' : ''
      if (downloading || phase === 'ready') {
        bar.setAttribute('aria-valuenow',percent)
        bar.firstElementChild.style.width = percent+'%'
      } else bar.removeAttribute('aria-valuenow')
      if (downloading || phase === 'verify') active = true
    }
    if (rows.size && !card.isConnected) document.body.append(card)
    // Allow the first loaded event to start the desktop workers.
    if (!active && (rows.size || ++attempts >= 12)) {
      if (rows.size) setTimeout(closeCard,3500)
      return
    }
    await new Promise(resolve=>setTimeout(resolve,rows.size ? 120 : 200))
  }
}

function setupFrame() {
  const tools = $('windowTools')
  const send = action => window.pywebview.api.window_action(action)
  tools.hidden = false
  document.body.classList.add('borderless')
  const zoom = tools.querySelector('[data-action=maximize]')
  async function refreshFrame() {
    const max = await send('state')
    document.body.classList.toggle('window-max',max)
    zoom.title = max ? '이전 크기로 복원' : '최대화'
    zoom.setAttribute('aria-label',zoom.title)
    zoom.querySelector('path').setAttribute('d',max?'M2 5h9v9H2z M5 5V2h9v9h-3':'M3 3h10v10H3z')
  }
  tools.querySelectorAll('button').forEach(b=>b.onclick=()=>send(b.dataset.action))
  let refreshTimer
  window.addEventListener('resize',()=>{
    clearTimeout(refreshTimer)
    refreshTimer=setTimeout(refreshFrame,100)
  })
  refreshFrame()
  for (const edge of ['w','e','n','s','nw','ne','sw','se']) {
    const grip = document.createElement('div')
    grip.className = 'resize-edge '+edge
    grip.style.cursor = edge+'-resize'
    grip.onmousedown = e=>{
      if (e.button===0) {e.preventDefault();send(edge)}
    }
    document.body.append(grip)
  }
  let drag
  function movable(e) {
    return e.button===0 && !panel.open && !document.fullscreenElement &&
      e.target.closest('#app,#practicePage') &&
      !e.target.closest('button,input,label,textarea,select,a,canvas,audio,video,[contenteditable],#cueList,#tools,#takes')
  }
  document.addEventListener('mousedown',e=>{
    drag = null
    if (!movable(e)) return
    e.preventDefault()
    if (e.detail===2) { if (!document.body.classList.contains('mini')) send('maximize'); return }
    drag = [e.screenX,e.screenY]
  })
  document.addEventListener('mousemove',e=>{
    if (!drag || !(e.buttons&1) || Math.hypot(e.screenX-drag[0],e.screenY-drag[1])<4) return
    drag=null
    send('move')
  })
  document.addEventListener('mouseup',()=>{drag=null})
  window.addEventListener('blur',()=>{drag=null})
}
preferencesReady.then(()=>startLandscape(prefs,isBackground))
