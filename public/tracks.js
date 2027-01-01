export const normalize = (s) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\s*[(（\[].*$/, '')
    .replace(/[^\p{Letter}\p{Number}]/gu, '')

export const isJapanese = (track) => /[ぁ-ヿ]/.test(track.text)
const quality = (t) =>
  (t.synced ? 4 : 0) +
  (isJapanese(t) ? 2 : 0) -
  (/\b(?:romaji|romanized|romanization)\b/i.test(t.title) ? 1 : 0)

export function pickSong(tracks, title, artist) {
  const same = tracks.filter(
    (t) => normalize(t.title) === normalize(title) && normalize(t.artist).includes(normalize(artist)),
  )
  return same.sort((a, b) => quality(b) - quality(a))[0]
}

const marker =
  /(?<![a-z])cover(?:ed|s)?(?![a-z])|커버(?:곡)?|불러\s*(?:보았|봤|보았습니다)|歌ってみた|歌いました|歌わせていただきました|カバー|翻唱/i
const tag = /official|lyrics|music video|字幕|가사|뮤직비디오|^(?:MV|PV|HD|4K|LIVE|フル|full ver\.?)$/i
const clean = (part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim()
const safe = (text) => text && text.length <= 240 && !/https?:\/\/|www\.|@[\w.]+\.|[\r\n]/i.test(text)

// Use the same title parser for the import button and automatic recognition.
export function coverParts(raw, allowUnmarked = false) {
  if (!safe(raw)) return []
  let text = raw.normalize('NFKC').replace(/_/g, ' ')
  if (!allowUnmarked && !marker.test(text)) return []
  const aliases = []
  text = text
    .replace(/\s*[-|]\s*YouTube(?: Music)?\s*$/i, '')
    .replace(/[#＃].*$/, '')
    .replace(/[\[【(]([^\]】)]{1,100})[\]】)]/g, (_, inside) => {
      if (!marker.test(inside) && !tag.test(inside.trim())) aliases.push(inside)
      return ' '
    })
    .replace(/[『「“"]([^』」”"]+)[』」”"]/g, ' / $1 / ')
    .replace(/^(?:covered|cover)\s+by\s+[^|/:–—]+[|/:–—]/i, '')
    .replace(/^(?:cover(?:ed)?(?:\s+of)?|커버곡?|歌ってみた|カバー|翻唱)\s*[:|/-]?\s*/i, '')
  const parts = text
    .split(
      /\s+[-–—]\s*|\s*[-–—]\s+|[|/｜–—]|(?<=[ぁ-ヿ一-龯가-힣])-(?=\S)|(?<=\S)-(?=[ぁ-ヿ一-龯가-힣])/u,
    )
    .map((piece) => piece.split(marker)[0])
  return [
    ...new Set(
      [...parts, ...aliases]
        .map(clean)
        .filter((part) => part && part.length <= 90 && !marker.test(part) && !tag.test(part)),
    ),
  ].slice(0, 3)
}

export function mediaQuery(media) {
  const parts = coverParts(media?.title, true)
  if (!parts.length) return
  const marked = marker.test(media.title.normalize('NFKC'))
  // Only consider plausible song titles when the video has no cover label.
  if (
    !marked &&
    (media.title.length > 120 || (media.duration && (media.duration < 30 || media.duration > 900)))
  )
    return
  const artist = media.artist?.trim().replace(/\s*-\s*Topic$/i, '')
  if (
    parts.length === 1 &&
    safe(artist) &&
    artist.length <= 60 &&
    !marker.test(artist) &&
    !tag.test(artist) &&
    normalize(parts[0]) !== normalize(artist)
  )
    parts.push(artist)
  if (!marked && parts.length === 1 && (!media.duration || parts[0].length > 60)) return
  return { parts, marked }
}

export function pickCover(tracks, parts, duration, marked = true) {
  const names = parts.map(normalize).filter(Boolean)
  let exact = tracks.filter((t) => names.includes(normalize(t.title)))
  const paired = exact.filter((t) =>
    names.some((name) => name !== normalize(t.title) && normalize(t.artist) === name),
  )
  if (paired.length) exact = paired
  else {
    if (!marked && !duration) return
    if (duration)
      exact = exact.filter(
        (t) =>
          t.duration > 0 &&
          Math.abs(t.duration - duration) <= Math.max(12, duration * (marked ? 0.25 : 0.12)),
      )
  }
  if (new Set(exact.map((t) => normalize(t.artist) + '|' + normalize(t.title))).size !== 1) return
  return exact.sort(
    (a, b) =>
      quality(b) - quality(a) || Math.abs(a.duration - duration) - Math.abs(b.duration - duration),
  )[0]
}
