const $ = id => document.getElementById(id)
const fmt = n => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2,'0')
let writes = Promise.resolve()

export async function studio(song, container, signal) {
  const api = window.pywebview.api
  const uid = song.libraryId || 'free'
  const lines = song.lines.length ? song.lines : [{time:0,text:'자유 연습', reading:'곡을 연 뒤 연습하면 가사 위에 메모할 수 있어요.'}]
  container.innerHTML = `
  <div id="studio">
    <div class="studioHead"><strong id="practiceName"></strong>
      <label class="soft">내 음원 열기<input id="musicFile" type="file" accept="audio/*" hidden></label>
      <label><input type="checkbox" id="reduce" disabled> 보컬 줄이기</label>
    </div>
    <p id="practiceInfo" role="status">스테레오 음원의 가운데 소리를 줄여요. 중앙 악기도 작아질 수 있어요.</p>
    <div class="studioGrid">
      <div class="score">
        <div id="tools">
          <button id="pen" aria-pressed="true">펜</button>
          <input id="penColor" type="color" value="#ffbf70" aria-label="펜 색상">
          <input type="range" id="penWidth" min="1" max="9" value="3" aria-label="펜 굵기">
          <button id="rubber" aria-pressed="false">지우개</button><button id="undo">실행 취소</button>
          <button id="mark">☆ 표시</button>
        </div>
        <div id="paper"><canvas id="sheet" width="1200" height="580" aria-label="가사 위에 펜으로 메모"></canvas></div>
        <div class="lineControls"><button id="backLine">‹ 이전</button>
        <label><input id="phonetic" type="checkbox"> 발음만</label>
        <label><input id="fillText" type="checkbox" checked> 색 채우기</label>
        <button id="nextLine">다음 ›</button></div>
        <div class="practiceSeek"><time id="here">0:00</time><input type="range" id="musicSeek" min="0" step=".05" aria-label="연습 위치"><time id="endTime"></time></div>
        <div class="lineControls"><button id="startA">시작 지정</button><button id="endB">끝 지정</button>
        <button id="loop" aria-pressed="false">반복 끔</button>
        <button class="primary" id="practicePlay">재생</button></div>
        <audio id="inst"></audio>
      </div>
      <aside><div class="lineControls"><strong>연습 구간</strong><label><input id="marksOnly" type="checkbox"> 표시만</label></div>
        <div id="cueList"></div>
      </aside>
    </div>
    <div id="takes"><button id="rec">● 녹음 시작</button><select id="takesList" aria-label="녹음 목록"></select>
      <audio controls id="replay"></audio><button id="removeTake">삭제</button><button id="openDir">폴더</button></div>
    <small id="micHelp">녹음 시작을 눌러야 마이크가 켜져요. 한 번에 최대 15분, 이 PC에만 저장해요. 이어폰을 권장해요.</small>
  </div>`
  const music=$('inst'), replay=$('replay'), canvas=$('sheet'), ctx=canvas.getContext('2d')
  const info=$('practiceInfo'), rec=$('rec'), takes=$('takesList'), help=$('micHelp')
  $('practiceName').textContent = song.title || '자유 연습'
  let data={}, i=0, now=0, length=song.duration || 900, start=0, end=length, looping=false
  let ticking=false, anchor=0, frame, stroke, drawing, erase=false, audio, wet, dry, sourceURL, takeURL
  let stream, recorder, timer, requesting=false
  function say(msg){info.textContent=msg}
  const save = () => {
    const snapshot=structuredClone(data)
    writes=writes.then(()=>api.practice_notes(uid,snapshot)).catch(()=>say('메모를 저장하지 못했어요.'))
  }
  signal.addEventListener('abort',()=>{
    cancelAnimationFrame(frame)
    stopRecord()
    music.pause(); replay.pause()
    if(sourceURL) URL.revokeObjectURL(sourceURL)
    if(takeURL) URL.revokeObjectURL(takeURL)
    audio?.close()

  },{once:true})
  await writes
  try { data=await api.practice_notes(uid) } catch { say('저장한 메모를 열지 못했어요.') }
  if(signal.aborted) return
  data.ink ||= {}
  data.marks ||= {}
  const at = n => lines[n]?.time ?? length
  function text(value,y,size,color,progress=0) {
    if(!value) return
    ctx.font='700 '+size+'px Pretendard, sans-serif'
    ctx.textAlign='center'; ctx.textBaseline='middle'
    ctx.fillStyle=color
    ctx.fillText(value,600,y,1120)
    if(progress>0){
      const w=Math.min(1120,ctx.measureText(value).width)
      ctx.save();ctx.beginPath();ctx.rect(600-w/2,y-size,w*progress,size*2);ctx.clip()
      ctx.fillStyle='#b6f4d7';ctx.fillText(value,600,y,1120);ctx.restore()
    }
  }
  function paint() {
    ctx.clearRect(0,0,1200,580)
    const only=$('phonetic').checked
    const label=l=>only && l?.reading ? l.reading : l?.text
    text(label(lines[i-1]),60,33,'#939db3')
    const ratio=$('fillText').checked ? Math.min(1,Math.max(0,(now-at(i))/Math.max(.1,at(i+1)-at(i)))) : 0
    text(label(lines[i]),only?285:245,57,'#f4f3fa',ratio)
    if(!only)text(lines[i].reading,335,41,'#c5b7e7',ratio)
    text(label(lines[i+1]),519,33,'#939db3')
    for(const s of data.ink[i] || []){
      ctx.lineWidth=s.width; ctx.strokeStyle=s.color;ctx.lineJoin=ctx.lineCap='round'
      ctx.beginPath();ctx.moveTo(...s.points[0])
      for(const p of s.points)ctx.lineTo(...p)
      ctx.stroke()
    }
  }
  function cues() {
    const list=$('cueList')
    list.replaceChildren()
    lines.forEach((l,n)=>{
      if($('marksOnly').checked && !data.marks[n])return
      const b=document.createElement('button')
      b.dataset.index=n
      b.textContent=(data.marks[n]?'★ ':'')+fmt(l.time)+'  '+l.text
      b.onclick=()=>jump(l.time)
      list.append(b)
    })
    if(!list.children.length)list.textContent='연습할 줄에 ☆ 표시를 눌러 주세요.'
    highlight()
  }
  function highlight(){
    const list=$('cueList')
    list.querySelector('[aria-current]')?.removeAttribute('aria-current')
    const b=list.querySelector('[data-index="'+i+'"]')
    if(b){b.setAttribute('aria-current','true');list.scrollTop=b.offsetTop-list.offsetTop-list.clientHeight/2+b.offsetHeight/2}
    $('mark').textContent=data.marks[i]?'★ 해제':'☆ 표시'
  }
  function render(){
    const next=Math.max(0,lines.findLastIndex(l=>l.time<=now))
    if(next!==i){i=next;highlight()}
    $('musicSeek').max=length;$('musicSeek').value=now
    $('here').textContent=fmt(now);$('endTime').textContent=fmt(length)
    $('startA').textContent='시작 '+fmt(start); $('endB').textContent='끝 '+fmt(end)
    $('practicePlay').textContent=ticking?'일시정지':'재생'
    paint()
  }
  function jump(t){
    now=Math.max(0,Math.min(length,t))
    anchor=performance.now()-now*1000
    if(sourceURL && music.readyState)music.currentTime=now
    render()
  }
  function stop(){
    ticking=false;cancelAnimationFrame(frame);music.pause()
    if(!signal.aborted)render()
  }
  function tick(){
    if(!ticking || signal.aborted)return
    now=sourceURL ? music.currentTime : (performance.now()-anchor)/1000
    if(looping && now>=end-.012){
      jump(start)
      if(sourceURL && music.paused)music.play().catch(stop)
    }else if(now>=length || music.ended){stop();return}
    render()
    frame=requestAnimationFrame(tick)
  }
  $('practicePlay').onclick=async()=>{
    if(ticking)return stop()
    if(looping && (now<start||now>=end))jump(start)
    if(now>=length)jump(0)
    replay.pause()
    try {
      if(sourceURL){await audio.resume();await music.play()}
      if(signal.aborted)return
      anchor=performance.now()-now*1000;ticking=true;tick()
    } catch {say('음원을 재생할 수 없어요. 다른 파일을 선택해 주세요.')}
  }
  $('musicSeek').oninput=e=>jump(+e.target.value)
  $('backLine').onclick=()=>jump(at(Math.max(0,i-1)))
  $('nextLine').onclick=()=>jump(at(i+1))
  $('phonetic').onchange=$('fillText').onchange=paint
  $('startA').onclick=()=>{start=at(i);if(end<=start)end=length;render()}
  $('endB').onclick=()=>{if(at(i+1)<=start)return say('시작 줄보다 뒤의 줄을 골라 주세요.');end=Math.min(length,at(i+1));render()}
  $('loop').onclick=()=>{
    if(end<=start)return
    looping=!looping
    $('loop').textContent=looping?'반복 켬':'반복 끔'
    $('loop').setAttribute('aria-pressed',looping)
    if(looping)jump(start)
  }
  $('mark').onclick=()=>{data.marks[i]=!data.marks[i];save();cues()}
  $('marksOnly').onchange=cues
  function tool(r){erase=r;$('pen').setAttribute('aria-pressed',!r);$('rubber').setAttribute('aria-pressed',r)}
  $('pen').onclick=()=>tool(false);$('rubber').onclick=()=>tool(true)
  $('undo').onclick=()=>{data.ink[i]?.pop();save();paint()}
  function trace(e){
    const r=canvas.getBoundingClientRect(), x=Math.round((e.clientX-r.left)*1200/r.width), y=Math.round((e.clientY-r.top)*580/r.height)
    if(erase)data.ink[i]=data.ink[i].filter(s=>!s.points.some(([a,b])=>Math.hypot(x-a,y-b)<25))
    else {stroke.points.push([x,y]);if(stroke.points.length===1)stroke.points.push([x+0.1,y])}
    paint()
  }
  canvas.onpointerdown=e=>{
    if(drawing!=null)return
    stop();drawing=e.pointerId;canvas.setPointerCapture(drawing)
    data.ink[i] ||= []
    stroke={color:$('penColor').value,width:+$('penWidth').value*2,points:[]}
    if(!erase)data.ink[i].push(stroke)
    trace(e)
  }
  canvas.onpointermove=e=>{if(e.pointerId===drawing)trace(e)}
  canvas.onlostpointercapture=()=>{drawing=null;save()}
  function audioGraph(){
    audio=new AudioContext()
    const src=audio.createMediaElementSource(music), split=audio.createChannelSplitter(2), invert=audio.createGain()
    dry=audio.createGain();wet=audio.createGain()
    wet.gain.value=0; invert.gain.value=-1
    src.connect(dry).connect(audio.destination)
    src.connect(split)
    split.connect(wet,0);split.connect(invert,1);invert.connect(wet)
    wet.connect(audio.destination)
  }
  $('musicFile').onchange=e=>{
    const file=e.target.files[0]
    if(!file)return
    stop()
    if(!audio)audioGraph()
    if(sourceURL)URL.revokeObjectURL(sourceURL)
    music.onloadedmetadata=()=>{
      if(signal.aborted)return
      length=end=music.duration;start=0;jump(0)
      $('reduce').disabled=false
      say(file.name+' · 중앙에 믹스된 보컬과 악기를 함께 줄여요. 모노 음원에는 권장하지 않아요.')
    }
    music.onerror=()=>say('지원하지 않는 형식이에요. MP3 또는 WAV 파일을 열어 주세요.')
    music.src=sourceURL=URL.createObjectURL(file)
  }
  $('reduce').onchange=e=>{
    const on=e.target.checked
    dry.gain.setTargetAtTime(on ? .12:1,audio.currentTime,.025)
    wet.gain.setTargetAtTime(on ? .62:0,audio.currentTime,.025)
  }
  async function loadTake(){
    const key=takes.value
    replay.pause()
    if(takeURL)URL.revokeObjectURL(takeURL)
    replay.removeAttribute('src')
    $('removeTake').disabled=!key
    $('removeTake').textContent='삭제'
    if(!key)return
    const bytes=await api.recording_read(uid,key)
    if(signal.aborted || key!==takes.value)return
    replay.src=takeURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],{type:'audio/webm'}))
  }
  async function list(){
    const ids=await api.recordings(uid)
    if(signal.aborted)return
    takes.replaceChildren()
    for(const id of ids)takes.add(new Option(new Date(+id).toLocaleString('ko-KR'),id))
    if(!ids.length)takes.add(new Option('녹음 없음',''))
    await loadTake()
  }
  takes.onchange=loadTake
  replay.onplay=stop
  $('openDir').onclick=()=>api.recording_folder(uid)
  $('removeTake').onclick=async e=>{
    if(!takes.value)return
    if(e.target.textContent==='삭제'){e.target.textContent='삭제 확인';return}
    await api.recording_delete(uid,takes.value)
    await list()
  }
  function stopRecord(){
    clearInterval(timer)
    if(recorder?.state==='recording'){rec.disabled=true;recorder.stop()}
    stream?.getTracks().forEach(t=>t.stop())
    stream=null
  }
  rec.onclick=async()=>{
    if(recorder?.state==='recording')return stopRecord()
    if(requesting)return
    requesting=true
    try {
      replay.pause()
      stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}})
      if(signal.aborted || document.hidden){stopRecord();return}
      recorder=new MediaRecorder(stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:96000})
      const chunks=[]
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
      recorder.onstop=async()=>{
        stopRecord()
        rec.disabled=true;rec.textContent='저장 중'
        try {
          if(!chunks.length)throw Error()
          const reader=new FileReader()
          const encoded=await new Promise((resolve,reject)=>{
            reader.onload=()=>resolve(reader.result.split(',')[1])
            reader.onerror=reject
            reader.readAsDataURL(new Blob(chunks))
          })
          await api.recording_save(uid,encoded)
          help.textContent='내 PC에 녹음을 저장했어요.'
          if(!signal.aborted)await list()
        } catch {help.textContent='녹음을 저장하지 못했어요. 저장 공간을 확인해 주세요.'}
        rec.disabled=false;rec.textContent='● 녹음 시작';rec.classList.remove('recording')
      }
      recorder.start(1000)
      rec.classList.add('recording');rec.textContent='■ 녹음 정지'
      const began=Date.now()
      timer=setInterval(()=>{
        const elapsed=(Date.now()-began)/1000
        help.textContent='마이크 녹음 중 · '+fmt(elapsed)+' / 15:00'
        if(elapsed>=900)stopRecord()
      },300)
    }catch{stopRecord();help.textContent='마이크 연결과 Windows의 마이크 사용 권한을 확인해 주세요.'}
    finally{requesting=false}
  }
  cues();render()
  await list()
}
