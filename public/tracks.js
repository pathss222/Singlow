export const normalize = (s) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\s*[(（\[].*$/, '')
    .replace(/[^\p{Letter}\p{Number}]/gu, '')

export const isJapanese = (track) => /[ぁ-ヿ]/.test(track.text)

// The lyrics API has no genre field. Use script as a ranking hint only.
function likelyGenre(t) {
  const sample = t.text.slice(0, 1800).replace(/\[[^\]]*\]/g, '')
  const count = re => sample.match(re)?.length || 0
  const ko = count(/[가-힣]/g), ja = count(/[ぁ-ヿ]/g), han = count(/\p{Script=Han}/gu)
  if (ko && ko > ja + han) return 'kr'
  if (ja || /[ぁ-ヿ]/.test(t.title)) return 'jp'
  if (han) return 'zh'
  return /[a-z]/i.test(sample) ? 'en' : ''
}

export function rankResults(rows, query, artist = '', genre = 'all') {
  const key = s => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
  const title = key(query)
  const singer = key(artist)
  const score = t =>
    (t.artistMatch ? 300 : 0) +
    (t.originalMatch ? 160 : 0) +
    (t.creditMatch ? 100 : t.titleMatch ? 40 : 0) +
    (key(t.title) === title ? 30 : normalize(t.title) === normalize(query) ? 20 :
      key(t.title).includes(title) ? 10 : 0) +
    (singer && key(t.artist) === singer ? 5 : 0) + Number(t.synced) * 2 + Number(isJapanese(t))
  const groups = new Map()
  const unique = new Set()
  const rank = t => {
    if (genre === 'all') return score(t)
    const exact = t.titleMatch || normalize(t.title) === normalize(query)
    return (singer && key(t.artist) === singer ? 1000 : 0) +
      (exact ? 400 : 0) + (likelyGenre(t) === genre ? 200 : 0) + score(t)
  }
  const ranked = rows.map(t => ({ t, value: rank(t) }))
  ranked.sort((a, b) => b.value - a.value ||
    (genre === 'all' ? 0 : a.t.artist.localeCompare(b.t.artist, 'en')))
  for (const { t } of ranked) {
    const group = JSON.stringify([key(t.title), key(t.artist), t.source])
    const id = JSON.stringify([group, t.duration, t.synced, t.text])
    if (unique.has(id)) continue
    unique.add(id)
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(t)
  }
  return [...groups.values()]
}

// A video can use either title – artist or artist – title.
export function splitPair(query) {
  const pair = query.normalize('NFKC').split(/\s+[-–—]\s+/).map(s => s.trim())
  if (pair.length === 2 && pair.every(normalize)) return pair
}

export function matchesPair(track, first, second) {
  const titles = [track.title, ...(track.titleAliases || [])].filter(Boolean).map(normalize).filter(Boolean)
  const artists = [track.artist, ...(track.artistAliases || [])].filter(Boolean).map(normalize).filter(Boolean)
  const a = normalize(first), b = normalize(second)
  return (titles.includes(a) && artists.includes(b)) || (titles.includes(b) && artists.includes(a))
}
// Compare the selected track with the video, not just the raw window title.
export function sameRecording(track, media) {
  if (!media?.title || !track?.title) return false
  if (track.coverId || track.mediaTitle) return media.title === (track.coverId || track.mediaTitle)
  const query = mediaQuery(media)
  if (query?.credit) return matchesPair(track, query.credit.title, query.credit.artist)
  if (query?.parts.length >= 2 && track.artist)
    return matchesPair(track, query.parts[0], query.parts[1])
  return normalize(track.title) === normalize(media.title) &&
    (!media.artist || !track.artist || normalize(media.artist.replace(/\s*-\s*Topic$/i,''))===normalize(track.artist))
}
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
const tag = /^(?:(?:arranged|acoustic|piano|band|live|instrumental|remix|slow|sped up|편곡)\s*(?:ver(?:sion)?\.?|버전)?|official(?: music video| mv| audio| lyrics?(?: video)?)?|lyrics?(?: video)?|music video|字幕|가사|뮤직비디오|MV|PV|HD|4K|LIVE|フル|full ver\.?)$/i
const suffix = /(?:\s+(?:lyrics?(?:\s+video)?|가사(?:\s*영상)?|한글자막|字幕|official\s+(?:mv|music video|audio)|music video|뮤직비디오))+$/i
const collaboration = /[\p{L}\p{N}]\s*×\s*[\p{L}\p{N}]|[\p{L}\p{N}]\s+[x&]\s+[\p{L}\p{N}]/iu
const duetVideo = text => collaboration.test(text) && /(?:\s[-–—]\s|[|/]|cover|커버|歌ってみた|싱크룸)/i.test(text)
const isCover = text => marker.test(text) || duetVideo(text) || /싱크룸|syncroom/i.test(text)
const clean = (part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim()
const safe = (text) => text && text.length <= 240 && !/https?:\/\/|www\.|@[\w.]+\.|[\r\n]/i.test(text)

// Credit names may span several words and include a second spelling on the channel.
function stripPerformer(piece, uploader, marked) {
  const channel = normalize(uploader || '')
  const name = piece.trim()
  for (const gap of name.matchAll(/\s+/gu)) {
    const left = clean(name.slice(0, gap.index))
    const right = name.slice(gap.index + gap[0].length)
    const id = normalize(right)
    if (!left || id.length < 3) continue
    if (channel && (marked || /\s/.test(right) || /^['‘’ʼ＇]/u.test(right)) &&
        (channel.startsWith(id) || channel.endsWith(id))) return left
    if (/^[가-힣]{2,5}\s+[가-힣]{1,5}$/u.test(clean(right)) &&
        /[a-zぁ-ヿ一-龯]$/iu.test(left) &&
        (/^['‘’ʼ＇]/u.test(right) || marked || gap[0].length > 1)) return left
  }
  return clean(name)
}

// Use the same title parser for the import button and automatic recognition.
export function coverParts(raw, allowUnmarked = false, uploader = '') {
  if (!safe(raw)) return []
  let text = raw.normalize('NFKC').replace(/_/g, ' ')
  const duet = duetVideo(text)
  const marked = isCover(text)
  if (!allowUnmarked && !marked) return []
  if (marked) {
    // Strip the bilingual performer block before it can become a title alias.
    text = text.replace(/\s+[-–—]\s+([가-힣 ]{2,30})\s*\([a-z .-]{2,50}\)\s*[\[【](?:cover|커버)[\]】]\s*$/i,
      (block,name)=>normalize(uploader).startsWith(normalize(name)) ? '' : block)
    // Remove a performer credit as a unit before collecting parenthesized aliases.
    text = text
      .replace(/[|/]\s*[^|/]{1,80}?\s+(?:cover(?:ed)?|커버곡?|カバー)\s*$/i, '')
      .replace(/\s*(?:[|/–—-]\s*)?(?:cover(?:ed)?\s+by|歌ってみた\s*(?:by|[：:])|커버\s*[:：])\s+.+$/i, (credit, index) =>
        index > 0 ? '' : credit)
      .replace(/[|/]\s*[^|/]{1,70}[\[【(]\s*(?:cover|커버)\s*[\]】)]\s*$/i, '')
  }
  const aliases = []
  text = text
    .replace(/\s*[-|]\s*YouTube(?: Music)?\s*$/i, '')
    .replace(/[#＃].*$/, '')
    .replace(/\s+(?:feat\.?|featuring|ft\.)\s*.+$/i, '')
    .replace(/[\[【(]([^\]】)]{1,100})[\]】)]/g, (block, inside, index) => {
      if (duet && index === 0 && !block.startsWith('(') && /\s[-–—]\s/.test(text)) return ' '
      if (!marker.test(inside) && !tag.test(inside.trim()) &&
          !/싱크룸|syncroom|[|/]/i.test(inside) && !collaboration.test(inside)) aliases.push(inside)
      return ' '
    })
    .replace(/[『「“"]([^』」”"]+)[』」”"]/g, ' / $1 / ')
    .replace(/^(?:covered|cover)\s+by\s+[^|/:–—]+[|/:–—]/i, '')
    .replace(/^(?:cover(?:ed)?(?:\s+of)?|커버곡?|歌ってみた|カバー|翻唱)\s*[:|/-]?\s*/i, '')
  const parts = text
    .split(
      /\s+[-–—]\s*|\s*[-–—]\s+|[|/｜–—]|(?<=[ぁ-ヿ一-龯가-힣])-(?=\S)|(?<=\S)-(?=[ぁ-ヿ一-龯가-힣])/u,
    )
    .map((piece) => stripPerformer(piece.split(marker)[0].replace(suffix, ''), uploader, marked))
    .filter(piece => !duet || !collaboration.test(piece))
  const names = [
    ...new Set(
      [...parts, ...aliases]
        .map(clean)
        .filter((part) => part && part.length <= 90 && !marker.test(part) && !tag.test(part)),
    ),
  ].slice(0, 3)
  if (!uploader || (!marked && !/[|/–—]|\s-\s/.test(text))) return names
  const channel = normalize(uploader)
  const filtered = names.filter(name => {
    const id = normalize(name)
    return id !== channel && !(id.length >= 3 && channel.startsWith(id))
  })
  return filtered.length || marked ? filtered : names
}

// Parentheses in video titles often pair a translated name with the native
// title. Parse them before discarding labels or splitting off the performer.
export function originalCredit(raw) {
  if (!safe(raw)) return
  // Korean keyboard vertical vowels are often used as credit separators.
  const text = raw.replace(/[ㅣᅵ]/gu,'|').normalize('NFKC')
  // The original is credited in the description of youtube.com/watch?v=7X6dDcbfzH4.
  // Limit this credit to the verified upload, never all songs named Bad.
  if (/^bad\s*\(arranged ver\.?\)\s*[-–—]\s*유람\s*\(yuram\)\s*[\[【]cover[\]】](?:\s*-\s*YouTube)?$/i.test(text.trim()))
    return {title:'Bad',artist:'Christopher'}
  // Song (writers) - performers (romanized names) Cover.
  // Read the credit beside the song before interpreting any trailing parentheses.
  const leading = text.match(/^\s*([^()[\]|/]{1,90}?)\s*[(\[]([^()[\]|/]{1,75})[)\]]\s+[-–—]\s+(.+?)\s+(?:live\s+)?(?:cover(?:ed)?|커버(?:곡)?|歌ってみた|カバー)[.!。…\s]*$/iu)
  if (leading && !marker.test(leading[1]) && !tag.test(leading[2]) &&
      !marker.test(leading[2]) && !/^(?:remix|acoustic|short|full|piano|band|한국어|일본어)$/i.test(leading[2]) &&
      (/[&×]|\s[xX]\s/.test(leading[2]) || collaboration.test(leading[3])))
    return { title: leading[1].trim(), artist: leading[2].trim() }
  const labelled = text.match(/^\s*([가-힣][가-힣 ]{1,48})\s*\(([a-z0-9 ._-]{2,60})\)\s*\|\s*([^|/]{1,90})$/i)
  if (labelled && !marker.test(text) && !tag.test(labelled[2]) && !tag.test(labelled[3]))
    return { title: labelled[3].trim(), artist: labelled[1].trim() }
  const quotedTitle = text.match(/^\s*([^/|]{1,65}?)\s*\/\s*["“”「『]([^"“”「」『』]{1,100})["“”」』]\s*$/u)
  if (quotedTitle && !marker.test(text))
    return { title: quotedTitle[2].trim(), artist: quotedTitle[1].trim() }
  const bilingual = text.match(/^\s*([가-힣][가-힣 ]*?)\s+[A-Za-z][^/()]{1,80}\(([^()]{1,60})\)\s*\/.+(?:remix|리믹스|cover|커버)/i)
  if (bilingual && !tag.test(bilingual[2]) && !marker.test(bilingual[2]))
    return { title: clean(bilingual[1]), artist: clean(bilingual[2]) }
  // Performer - Song (original artist) Live cover. The uploader may be a fan.
  const live = text.match(/^.{1,80}?\s+[-–—]\s+([^()[\]|/]{1,90}?)\s*[(\[]([^()[\]|/]{1,70})[)\]]\s*(?:live\s+|라이브\s*)?(?:cover(?:ed)?|커버(?:곡)?|歌ってみた|カバー)[.!。…\s]*$/iu)
  if (live) {
    const title = clean(live[1]), artist = clean(live[2])
    const translated = /[가-힣]/.test(title) && /[ぁ-ヿ一-龯]/.test(artist)
      || /[ぁ-ヿ一-龯]/.test(title) && /[가-힣]/.test(artist)
    if (title && artist && !translated && !tag.test(artist) && !marker.test(artist) &&
        !/^(?:live|acoustic|short|full|piano|band|한국어|일본어|어쿠스틱)\b/i.test(artist))
      return { title, artist }
  }
  const quoted = text.match(/^\s*([^『「|]{1,80})[『「]\s*([^』」]{1,80})[』」]\s*[\[【]\s*([^\]】]{1,80})[\]】]/u)
  if (quoted) {
    const [translated, title, artist] = quoted.slice(1).map(clean)
    if (/[가-힣]/.test(translated) && /[ぁ-ヿ一-龯a-z]/i.test(title) &&
        collaboration.test(artist) && !marker.test(artist)) return { title, artist, translated }
  }
  const match = text.match(/(?:^|[|–—])\s*([^|()[\]【】]{1,80}?)\s*[\[【(]\s*([^/|()[\]【】]{1,80}?)(?:\s*[/|│]\s*|\s+[lI]\s+)([^/|()[\]【】]{1,80}?)\s*[\]】)]/u)
  if (!match) return
  const [translated, title, artist] = match.slice(1).map(clean)
  if (![translated, title, artist].every(s => s && !tag.test(s) && !marker.test(s))) return
  if (!/[가-힣]/.test(translated) || !/[a-zぁ-ヿ一-龯]/i.test(title)) return
  return { title, artist, translated }
}
export function titleVariants(raw) {
  if (!safe(raw)) return []
  const credit = originalCredit(raw)
  if (credit) return [credit.title, credit.translated].filter(Boolean)
  const text = raw.normalize('NFKC').replace(/_/g, ' ')
    .replace(/[『「【]/g, '(').replace(/[』」】]/g, ')')
  const jp = /[ぁ-ヿ一-龯]/
  const ko = /[가-힣]/
  for (const m of text.matchAll(/([^()[\]【】|/–—-]{1,80})\s*[(\[]\s*([^()[\]【】|/]{1,80})[)\]]/gu)) {
    const left = clean(m[1].replace(/^(?:cover|커버곡?)\s*/i, ''))
    const right = clean(m[2])
    if ([left, right].some((x) => !x || tag.test(x) || marker.test(x))) continue
    if (ko.test(left) && jp.test(right) && !ko.test(right)) return [right, left]
    if (jp.test(left) && ko.test(right) && !jp.test(right)) return [left, right]
  }
  // Older versions joined fragments after removing the closing parentheses.
  const broken = text.match(/([가-힣][가-힣 ]{0,45})\s*\(\s*([ぁ-ヿ一-龯ー]+)(?=\s|$)/u)
  if (broken) return [broken[2], clean(broken[1])]
  return []
}

export function pickVariant(tracks, title, duration) {
  const exact = tracks.filter((t) => normalize(t.title) === normalize(title))
  if (new Set(exact.map((t) => normalize(t.artist))).size <= 1)
    return pickCover(exact, [title], duration, true)
  // Several recordings share a title. Only use a single time-coded candidate
  // with a close duration, otherwise leave the choice to the listener.
  if (!duration) return
  const synced = exact.filter((t) => t.synced)
  if (new Set(synced.map((t) => normalize(t.artist))).size !== 1) return
  return pickCover(
    synced.filter((t) => Math.abs(t.duration - duration) <= Math.max(6, duration * 0.07)),
    [title],
    duration,
    true,
  )
}

export function mediaQuery(media) {
  const credit = originalCredit(media?.title)
  if (credit) return { parts: [credit.title, credit.artist], marked: true, credit }
  const parts = coverParts(media?.title, true, media?.artist)
  if (!parts.length) return
  const marked = isCover(media.title.normalize('NFKC')) ||
    stripPerformer(media.title, media.artist, false) !== clean(media.title)
  // Only consider plausible song titles when the video has no cover label.
  if (
    !marked &&
    (media.title.length > 120 || (media.duration && (media.duration < 30 || media.duration > 900)))
  )
    return
  const variants = titleVariants(media.title)
  if (variants.length) {
    const other = parts.filter((p) => !variants.includes(p))
    return { parts: [...variants, ...other].slice(0, 3), marked, variants }
  }
  const artist = media.artist?.trim().replace(/\s*-\s*Topic$/i, '')
  if (
    !marked && parts.length === 1 &&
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

export function importTitles(media) {
  const credit = originalCredit(media?.title)
  if (credit) return [credit.title, credit.translated].filter(Boolean)
  const parts = coverParts(media?.title, true, media?.artist)
  if (!parts.length) return []
  const variants = titleVariants(media.title)
  if (variants.length) return variants
  if (parts.length === 1) return parts
  const pair = splitPair(media.title)
  if (pair && !isCover(media.title) && !suffix.test(media.title.trim())) return [media.title.trim()]
  // Keep ambiguous fragments separate. An uploader is not necessarily the artist.
  if (isCover(media.title.normalize('NFKC')) || /[|/｜／]/.test(media.title)) return parts.slice(0, 2)
  if (parts.length === 2 && suffix.test(media.title.trim())) return [parts[1], parts[0]]
  return [parts.slice(0, 2).join(' ')]
}

export function pickCover(tracks, parts, duration, marked = true) {
  const names = parts.map(normalize).filter(Boolean)
  let exact = tracks.filter((t) => names.includes(normalize(t.title)))
  const paired = exact.filter((t) =>
    names.some((name) => name !== normalize(t.title) && normalize(t.artist) === name),
  )
  if (paired.length) exact = paired
  else {
    // A close runtime cannot disambiguate different songs with the same name.
    if (new Set(exact.map((t) => normalize(t.artist))).size > 1) return
    if (!marked && (!duration || names.length > 1)) return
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

export function youtubeId(value) {
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol)) return null
    let id
    if (url.hostname === 'youtu.be') id = url.pathname.slice(1)
    else if (
      ['www.youtube.com', 'youtube.com', 'music.youtube.com', 'm.youtube.com'].includes(url.hostname)
    ) {
      if (url.pathname === '/watch') id = url.searchParams.get('v')
      else id = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)$/)?.[1]
    }
    return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? id : null
  } catch {
    return null
  }
}
