"""Approximate Hangul readings for lyrics. Preserve words we cannot pronounce."""

import re
import threading
from functools import lru_cache


local = threading.local()
initials = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
vowels = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"
finals = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"


def syllable(c, v):
    return chr(44032 + (initials.index(c) * 21 + vowels.index(v)) * 28)


def close(s, c, extra):
    if s and "가" <= s[-1] <= "힣" and (ord(s[-1]) - 44032) % 28 == 0:
        return s[:-1] + chr(ord(s[-1]) + finals.index(c))
    return s + extra


kana = dict(
    zip(
        "アイウエオカキクケコガギグゲゴサシスセソザジズゼゾタチツテトダヂヅデドナニヌネノハヒフヘホバビブベボパピプペポマミムメモヤユヨラリルレロワヲヴァィゥェォ",
        "아이우에오카키쿠케코가기구게고사시스세소자지즈제조타치츠테토다지즈데도나니누네노하히후헤호바비부베보파피푸페포마미무메모야유요라리루레로와오브아이우에오",
    )
)
pairs = {
    a + b: syllable(c, v)
    for a, c in zip("キギニヒビピミリ", "ㅋㄱㄴㅎㅂㅍㅁㄹ")
    for b, v in zip("ャュョ", "ㅑㅠㅛ")
}
pairs.update(
    dict(
        zip(
            [
                "シャ",
                "シュ",
                "ショ",
                "シェ",
                "ジャ",
                "ジュ",
                "ジョ",
                "ジェ",
                "チャ",
                "チュ",
                "チョ",
                "チェ",
                "ティ",
                "ディ",
                "ファ",
                "フィ",
                "フェ",
                "フォ",
                "ウィ",
                "ウェ",
                "ウォ",
                "トゥ",
                "ドゥ",
            ],
            "샤슈쇼셰자주조제차추초체티디파피페포위웨워투두",
        )
    )
)


def katakana(s):
    out = ""
    i = 0
    while i < len(s):
        ch = s[i]
        nxt = s[i + 1 : i + 2]
        if ch + nxt in pairs:
            out += pairs[ch + nxt]
            i += 1
        elif ch == "ー" and out and "가" <= out[-1] <= "힣":
            v = vowels[(ord(out[-1]) - 44032) // 28 % 21]
            out += syllable(
                "ㅇ", dict(zip("ㅑㅕㅛㅠㅖㅘㅝㅟ", "ㅏㅓㅗㅜㅔㅏㅓㅣ")).get(v, v)
            )
        elif ch == "ン":
            c = (
                "ㅇ"
                if nxt and nxt in "カキクケコガギグゲゴ"
                else "ㅁ"
                if nxt and nxt in "バビブベボパピプペポマミムメモ"
                else "ㄴ"
            )
            out = close(out, c, "응")
        elif ch == "ッ":
            out = close(out, "ㄱ" if nxt and nxt in "カキクケコ" else "ㅅ", "")
        else:
            out += kana.get(ch, ch)
        i += 1
    return out


def japanese(s):
    if not hasattr(local, "tagger"):
        from fugashi import Tagger

        local.tagger = Tagger()
    out = []
    for t in local.tagger(s):
        sound = t.feature.pron or "".join(
            chr(ord(c) + 96) if "ぁ" <= c <= "ゖ" else c for c in t.surface
        )
        # UniDic prefers the formal reading for the pronoun, even in casual lyrics.
        if t.surface == "私" and t.feature.pos1 == "代名詞":
            sound = "ワタシ"
        if not out or t.feature.pos1 not in ("助詞", "助動詞", "接尾辞", "補助記号"):
            out.append("")
        out[-1] += katakana(sound)
    return " ".join(out)


@lru_cache(maxsize=1)
def _pronunciations():
    """Load English only on demand. Keep one compact pronunciation per word."""
    import cmudict

    first = {}
    with cmudict.dict_stream() as stream:
        for line in stream:
            word, _, phones = line.partition(b"#")[0].strip().partition(b" ")
            if phones:
                first.setdefault(word.partition(b"(")[0].decode(), phones)
    return first


common = dict(
    pair.split(":")
    for pair in ["a:어", "i:아이", "i'm:아임", "i'll:아일", "i've:아이브", "you'd:유드", "you're:유어", "you:유", "your:유어", "my:마이", "me:미", "to:투", "the:더", "this:디스", "that:댓", "it's:잇츠", "it:잇", "is:이즈", "for:포", "all:올", "of:오브", "we:위", "are:아", "you’re:유어", "and:앤드", "can't:캔트", "don't:돈트", "want:원트", "love:러브", "with:위드", "just:저스트", "like:라이크", "night:나이트", "light:라이트", "in:인", "on:온", "one:원", "can:캔", "again:어겐", "feel:필", "dream:드림", "heart:하트", "baby:베이비", "shining:샤이닝", "sky:스카이", "hello:헬로", "world:월드", "every:에브리", "together:투게더", "never:네버", "stay:스테이", "out:아웃", "song:송", "sing:싱"]
)
cons = dict(
    zip(
        ["B", "CH", "D", "DH", "F", "G", "HH", "JH", "K", "L", "M", "N", "NG", "P", "R", "S", "SH", "T", "TH", "V", "W", "Y", "Z", "ZH"],
        "ㅂㅊㄷㄷㅍㄱㅎㅈㅋㄹㅁㄴㅇㅍㄹㅅㅅㅌㅅㅂㅇㅇㅈㅈ",
    )
)
vow = dict(
    zip(
        ["AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW"],
        ["아", "애", "어", "오", "아우", "아이", "에", "어", "에이", "이", "이", "오", "오이", "우", "우"],
    )
)


@lru_cache(maxsize=4096)
def english(word):
    key = word.lower().replace("’", "'")
    if key in common:
        return common[key]
    pronunciation = _pronunciations().get(key)
    if not pronunciation:
        return word
    phones = [p.rstrip("012") for p in pronunciation.decode().split()]
    out = ""
    onset = None
    for i, p in enumerate(phones):
        nxt = phones[i + 1] if i + 1 < len(phones) else None
        if p in vow:
            v = vow[p]
            if onset in ["W", "Y", "SH", "CH", "JH", "ZH"]:
                v = (
                    {
                        "아": "와",
                        "애": "왜",
                        "에": "웨",
                        "어": "워",
                        "오": "워",
                        "이": "위",
                    }
                    if onset == "W"
                    else {"아": "야", "어": "여", "우": "유", "오": "요", "에": "예"}
                ).get(v[0], v[0]) + v[1:]
            out += (
                chr(ord(v[0]) + (initials.index(cons.get(onset, "ㅇ")) - 11) * 588)
                + v[1:]
            )
            onset = None
        elif p not in cons:
            return word
        elif nxt in vow:
            onset = p
        elif p == "R":
            continue
        elif p in ["M", "N", "NG", "L", "P", "K"]:
            out = close(
                out, {"K": "ㄱ", "P": "ㅂ"}.get(p, cons[p]), syllable(cons[p], "ㅡ")
            )
        else:
            out += syllable(cons[p], "ㅣ" if p in ("SH", "CH", "JH") else "ㅡ")
    return out or word


zh_first = dict(
    zip(
        [
            "b",
            "p",
            "m",
            "f",
            "d",
            "t",
            "n",
            "l",
            "g",
            "k",
            "h",
            "j",
            "q",
            "x",
            "zh",
            "ch",
            "sh",
            "r",
            "z",
            "c",
            "s",
        ],
        "ㅂㅍㅁㅍㄷㅌㄴㄹㄱㅋㅎㅈㅊㅅㅈㅊㅅㄹㅉㅊㅆ",
    )
)
zh_last = dict(
    x.split(":")
    for x in ["a:아", "o:오", "e:어", "ai:아이", "ei:에이", "ao:아오", "ou:오우", "an:안", "en:언", "ang:앙", "eng:엉", "ong:옹", "er:얼", "i:이", "ia:야", "ie:예", "iao:야오", "iu:유", "iou:유", "ian:옌", "in:인", "iang:양", "ing:잉", "iong:융", "u:우", "ua:와", "uo:워", "uai:와이", "ui:웨이", "uei:웨이", "uan:완", "un:운", "uen:운", "uang:왕", "ueng:웡", "v:위", "ü:위", "ve:웨", "üe:웨", "van:위안", "üan:위안", "vn:윈", "ün:윈"]
)


def chinese(s):
    from pypinyin import Style, lazy_pinyin

    head = lazy_pinyin(s, style=Style.INITIALS, strict=True)
    tail = lazy_pinyin(s, style=Style.FINALS, strict=True)
    out = []
    for ch, c, v in zip(s, head, tail):
        part = zh_last.get(v)
        if c in ["zh", "ch", "sh", "r", "z", "c", "s"] and v == "i":
            part = "으"
        if c == "sh" and v == "i":
            part = "이"
        out.append(
            chr(ord(part[0]) + (initials.index(zh_first.get(c, "ㅇ")) - 11) * 588)
            + part[1:]
            if part
            else ch
        )
    return "".join(out)


# Decode whole romanized lines, never isolated English words in Japanese text.
_romaji = dict(
    zip(
        (
            "a i u e o ka ki ku ke ko ga gi gu ge go sa shi su se so za ji zu ze zo "
            "ta chi tsu te to da di du de do na ni nu ne no ha hi fu he ho ba bi bu be bo "
            "pa pi pu pe po ma mi mu me mo ya yu yo ra ri ru re ro wa wo"
        ).split(),
        "アイウエオカキクケコガギグゲゴサシスセソザジズゼゾタチツテトダヂヅデドナニヌネノハヒフヘホバビブベボパピプペポマミムメモヤユヨラリルレロワヲ",
        strict=True,
    )
)
_romaji.update(
    si="シ",
    ti="チ",
    tu="ツ",
    hu="フ",
    zi="ジ",
    wi="ウィ",
    we="ウェ",
    vu="ヴ",
    she="シェ",
    che="チェ",
    je="ジェ",
)
for prefix, base in zip(
    "ky gy sh sy j jy zy ch ty cy ny hy by py my ry".split(),
    "キギシシジジジチチチニヒビピミリ",
    strict=True,
):
    for vowel, suffix in zip("auo", "ャュョ"):
        _romaji[prefix + vowel] = base + suffix

_latin = re.compile(r"[a-zāīūēōâîûêô]+(?:['’][a-zāīūēōâîûêô]+)*", re.I)
_clues = set(
    (
        "kimi boku bokura kimiwo watashi atashi anata omae watashitachi kimiwa ore "
        "kono sono ano konna sonna nani nande doushite naze itsumo zutto "
        "aitai suki ai yume hitori ima kokoro sekai sora hikari yoru mada mata "
        "kaze koto hitotsu koe dake demo soshite mirai shiranai watashiwa kyou ashita "
        "koi mienai daisuki arigatou sayonara shite dare hito shita kitto"
    ).split()
)
_particles = set(
    "wa wo ga mo ni no de to e yo ne na ka da desu kara made kedo tte".split()
)


@lru_cache(2500)
def _decode(word):
    s = (
        word.lower()
        .replace("’", "'")
        .translate(
            str.maketrans(dict(zip("āīūēōâîûêô", ["aa", "ii", "uu", "ee", "oo"] * 2)))
        )
    )
    out = []
    i = 0
    while i < len(s):
        ch = s[i]
        nxt = s[i + 1 : i + 2]
        if ch == "n" and (not nxt or nxt not in "aiueoy"):
            out.append("ン")
            i += 2 if nxt == "'" else 1
        elif ch == "m" and nxt in ("b", "p", "m"):
            out.append("ン")
            i += 1
        elif (ch == nxt and ch not in "aiueo") or s.startswith("tch", i):
            out.append("ッ")
            i += 1
        else:
            for length in (3, 2, 1):
                part = s[i : i + length]
                if part in _romaji:
                    out.append(_romaji[part])
                    i += len(part)
                    break
            else:
                return ""
    return "".join(out)


def _romaji_line(line, lang):
    if lang == "zh" or re.search("[ぁ-ヿ㐀-鿿가-힣]", line):
        return None
    words = [w.lower() for w in _latin.findall(line)]
    if not words or not all(_decode(w) for w in words):
        return None
    clues = sum(w in _clues for w in words)
    particle = any(w in _particles for w in words)
    unfamiliar = [w for w in words if w not in common and w not in _pronunciations()]
    distinct = any(len(w) >= 5 for w in unfamiliar)
    if (len(unfamiliar) >= 2 and distinct) or (lang == "ja" and unfamiliar):
        return words
    if not (
        clues >= 2 or (clues and (particle or distinct)) or (distinct and particle)
    ):
        if lang != "ja" or not (clues or distinct):
            return None
    return words


def captions(lines, lang="auto"):
    jp = lang == "ja" or (lang == "auto" and re.search("[ぁ-ヿ]", " ".join(lines)))

    def segment(m):
        w = m[0]
        if w[0].isascii():
            return english(w)
        return japanese(w) if jp or re.search("[ぁ-ヿ]", w) else chinese(w)

    results = []
    decoded = [_romaji_line(line, lang) for line in lines]
    romanized_track = sum(bool(x) for x in decoded) >= 2
    for s, words in zip(lines, decoded):
        if not words and romanized_track:
            words = _romaji_line(s, "ja")
        if words:
            kana_text = _latin.sub(
                lambda m: "".join(
                    chr(ord(c) - 96) if "ァ" <= c <= "ヶ" else c for c in _decode(m[0])
                ),
                s,
            )
            sound = _latin.sub(lambda m: katakana(_decode(m[0])), s)
            # Join short particles without swallowing punctuation or line boundaries.
            parts = re.split(r"(\s+)", sound)
            if len(parts) == len(words) * 2 - 1:
                for i, word in enumerate(words[1:], 1):
                    if word in _particles:
                        parts[2 * i - 1] = ""
                sound = "".join(parts)
            results.append(dict(text=kana_text, reading=sound, romanized=True))
            continue
        sound = re.sub(r"[A-Za-z]+(?:['’][A-Za-z]+)*|[ぁ-ヿ㐀-鿿々]+", segment, s)
        results.append(dict(text=s, reading=sound if sound != s else ""))
    return results


def convert(lines, lang="auto"):
    return [item["reading"] for item in captions(lines, lang)]
