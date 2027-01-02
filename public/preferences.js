const $ = (id) => document.getElementById(id)
const desktop = location.hash === '#desktop'
const palettes = {
  mist: ['#eceae4', '#c2cfd8'],
  sand: ['#ede8df', '#dac8af'],
  sage: ['#e6ebe6', '#bcd1c5'],
  lilac: ['#ece8ef', '#cec4dc'],
}
const defaults = {
  tray:true, startup:false, shortcuts:true, outsideKeys:false, skipAds:true, skipOTT:true, mixMode:true,
  hideFull:false, reverseText:false, fade:true, posX:.5, posY:.98, font:'', targetApp:'',
  keys:{overlay:'Ctrl+Alt+S',minus:'Ctrl+Alt+Left',plus:'Ctrl+Alt+Right',resync:'Ctrl+Alt+R',play:'Ctrl+Alt+Space'},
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
  landscape: 'auto',
  searchGenre: 'all',
  coverLookup: true,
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

export function serialize() {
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
      if (k === 'keys' && data[k]) {
        prefs.keys = {...defaults.keys,...data[k]}
        continue
      } else if (k === 'targetApp' || k === 'font') {
        prefs[k]=data[k]
        continue
      } else if (k === 'landscape') {
        if (!['auto','dawn','day','sunset','night','none'].includes(data[k])) continue
      } else if (k === 'searchGenre') {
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
  style.setProperty('--custom-font',prefs.font ? JSON.stringify(prefs.font)+', Pretendard' : 'Pretendard')
  document.body.classList.toggle('reverseText',prefs.reverseText)
  document.body.classList.toggle('softFade',prefs.fade)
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
    <label class="field switch-field"><span>커버곡 자동 검색<small>재생 중인 영상에서 원곡을 찾아요. 창을 숨기면 가장 잘 맞는 가사를 자동으로 띄워요.</small></span><input id="coverLookup" type="checkbox"></label>
    <label class="field switch-field"><span>자동 업데이트<small>앱을 켤 때 새 버전을 확인하고 자동으로 업데이트해요.</small><small id="updateStatus"></small></span><input id="autoUpdate" type="checkbox"></label>
    <label class="field switch-field"><span>자동 싱크 · 베타<small>커버곡의 첫 보컬을 확인해요. 다시 감지하려면 ‘다시 맞추기’를 누르세요.</small></span><input id="vocalSync" type="checkbox"></label>
    <label class="field switch-field"><span>배경에 맞춰 투명 자막 색 조절<small>기기에서만 밝기를 확인해요. 끄면 지정한 색을 유지해요.</small></span><input id="contrast" type="checkbox"></label>`
        : ''
    }</div>
    <div class="pref-actions"><button id="resetStyle">기본값으로</button><span id="saveState" role="status">변경 시 자동 저장</span><button id="done" class="primary pill">완료</button></div>
  </div>`
export const shadeControl = slider('shade')

const switches = ['shadow', 'autoListen', 'linkPlayback', 'autoUpdate', 'contrast', 'coverLookup',  'vocalSync','tray','startup','shortcuts','outsideKeys','skipAds','skipOTT','mixMode','hideFull','reverseText','fade']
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
    if (save) serialize()
    apply()
    syncForm()
  }
  syncForm()
  const display = $('captionDisplay')
  if (display) {
    const info = $('updateStatus')
    async function refresh() {
      if (!info.isConnected || !window.pywebview?.api?.update_status) return
      const {version, status, songs} = await window.pywebview.api.update_status()
      info.textContent = [version, status, songs].filter(Boolean).join(' · ')
      if (songs === '곡 정보 확인 중' || status === '업데이트 확인 중' || status.includes('받는 중')) setTimeout(refresh, 1500)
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
      $(k).onchange = async (e) => {
        if(k==='startup'){
          try{await window.pywebview.api.set_startup(e.target.checked)}
          catch{e.target.checked=prefs.startup;$('saveState').textContent='자동 실행 변경 실패';return}
        }
        prefs[k] = e.target.checked
        update()
      }
  }
  $('resetStyle').onclick = () => {
    Object.assign(prefs, defaults, {
      ...Object.fromEntries(['tray','startup','shortcuts','outsideKeys','keys','skipAds','skipOTT','mixMode','targetApp'].map(k=>[k,prefs[k]])),
      autoListen: prefs.autoListen,
      linkPlayback: prefs.linkPlayback,
      autoUpdate: prefs.autoUpdate,
      searchGenre: prefs.searchGenre,
      coverLookup: prefs.coverLookup,
      vocalSync: prefs.vocalSync,
    })
    update()
    if($('font')) $('font').value=prefs.font
    if($('landscape')) $('landscape').value=prefs.landscape
    if($('anchorDot')) moveDot()
  }
  $('done').onclick = close
  if(desktop) bindTabs(update)
}
export function settingTabs(){
  const root=$('styleControls')
  const titles=['기본','오디오','자막','그래픽','단축키']
  const toggle=(id,name,hint='')=>'<label class="field switch-field"><span>'+name+'<small>'+hint+'</small></span><input type="checkbox" id="'+id+'"></label>'
  const pages=titles.map((title,i)=>{
    const p=document.createElement('div')
    p.className='settingPage'
    p.hidden=i!==0
    return p
  })
  const nav=document.createElement('nav')
  nav.id='prefTabs'
  titles.forEach((title,i)=>{
    const b=document.createElement('button')
    b.textContent=title
    b.setAttribute('aria-pressed',!i)
    b.onclick=()=>{
      pages.forEach((p,k)=>{p.hidden=i!==k;nav.children[k].setAttribute('aria-pressed',k===i)})
      $('panel').scrollTop=0
    }
    nav.append(b)
  })
  const [general,audio,subs,look,keys]=pages
  const move=(p,...ids)=>ids.forEach(id=>p.append($(id).closest('label')||$(id)))
  move(general,'autoListen','coverLookup','autoUpdate')
  general.insertAdjacentHTML('beforeend',toggle('tray','닫으면 트레이에서 계속 실행','작업 표시줄의 Singlow 아이콘을 더블클릭해 다시 열어요.')+
    toggle('startup','Windows 시작 시 실행')+
    '<div class="shelfTabs"><button id="backup">백업</button><button id="restore">복원</button><button id="clearCache">캐시 정리</button></div><small id="disk"></small><button class="soft" id="changes">버전과 변경 내역</button><p hidden id="releaseInfo">1.4 · 노래 연습, 펜 메모, 내 녹음, 앱별 인식과 단축키 추가</p>')
  audio.innerHTML='<label class="field">인식할 앱<select id="targetApp"><option value="">PC 전체 소리</option></select></label><small id="appHelp">실행 중인 앱을 선택하세요. 브라우저는 여러 탭 소리가 함께 포함돼요.</small>'
  move(audio,'linkPlayback','vocalSync')
  audio.insertAdjacentHTML('beforeend',toggle('skipAds','광고 중 자막 잠시 숨기기','제목에 광고로 표시된 항목을 감지해요.')+
    toggle('skipOTT','OTT 시청 중 자동 인식 쉬기','크롬·엣지 창 제목에 넷플릭스, 티빙 등 서비스 이름이 보이면 배경음악 인식을 쉬어요. 음악 탭으로 돌아오면 다시 시작해요.')+
    toggle('mixMode','노래 모음에서 곡 변경 확인','긴 영상에서는 재생 소리를 주기적으로 다시 인식해요.'))
  audio.append($('audioSetup'))
  move(subs,'captionDisplay','size','readingSize','lang')
  subs.insertAdjacentHTML('beforeend',toggle('reverseText','한글 발음을 위에 표시')+toggle('hideFull','다른 앱이 전체 화면일 때 자막 숨기기')+
    '<div id="positionBox"><button id="anchorDot" title="끌어서 위치 조절">자막 위치</button></div><small>위 화면에서 자막을 드래그해 위치를 맞춰요.</small><details><summary>개인 발음 사전</summary><div class="row"><input class="text" id="word" placeholder="단어"><input class="text" id="sound" placeholder="한글 발음"><button id="addWord" class="soft">저장</button></div><div id="words"></div></details>')
  look.innerHTML = '<label class="field">재생 화면 배경<select id="landscape"><option value="auto">시간대에 따라 자동 변경</option><option value="dawn">새벽 안개</option><option value="day">여름 하늘</option><option value="sunset">살구 노을</option><option value="night">별빛 밤</option><option value="none">배경 없음</option></select></label><small>자동 변경은 이 PC의 시간을 따라요. 새벽 04시 · 낮 07시 · 노을 17시 · 밤 20시</small>'
  const sceneChoice = look.querySelector('select')
  sceneChoice.value = prefs.landscape
  sceneChoice.onchange = () => { prefs.landscape = sceneChoice.value; apply(); serialize() }
  look.append(root.querySelector('.tone-preview'))
  look.insertAdjacentHTML('beforeend','<label class="field">글꼴<select id="font"><option value="">기본 글꼴</option></select></label>')
  move(look,'tone')
  look.append(root.querySelector('.color-fields'))
  move(look,'weight','strength','shadow','contrast','motion','shade')
  look.insertAdjacentHTML('beforeend',toggle('fade','자막 부드럽게 표시')+'<div class="row"><input class="text" id="preset" placeholder="디자인 이름" maxlength="30"><button class="soft" id="addStyle">저장</button></div><div id="styles"></div>')
  keys.innerHTML=toggle('shortcuts','단축키 사용','앱 안에서 스페이스는 재생·정지, 방향키는 이전·다음 가사예요.')+
    toggle('outsideKeys','다른 창에서도 단축키 사용','아래 버튼을 누른 다음 Ctrl, Alt, Shift 중 하나와 원하는 키를 함께 눌러 주세요.')+
    '<div id="combinations"></div><small id="keyStatus"></small>'
  const actions=root.querySelector('.pref-actions')
  $('resetStyle').textContent='디자인 초기화'
  root.replaceChildren(nav,...pages,actions)
  subs.append($('tips'))
  $('extras').remove()
}

function moveDot(){
  $('anchorDot').style.left=(prefs.posX*100)+'%'
  $('anchorDot').style.top=(prefs.posY*100)+'%'
}
export function combo(e){
  const k=e.code.replace(/^Key|^Digit|^Arrow/,'')
  if(!/^(?:[A-Z0-9]|Left|Right|Up|Down|Space|F[1-9]|F1[0-2])$/.test(k)||e.metaKey)return ''
  return [e.ctrlKey&&'Ctrl',e.altKey&&'Alt',e.shiftKey&&'Shift',k].filter(Boolean).join('+')
}
function bindTabs(update){
  const api=window.pywebview.api
  const msg=s=>{if($('saveState'))$('saveState').textContent=s}
  const displayKeys=()=>{
    $('combinations').replaceChildren()
    for(const [id,label] of Object.entries({overlay:'자막 보이기·숨기기',minus:'자막 늦게',plus:'자막 빠르게',resync:'싱크 다시 맞추기',play:'재생·일시정지'})){
      const line=document.createElement('div'),b=document.createElement('button')
      line.className='field';line.textContent=label;b.className='soft'
      b.textContent=prefs.keys[id]
      b.onclick=()=>{b.textContent='키를 눌러 주세요'}
      b.onblur=()=>b.textContent=prefs.keys[id]
      b.onkeydown=e=>{
        if(['Tab','Escape'].includes(e.key))return
        e.preventDefault()
        const key=combo(e)
        if(!key.includes('+'))return
        if(Object.keys(prefs.keys).some(k=>k!==id&&prefs.keys[k]===key))return msg('이미 사용 중인 키예요.')
        prefs.keys={...prefs.keys,[id]:key};update();displayKeys()
      }
      line.append(b);$('combinations').append(line)
    }
  }
  displayKeys()
  const dot=$('anchorDot')
  moveDot()
  dot.onpointerdown=e=>dot.setPointerCapture(e.pointerId)
  dot.onpointermove=e=>{
    if(!dot.hasPointerCapture(e.pointerId))return
    const box=$('positionBox').getBoundingClientRect()
    prefs.posX=Math.min(1,Math.max(0,(e.clientX-box.left)/box.width))
    prefs.posY=Math.min(1,Math.max(0,(e.clientY-box.top)/box.height))
    moveDot();update(false)
  }
  dot.onlostpointercapture=()=>update()
  for(const [id,fn] of [['targetApp','app_names'],['font','font_names']]){
    const control=$(id)
    api[fn]?.().then(rows=>{
      if(!control.isConnected)return
      for(const val of rows)control.add(new Option(val,val))
      if(prefs[id]&&!rows.includes(prefs[id]))control.add(new Option(prefs[id]+' (연결 끊김)',prefs[id]))
      control.value=prefs[id]
    })
    control.onchange=()=>{prefs[id]=control.value;update()}
  }
  $('changes').onclick=()=>$('releaseInfo').hidden=!$('releaseInfo').hidden
  const disk=$('disk')
  api.storage_info?.().then(s=>disk.textContent=s)
  for(const id of ['backup','restore','clearCache']){
    $(id).onclick=async e=>{
      if(id==='restore'&&!e.target.dataset.yes){
        e.target.dataset.yes='1';disk.textContent='복원을 다시 누르고 파일을 선택하면 기존 설정과 보관함을 교체해요. 녹음은 백업에 포함되지 않아요.';return
      }
      try{
        disk.textContent=await api.storage_action(id)
        if(id==='restore'&&disk.textContent.includes('완료'))location.reload()
      }catch{disk.textContent='파일을 확인하고 다시 시도해 주세요.'}
    }
  }
  async function collection(name,node,add){
    const list=$(node),button=$(add)
    if(!api.custom_data)return
    const data=new Map(Object.entries(await api.custom_data(name)))
    const words=name==='dictionary'
    const render=()=>{
      list.replaceChildren()
      for(const [k,v] of data){
        const row=document.createElement('div'),b=document.createElement('button'),remove=document.createElement('button')
        row.className='field';b.textContent=words?k+' → '+v:k+' 적용'
        b.onclick=()=>{
          if(words){$('word').value=k;$('sound').value=v}
          else{for(const field of design)if(typeof v[field]===typeof defaults[field])prefs[field]=v[field]
            $('font').value=prefs.font;update();moveDot()}
        }
        remove.textContent='삭제';remove.onclick=()=>{data.delete(k);save()}
        row.append(b,remove);list.append(row)
      }
    }
    const design=['original','reading','outline','weight','shadow','scale','readingScale','opacity','motion','contrast','fade','reverseText','font','posX','posY']
    const save=async()=>{
      await api.custom_data(name,Object.fromEntries(data))
      if(words)window.dispatchEvent(new Event('dictionaryChanged'))
      render();msg('저장됨')
    }
    button.onclick=()=>{
      const input=words?$('word'):$('preset')
      const k=input.value.trim()
      if(!k||k.length>60)return msg('이름을 확인해 주세요.')
      const value=words?$('sound').value.trim():Object.fromEntries(design.map(k=>[k,prefs[k]]))
      if(words&&!/^[가-힣ㄱ-ㅎㅏ-ㅣ ]{1,80}$/.test(value))return msg('한글 발음을 입력해 주세요.')
      data.set(k,value);input.value='';if(words)$('sound').value=''
      save()
    }
    render()
  }
  collection('dictionary','words','addWord')
  collection('styles','styles','addStyle')
}
