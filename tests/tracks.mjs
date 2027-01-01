import { parse } from '../public/lyrics.js'
import assert from 'node:assert/strict'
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
