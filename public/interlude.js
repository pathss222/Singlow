// A hold caps only the displayed time. The underlying player clock keeps running.
export function nextPhrase(lines, now, age, offset) {
  const start = now - age + offset
  const index = lines.findIndex(
    (line, i) => i > 0 && line.time > start + 0.15 && /[\p{L}\p{N}]/u.test(line.text),
  )
  if (index < 1) return null
  const cue = lines[index].time - offset
  const limit = Math.max(0, lines[index - 1].time - offset, cue - 0.51)
  return { cue, limit }
}

// Do not interpret an instrumental passage halfway through a song as its intro.
export function introCue(lines, now, age, offset) {
  const first = lines.find((line) => /[\p{L}\p{N}]/u.test(line.text))
  if (!first || first.time < 2 || now - age > first.time || now > first.time + 1.5) return null
  const cue = first.time - offset
  return { intro: true, cue, limit: Math.max(0, cue - 0.51) }
}

export function additionalTime(hold, now, latency, automatic = true) {
  // A break already accounted for by the LRC must not add another delay.
  const delay = now - latency - hold.cue
  // An early vocal is only useful close to the expected entrance.
  if (automatic && delay < -0.45 && delay >= (hold.intro ? -8 : -2)) return delay
  return delay > 0.35 ? delay : 0
}
