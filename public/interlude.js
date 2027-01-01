// A hold caps only the displayed time. The underlying player clock keeps running.
export function nextPhrase(lines, now, age, offset, remix = false) {
  const start = now - age + offset
  const index = lines.findIndex(
    (line, i) => i > 0 && line.time > start + 0.15 && /[\p{L}\p{N}]/u.test(line.text),
  )
  if (index < 1) return null
  const cue = lines[index].time - offset
  if (remix) {
    // The arrangement may insert a break where the source LRC has none.
    if (cue < now - 3.5) return null
    return { cue, limit: Math.max(0, cue - 0.51), grace: 40, remix: true }
  }
  const limit = Math.max(0, lines[index - 1].time - offset, cue - 0.51)
  if (limit < now) return null
  // Leave room for extended instrumentals, but don't stall a rapid verse
  // when the detector loses a quiet voice.
  const interval = lines[index].time - lines[index - 1].time
  // A breath or a quiet line is not evidence of an instrumental break.
  if (interval < 8) return null
  return { cue, limit, grace: 8 }
}

// Do not interpret an instrumental passage halfway through a song as its intro.
export function introCue(lines, now, age, offset) {
  const first = lines.find((line) => /[\p{L}\p{N}]/u.test(line.text))
  if (!first || first.time < 2 || now - age > first.time || now > first.time + 1.5) return null
  const cue = first.time - offset
  const limit = Math.max(0, cue - 0.51)
  return limit < now ? null : { intro: true, cue, limit, grace: 5 }
}

export function additionalTime(hold, now, latency, automatic = true) {
  // A break already accounted for by the LRC must not add another delay.
  const delay = now - latency - hold.cue
  // An early vocal is only useful close to the expected entrance.
  if (automatic && delay < -0.45 && delay >= (hold.intro ? -8 : -2)) return delay
  return delay > 0.35 ? delay : 0
}

// A confirmed break belongs to this performance, even over dense source lyrics.
export function detectedBreak(lines, now, age, offset, tempo, duration) {
  const start = Math.max(0, now-age)
  const next = lines.findIndex(l => l.time > (start+.15)*tempo+offset && /[\p{L}\p{N}]/u.test(l.text))
  const cue = next < 0 ? duration : (lines[next].time-offset)/tempo
  return {detected:true, intro:next>=0 && !lines.slice(0,next).some(l=>/[\p{L}\p{N}]/u.test(l.text)),
    limit:Math.max(0,Math.min(now,cue-.51)), cue, grace:duration-cue}
}
