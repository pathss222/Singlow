import { parse } from '../public/lyrics.js'
import assert from 'node:assert/strict'
for (const [title, expected, artist] of [
  ['GETCHA! (Giga & KIRA) - 유즈하 리코 x 아오쿠모 린 (Yuzuha Riko x Aokumo Rin) Cover', 'GETCHA!', 'Giga & KIRA'],
  ['스텔라이브 (StelLive) | Twinkle', 'Twinkle', '스텔라이브'],
  ['Aseri / ”am00:02”', 'am00:02', 'Aseri'],
]) {
  assert.deepEqual(mediaQuery({title}).credit, {title: expected, artist})
}
import { coverParts, mediaQuery, pickCover, pickSong } from '../public/tracks.js'
assert.equal(parse('[00:00]Konbanwa\n[00:00]こんばんは', 15).lines[0].text, 'こんばんは')
const native = {
  title: '星空',
  artist: '夜音',
  synced: true,
  duration: 215,
  text: '[00:00.00]こんばんは',
}
const roman = { ...native, text: '[00:00.00]Konbanwa' }
const other = { ...native, artist: 'Sample' }
for (const title of [
  '夜音 - 星空 (Cover by A)',
  '【歌ってみた】 星空 / 夜音',
  '夜音『星空』 covered by X',
  '[커버] 밤하늘 | sample',
]) {
  const parts = coverParts(title)
  assert.equal(parts.length, 2)
  if (!title.includes('밤하늘')) assert.equal(pickCover([roman, other, native], parts, 215), native)
}
assert.deepEqual(coverParts('星空 / Cover by Singer'), ['星空'])
assert.deepEqual(coverParts('普通の動画'), [])
assert.deepEqual(coverParts('Discover later'), [])
assert.deepEqual(coverParts('https://example.org/cover'), [])
assert.equal(pickSong([roman, native], '星空', '夜音'), native)
assert.equal(pickCover([native, other], ['星空'], 210), undefined)
assert.equal(pickCover([native], ['星空'], 100), undefined)
assert.equal(pickCover([native], ['星空'], 210), native)
console.log('Cover titles, disambiguation and Japanese priority PASS')
for (const title of [
  '「星空」- 夜音 / covered by X',
  '星空／夜音【歌ってみた】',
  '[歌ってみた] 星空-夜音【Singer】',
  'Cover by Singer | 夜音 - 星空',
  '夜音 - 밤하늘 (星空) | cover',
  '【Singer】星空 / 夜音 歌いました',
  '夜音 - 星空',
  '星空 / 夜音 - YouTube Music',
]) {
  const { parts, marked } = mediaQuery({ title, duration: 310 })
  assert.equal(pickCover([other, native], parts, 310, marked), native, title)
}
assert.deepEqual(mediaQuery({ title: '星空', artist: '夜音 - Topic' }), {
  parts: ['星空', '夜音'],
  marked: false,
})
assert.equal(mediaQuery({ title: 'Live discussion', duration: 1800 }), undefined)
assert.equal(mediaQuery({ title: 'https://example.org/cover', duration: 180 }), undefined)
assert.equal(pickCover([native], ['星空'], null, true), native)
assert.equal(pickCover([native], ['星空'], null, false), undefined)
assert.equal(pickCover([native], ['星空'], 222, false), native)
assert.equal(pickCover([native, other], ['星空'], 222, false), undefined)
console.log('Unmarked title, aliases, channel metadata and longer arrangement PASS')
const { introCue, additionalTime } = await import('../public/interlude.js')
const introLines = [
  { time: 0, text: '♪ ♪ ♪' },
  { time: 9, text: '첫 줄' },
]
const intro = introCue(introLines, 4, 2.8, 0)
assert.equal(intro.limit, 8.49)
assert.equal(introCue(introLines, 30, 2.8, 0), null)
assert.equal(additionalTime(intro, 14.5, 0.5), 5)
assert.equal(additionalTime(intro, 6.5, 0.5), -3)
assert.equal(additionalTime(intro, 6.5, 0.5, false), 0)
assert.equal(additionalTime({ cue: 16 }, 14.25, 0.5), 0)
assert.equal(additionalTime({ cue: 16 }, 15.25, 0.5), -1.25)
console.log('Early and delayed vocal entry, mid-song guard PASS')
const { nextPhrase } = await import('../public/interlude.js')
const cues = [{time: 58, text: 'A'}, {time: 61, text: 'B'}]
assert.equal(nextPhrase(cues, 60.8, 2.6, 0), null)
const remix = nextPhrase(cues, 60.8, 2.6, 0, true)
assert.equal(remix.cue, 61)
assert.equal(additionalTime(remix, 76.5, 0.5), 15)
for (const separator of ['l', 'I', '|', '/']) {
  const title = '제육감 [第六感 ' + separator + ' Reol] / 시즈키 토아(Shizuki Toa) Cover'
  assert.deepEqual(mediaQuery({title}).parts, ['第六感', 'Reol'])
}
assert.deepEqual(mediaQuery({ title: '제육감 THE SIXTH SENSE (Reol) / Hebi. Remix cover' }).parts, ['제육감', 'Reol'])
assert.deepEqual(mediaQuery({ title: '토키노 메리 - 어른(최예근 밴드) Live cover.' }).parts, ['어른','최예근 밴드'])

const { detectedBreak } = await import('../public/interlude.js')
const pause = detectedBreak(cues,62,2.6,0,1,195)
assert.equal(pause.cue,61)
assert.ok(pause.limit<61 && pause.cue+pause.grace===195)
const { themeAt } = await import('../public/landscape.js')
assert.deepEqual([0,3,4,6,7,16,17,19,20,23].map(themeAt),
  ['night','night','dawn','dawn','day','day','sunset','sunset','night','night'])
const { sameRecording } = await import('../public/tracks.js')
const video = {title:'[Cover] Uru - Prologue'}
assert.equal(sameRecording({title:'Prologue',artist:'Uru'},video),true)
assert.equal(sameRecording({title:'Uru',artist:'Kida'},video),false)
const wordLine=parse('[00:00]<00:00>Test <00:02>more<00:04>',6).lines[0]
assert.deepEqual(wordLine.words.map(w=>w.index),[0,5,9])
