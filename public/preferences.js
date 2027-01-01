const $ = (id) => document.getElementById(id)
const desktop = location.hash === '#desktop'
const palettes = {
  mist: ['#eceae4', '#c2cfd8'],
  sand: ['#ede8df', '#dac8af'],
  sage: ['#e6ebe6', '#bcd1c5'],
  lilac: ['#ece8ef', '#cec4dc'],
}
const defaults = {
  display: 'primary',
  original: palettes.mist[0],
  reading: palettes.mist[1],
  outline: '#242936',
  weight: 2,
  shadow: false,
  opacity: 0.94,
  scale: 1,
  readingScale: 1,
  dim: 16,
  contrast: true,
  autoListen: true,
  linkPlayback: true,
  autoUpdate: true,
  searchGenre: 'all',
  coverLookup: true,
  wikiLookup: true,
  vocalSync: true,
  motion: 250,
}
export const prefs = { ...defaults }
const key = 'singlow.captions.v1'
const hex = /^#[0-9a-f]{6}$/i
let writes = Promise.resolve()
export const pendingPreferences = () => writes
let loaded = false
let ready
export const preferencesReady = new Promise((resolve) => {
  ready = resolve
})

function serialize() {
  const snapshot = { ...prefs }
  writes = writes
    .then(async () => {
      if (desktop) await window.pywebview.api.save_preferences(snapshot)
      else localStorage.setItem(key, JSON.stringify(snapshot))
      if ($('saveState')) $('saveState').textContent = '자동 저장됨'
    })
    .catch(() => {
      if ($('saveState')) $('saveState').textContent = '저장 실패 · 이번 실행에만 적용'
    })
}

const genres = ['all', 'jp', 'kr', 'en', 'zh']
export function setSearchGenre(value) {
  if (!genres.includes(value)) return
  prefs.searchGenre = value
  serialize()
}

export async function loadPreferences() {
  if (loaded) return
  if (desktop && !window.pywebview?.api?.load_preferences) return
  loaded = true
  try {
    const data = desktop
      ? await window.pywebview.api.load_preferences()
      : JSON.parse(localStorage.getItem(key))
    for (const [k, value] of Object.entries(defaults)) {
      if (typeof data?.[k] !== typeof value) continue
      if (k === 'searchGenre') {
        if (!genres.includes(data[k])) continue
      } else if (k === 'display') {
        if (!/^(primary|DISPLAY\d+)$/.test(data[k])) continue
      } else if (typeof value === 'string' && !hex.test(data[k])) continue
      prefs[k] = data[k]
    }
    if (typeof data?.readingScale !== 'number') prefs.readingScale = prefs.scale
  } catch {
    /* A corrupt or missing preference file should never prevent playback. */
  }
  apply()
  if ($('styleControls')) syncForm()
  ready()
}

function apply() {
  const style = document.documentElement.style
  for (const [name, value] of Object.entries({
    ink: prefs.original,
    phonetic: prefs.reading,
    stroke: prefs.outline,
    'stroke-width': prefs.weight / 20 + 'em',
    'caption-opacity': prefs.opacity,
    scale: prefs.scale,
    'reading-scale': prefs.readingScale,
    dim: prefs.dim / 100,
    'caption-shadow': prefs.shadow ? 'drop-shadow(0 .075em .07em rgba(0,0,0,.70))' : 'none',
  }))
    style.setProperty('--' + name, value)
  $('smaller').disabled = Math.max(prefs.scale, prefs.readingScale) <= 0.7
  $('larger').disabled = Math.min(prefs.scale, prefs.readingScale) >= 1.5
  window.dispatchEvent(new Event('captionstyle'))
}
apply()
window.addEventListener('pywebviewready', loadPreferences, { once: true })
loadPreferences()

export function resizeCaptions(delta) {
  for (const key of ['scale', 'readingScale']) {
    prefs[key] = Math.min(150, Math.max(70, Math.round(prefs[key] * 100) + delta)) / 100
  }
  apply()
  serialize()
}

const fields = { original: '원문 글자색', reading: '한글 발음색', outline: '테두리색' }
const colorControl = ([id, title]) => `
  <div class="color-field">
    <label for="${id}Color">${title}</label>
    <div class="color-box">
      <input type="color" id="${id}Color" title="${title} 선택">
      <input type="text" id="${id}Hex" aria-label="${title} HEX" spellcheck="false" maxlength="7" autocomplete="off">
    </div>
  </div>`
const ranges = {
  motion: ['전환 시간', 100, 500, 50, 'ms', 1],
  weight: ['테두리 두께', 0, 4, 1, 'px', 1],
  strength: ['글자 불투명도', 55, 100, 1, '%', 100, 'opacity'],
  size: ['원문 크기', 70, 150, 5, '%', 100, 'scale'],
  readingSize: ['한글 발음 크기', 70, 150, 5, '%', 100, 'readingScale'],
  shade: ['배경 어둡게', 0, 80, 1, '%', 1, 'dim'],
}
function slider(id) {
  const [title, min, max, step] = ranges[id]
  return `<label class="adjust">${title}<input type="range" min="${min}" max="${max}" step="${step}" id="${id}"><output for="${id}" id="${id}Value"></output></label>`
}
export const styleControls = `
  <div id="styleControls">
    <div class="pref-column">
    <div class="tone-preview"><strong id="previewText"></strong><span id="previewReading"></span></div>
    ${slider('size')}${slider('readingSize')}${slider('motion')}
    <small class="timing-tip">전환 시간이 짧을수록 다음 줄이 빠르게 올라와요.</small>
    </div><div class="pref-column">
    <label class="field">자막 색감<select id="tone">
      <option value="custom" disabled>직접 선택</option>
      <option value="mist">안개빛 회청색</option><option value="sand">따뜻한 베이지</option><option value="sage">세이지 그린</option><option value="lilac">옅은 라일락</option></select></label>
    <div class="color-fields">${Object.entries(fields).map(colorControl).join('')}</div>
    ${slider('weight')}
    <label class="field switch-field">글자 그림자<input id="shadow" type="checkbox"></label>
    ${slider('strength')}</div>
    <div class="auto-options">${
      desktop
        ? `<label class="field">자막 모니터<select id="captionDisplay"><option value="primary">Windows 주 모니터</option></select></label>
    <label class="field switch-field"><span>앱 시작 시 연속 인식<small>다음 실행부터 재생 중인 곡을 자동으로 찾아요.</small></span><input id="autoListen" type="checkbox"></label>
    <label class="field switch-field"><span>재생 앱 연동 · 실험 기능<small>재생 바, 가사 줄 이동과 재생·일시정지를 지원하는 앱에 함께 적용해요.</small></span><input id="linkPlayback" type="checkbox"></label>
    <label class="field switch-field"><span>커버곡 자동 검색<small>소리 인식과 함께 Windows 재생 제목·아티스트에서 추린 검색어를 LRCLIB에 보내요.</small></span><input id="coverLookup" type="checkbox"></label>
    <label class="field switch-field"><span>추가 가사 검색<small>기본 검색에서 가사를 찾지 못하면 나무위키에서 곡명과 가수 이름으로 검색해요.</small></span><input id="wikiLookup" type="checkbox"></label>
    <label class="field switch-field"><span>자동 업데이트<small>앱을 켤 때 GitHub에서 새 버전을 확인하고 다음 실행 때 적용해요.</small><small id="updateStatus"></small></span><input id="autoUpdate" type="checkbox"></label>
    <label class="field switch-field"><span>자동 싱크 · 베타<small>커버곡의 보컬을 감지해 첫 가사와 간주 뒤의 시작 시점을 맞춰요.</small></span><input id="vocalSync" type="checkbox"></label>
    <label class="field switch-field"><span>배경에 맞춰 투명 자막 색 조절<small>기기에서만 밝기를 확인해요. 끄면 지정한 색을 유지해요.</small></span><input id="contrast" type="checkbox"></label>`
        : ''
    }</div>
    <div class="pref-actions"><button id="resetStyle">기본값으로</button><span id="saveState" role="status">변경 시 자동 저장</span><button id="done" class="primary pill">완료</button></div>
  </div>`
export const shadeControl = slider('shade')

const switches = ['shadow', 'autoListen', 'linkPlayback', 'autoUpdate', 'contrast', 'coverLookup', 'wikiLookup', 'vocalSync']
function syncForm() {
  if ($('captionDisplay')) $('captionDisplay').value = prefs.display
  for (const id of Object.keys(fields)) {
    $(id + 'Color').value = prefs[id]
    $(id + 'Hex').value = prefs[id].toUpperCase()
    $(id + 'Hex').removeAttribute('aria-invalid')
  }
  $('tone').value =
    Object.keys(palettes).find(
      (k) => palettes[k][0] === prefs.original && palettes[k][1] === prefs.reading,
    ) || 'custom'
  for (const [id, [, , , , unit, factor, prop = id]] of Object.entries(ranges)) {
    const n = Math.round(prefs[prop] * factor)
    $(id).value = n
    $(id + 'Value').value = n === 0 && id === 'weight' ? '없음' : n + unit
  }
  for (const id of switches) if ($(id)) $(id).checked = prefs[id]
}

export function bindPreferences(close) {
  function update(save = true) {
    apply()
    syncForm()
    if (save) serialize()
  }
  syncForm()
  const display = $('captionDisplay')
  if (display) {
    const info = $('updateStatus')
    async function refresh() {
      if (!info.isConnected || !window.pywebview?.api?.update_status) return
      const {version, status} = await window.pywebview.api.update_status()
      info.textContent = [version, status].filter(Boolean).join(' · ')
      if (status === '업데이트 확인 중') setTimeout(refresh, 1500)
    }
    refresh()
    display.onchange = () => {
      prefs.display = display.value
      update()
    }
    window.pywebview?.api?.displays?.().then((screens) => {
      if (!display.isConnected) return
      for (const screen of screens) {
        const name = screen.id.replace('DISPLAY', '모니터 ')
        const label = name + (screen.primary ? ' (주)' : '') + ' · ' + screen.width + '×' + screen.height
        display.add(new Option(label, screen.id))
      }
      if (prefs.display !== 'primary' && !screens.some(s => s.id === prefs.display))
        display.add(new Option('연결 끊김 · 주 모니터 사용', prefs.display))
      display.value = prefs.display
    }).catch(() => { display.value = 'primary' })
  }
  $('tone').onchange = (e) => {
    ;[prefs.original, prefs.reading] = palettes[e.target.value]
    update()
  }
  for (const id of Object.keys(fields)) {
    const picker = $(id + 'Color'),
      code = $(id + 'Hex')
    picker.oninput = () => {
      prefs[id] = picker.value
      update(false)
    }
    picker.onchange = () => {
      prefs[id] = picker.value
      update()
    }
    const commit = () => {
      const value = '#' + code.value.replace(/^#/, '').toLowerCase()
      if (hex.test(value)) {
        prefs[id] = value
        update()
      } else syncForm()
    }
    code.onfocus = () => code.select()
    code.oninput = () => {
      const value = '#' + code.value.replace(/^#/, '').toLowerCase()
      code.setAttribute('aria-invalid', String(!hex.test(value)))
      if (hex.test(value)) {
        prefs[id] = value
        picker.value = value
        apply()
      }
    }
    code.onchange = commit
    code.onkeydown = (e) => {
      if (e.key === 'Enter') code.blur()
    }
  }
  for (const [id, [, , , , , factor, prop = id]] of Object.entries(ranges)) {
    $(id).oninput = (e) => {
      prefs[prop] = +e.target.value / factor
      update(false)
    }
    $(id).onchange = serialize
  }
  for (const k of switches) {
    if ($(k))
      $(k).onchange = (e) => {
        prefs[k] = e.target.checked
        update()
      }
  }
  $('resetStyle').onclick = () => {
    Object.assign(prefs, defaults, {
      autoListen: prefs.autoListen,
      linkPlayback: prefs.linkPlayback,
      autoUpdate: prefs.autoUpdate,
      searchGenre: prefs.searchGenre,
      coverLookup: prefs.coverLookup,
      wikiLookup: prefs.wikiLookup,
      vocalSync: prefs.vocalSync,
    })
    update()
  }
  $('done').onclick = close
}
