export function parse(text, duration) {
  const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
  const shift = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0) / 1000
  let lines = [],
    plain = []
  for (let row of text.split(/\r?\n/)) {
    const content = row
      .replace(stamp, '')
      .replace(/<\d+:\d+(?:\.\d+)?>/g, '')
      .trim()
    if (!content || /^\[.*\]$/.test(content)) continue
    plain.push(content)
    for (let m of row.matchAll(stamp)) {
      const time = Number(m[1]) * 60 + Number(m[2]) + Number('0.' + (m[3] || 0)) - shift
      lines.push({ time: Math.max(0, time), text: content })
    }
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
