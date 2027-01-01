export function parse(text, duration) {
  const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
  const shift = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0) / 1000
  let lines = [],
    plain = []
  const breaks = []
  for (let row of text.split(/\r\n?|\n/)) {
    // Some exports put several timed phrases on one physical line.
    // Consecutive timestamps without text are repeats of the same phrase.
    const times = [...row.matchAll(stamp)]
    if (!times.length) {
      const value = row.trim()
      if (value && !/^\[.*\]$/.test(value)) plain.push(value)
      continue
    }
    const pending = []
    for (const [i, m] of times.entries()) {
      const time = Number(m[1]) * 60 + Number(m[2]) + Number('0.' + (m[3] || 0)) - shift
      pending.push(Math.max(0, time))
      const fragment = row.slice(m.index + m[0].length, times[i+1]?.index)
      const tag=/<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g
      const content=fragment.replace(tag,'').trim()
      if (!content) continue
      for (const at of pending) {
        const line={time:at,text:content}
        const words=[...fragment.matchAll(tag)].map(mark=>({
          time: Number(mark[1])*60+Number(mark[2])+Number('0.'+(mark[3]||0))-shift+at-time,
          index: Math.min(content.length,fragment.slice(0,mark.index).replace(tag,'').trimStart().length)
        }))
        if(words.length && words[0].index>0)words.unshift({time:at,index:0})
        if(words.length>1 && words.every((w,j)=>w.time>=at-.05 && (!j || w.time>=words[j-1].time && w.index>words[j-1].index)))
          line.words=words
        lines.push(line)
      }
      pending.length = 0
    }
    breaks.push(...pending)
  }
  const synced = lines.length > 0
  duration = Number(duration) || 0
  if (!synced) {
    duration = duration || plain.length * 4
    lines = plain.map((text, i) => ({ text, time: (i * duration) / plain.length }))
  }
  if (!lines.length) throw Error('표시할 가사가 없어요.')
  // Some bilingual LRC files put the romanized line first at the same timestamp.
  const kana = (line) => Number(/[ぁ-ヿ]/.test(line.text))
  lines.sort((a, b) => a.time - b.time || kana(b) - kana(a))
  lines = lines.filter((l, i) => i === 0 || l.time !== lines[i - 1].time)
  if (synced && breaks.length) {
    breaks.sort((a, b) => a - b)
    let j = 0
    lines = lines.flatMap((line, i, all) => {
      while (j < breaks.length && breaks[j] <= line.time) j++
      const end = all[i + 1]?.time ?? duration
      if (end - breaks[j] >= 1.5 && breaks[j] - line.time >= 0.5)
        return [line, { time: breaks[j], text: '♪ ♪ ♪' }]
      return [line]
    })
  }
  const last = lines.at(-1).time
  duration = duration > last ? duration : last + 5
  if (lines[0].time > 0.7) lines.unshift({ time: 0, text: '♪ ♪ ♪' })
  else lines[0].time = 0
  return { lines, duration, synced }
}
export function position(lines, time, motion = 250) {
  let index = Math.max(
    0,
    lines.findLastIndex((l) => l.time <= time),
  )
  const gap = lines[index + 1]?.time - time
  const lead = Math.min(0.5, lines[index + 1]?.time - lines[index].time)
  const t = gap < lead ? Math.min(1, (lead - gap) / Math.min(lead, motion / 1000)) : 0
  return { index, progress: t * t * (3 - 2 * t) }
}

// Estimate LRC seconds per second of playback. Never infer tempo from runtime:
// intros, instrumental breaks and video credits also change the duration.
export class PhraseClock {
  samples = []
  tempo = 1
  shift = 0
  observe(at, target, variable) {
    if(Array.isArray(target)){
      const last=this.samples.at(-1)
      const expected=last && at>last.at && at-last.at<12
        ? last.target+(at-last.at)*this.tempo : at*this.tempo+this.shift
      const distance=t=>Math.abs(t-expected)
      const choices=target.filter(Number.isFinite).sort((a,b)=>distance(a)-distance(b))
      if(choices.length>1 && (distance(choices[0])>15 || distance(choices[1])-distance(choices[0])<2))return false
      target=choices[0]
    }
    if(!Number.isFinite(at) || !Number.isFinite(target) || at < 0 || target < 0)return false
    const error = target - (at*this.tempo + this.shift)
    if(Math.abs(error)>40)return false
    const last=this.samples.at(-1)
    if(last && (at-last.at>12 || at<=last.at || target-last.target<1 ||
        Math.abs(target-last.target-(at-last.at)*this.tempo)>1.05+(variable ? .25 : 0)*(at-last.at)))
      this.samples=[]
    this.samples.push({at,target})
    this.samples=this.samples.slice(-7)
    if(this.samples.length<2)return false
    const mean=key=>this.samples.reduce((s,p)=>s+p[key],0)/this.samples.length
    const x=mean('at'), y=mean('target')
    let tempo=this.tempo
    if(variable && this.samples.length>=3 && at-this.samples[0].at>=10){
      const slope=this.samples.reduce((s,p)=>s+(p.at-x)*(p.target-y),0) /
        this.samples.reduce((s,p)=>s+(p.at-x)**2,0)
      if(slope<.75 || slope>1.3 || this.samples.some(p=>Math.abs(p.target-y-slope*(p.at-x))>.8)){
        this.samples=this.samples.slice(-2)
        return false
      }
      tempo=Math.abs(slope-1)<.015 ? 1 : slope
    }
    const shift=y-tempo*x
    if(Math.abs(tempo-this.tempo)<.012 && Math.abs(at*(tempo-this.tempo)+shift-this.shift)<.65)return false
    this.tempo=tempo
    this.shift=shift
    return true
  }
}
