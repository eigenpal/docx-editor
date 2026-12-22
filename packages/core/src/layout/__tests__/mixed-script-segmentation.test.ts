// Text without joined characters is split directly, not by the platform segmenter. The direct
// split must give the platform's own characters for every input, because font slots (`w:rFonts`,
// CT_Fonts, ECMA-376 Part 1 §17.3.2.26), line breaks, and caret stops all read them.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import {
  backspaceBoundary,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  resetGraphemeBoundary,
  segmentGraphemes,
  setGraphemeBoundary,
  type GraphemeSegment,
} from '../grapheme.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';

const platform = new Intl.Segmenter('und', { granularity: 'grapheme' });
const platformSegments = (text: string): GraphemeSegment[] =>
  Array.from(platform.segment(text), ({ segment, index }, at) => ({
    index: at,
    text: segment,
    utf16From: index,
    utf16To: index + segment.length,
  }));

/** Runs `work` and returns how many texts the platform segmenter split for it. */
function platformCalls(work: () => void): number {
  const spy = spyOn(Intl.Segmenter.prototype, 'segment');
  try {
    work();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

afterEach(() => resetGraphemeBoundary());

const SCRIPTS = {
  latin: 'Café Łódź 12½ ﬁ “quoted” – €5',
  greek: 'Ελληνικά ώρα ἀρχή',
  cyrillic: 'Кириллица ѣ Ґ',
  hebrew: 'עברית מ־ל',
  arabic: 'العربية، ٣٤؟ پژ',
  thai: 'ไทย ภาษา ๑๒',
  japanese: '日本語の文章、カタカナー「引用」',
  chinese: '中文段落。（全角）１２％',
  korean: '한국어 문단 ㄱㄴ',
  symbols: 'a\u00a0b\u200bc \uf0b7 → ✓ ▲ ￼\t\n',
};

test('text of independent characters splits without the platform segmenter', () => {
  for (const [name, text] of Object.entries(SCRIPTS)) {
    // Each text is new here, so an answer kept for an earlier text cannot hide a call.
    let segments: readonly GraphemeSegment[] = [];
    expect([name, platformCalls(() => (segments = segmentGraphemes(text)))]).toEqual([name, 0]);
    expect(segments).toEqual(platformSegments(text));
  }
  const mixed = Object.values(SCRIPTS).join('\u0000');
  expect(platformCalls(() => segmentGraphemes(mixed))).toBe(0);
  expect(segmentGraphemes(mixed)).toEqual(platformSegments(mixed));
});

test('every basic plane character keeps the platform boundaries beside each kind of neighbor', () => {
  const wrong: string[] = [];
  for (let code = 0; code <= 0xffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = String.fromCharCode(code);
    // A letter, both kinds of Hangul syllable, a pictograph, a control, and itself.
    const text = `a${c}가${c}각${c}©${c}${c}\n${c}か${c}`;
    const expected = platformSegments(text);
    const actual = segmentGraphemes(text);
    if (
      actual.length !== expected.length ||
      actual.some((segment, at) => segment.utf16To !== expected[at]!.utf16To)
    )
      wrong.push(`U+${code.toString(16)}`);
  }
  expect(wrong).toEqual([]);
});

test('an unassigned code point goes to the platform, which knows if it became a mark', () => {
  const direct: string[] = [];
  for (let code = 0; code <= 0xffff; code += 1) {
    const c = String.fromCharCode(code);
    if (!/\p{Cn}/u.test(c)) continue;
    if (platformCalls(() => segmentGraphemes(`a${c}b`)) === 0)
      direct.push(`U+${code.toString(16)}`);
  }
  expect(direct).toEqual([]);
});

// Ordinary words with marks. The expected characters are literal, not the platform's answer.
const MARKED_WORDS = {
  thai: ['ที่นี่น้ำผู้ใหญ่', ['ที่', 'นี่', 'น้ำ', 'ผู้', 'ใ', 'ห', 'ญ่']],
  arabicVowels: ['مُحَمَّدٌ', ['مُ', 'حَ', 'مَّ', 'دٌ']],
  hebrewPoints: ['שָׁלוֹם', ['שָׁ', 'ל', 'וֹ', 'ם']],
  devanagari: ['भाषा', ['भा', 'षा']],
} as const;

test('words with marks use the platform and keep each mark on its letter', () => {
  for (const [name, [word, characters]] of Object.entries(MARKED_WORDS)) {
    let segments: readonly GraphemeSegment[] = [];
    expect([name, platformCalls(() => (segments = segmentGraphemes(word)))]).toEqual([name, 1]);
    expect(segments.map((segment) => segment.text)).toEqual([...characters]);
    // One marked word sends the independent characters beside it to the platform too.
    const mixed = `Ελ 日本 ${word} 한국`;
    expect([name, platformCalls(() => (segments = segmentGraphemes(mixed)))]).toEqual([name, 1]);
    expect(segments.map((segment) => segment.text)).toEqual([
      ...'Ελ 日本 ',
      ...characters,
      ...' 한국',
    ]);
  }
});

const JOINED = {
  accent: ['cafe', '\u0301'],
  cyrillicMark: ['Кирилл', '\u0483'],
  hebrewPoint: ['של', '\u05c1'],
  arabicVowel: ['العرب', '\u064b'],
  arabicPrepend: ['\u0600', '٣'],
  thaiTone: ['ไท', '\u0e49'],
  thaiAm: ['น', '\u0e33'],
  hindi: ['ह', '\u093f'],
  soundMark: ['か', '\u3099'],
  halfWidthSoundMark: ['ﾊ', '\uff9f'],
  jamo: ['가', '\u11a8'],
  ideographicTone: ['中', '\u302a'],
  keycap: ['1', '\ufe0f\u20e3'],
  emojiPresentation: ['©', '\ufe0f'],
  family: ['👩', '\u200d👧'],
  flag: ['🇵', '🇱'],
  lineEnd: ['\r', '\n'],
  supplementaryHan: ['\ud842', '\udfb7'],
} as const;

test('a joined character stays whole between text of any script', () => {
  for (const [name, [base, tail]] of Object.entries(JOINED)) {
    const text = `日本 ${base}${tail} العربية`;
    expect([name, segmentGraphemes(text)]).toEqual([name, platformSegments(text)]);
    const start = 3;
    const end = start + base.length + tail.length;
    expect([name, nextGraphemeBoundary(text, end - 1)]).toEqual([name, end]);
    expect([name, previousGraphemeBoundary(text, end)]).toEqual([
      name,
      platformSegments(text).findLast((segment) => segment.utf16To <= end)!.utf16From,
    ]);
  }
  // Backspace removes the tone mark alone, then the letter it was on.
  expect(backspaceBoundary('ไท\u0e49', 3)).toBe(2);
  expect(backspaceBoundary('ไท', 2)).toBe(1);
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const FACES = ['Calibri', 'Arial', 'Times New Roman', 'Courier New'];
const texts = Object.values(SCRIPTS).map((text) => text.replace(/[\u0000-\u001f]/g, ' '));

/** Paragraphs whose runs change script and face, in the body and in an auto-fit table. */
function mixedDocument(faces: readonly string[], extra = ''): string {
  const run = (at: number) => {
    const face = (step: number) => faces[(at + step) % faces.length]!;
    const text = texts[at % texts.length]!;
    return (
      `<w:r><w:rPr><w:rFonts w:ascii="${face(0)}" w:hAnsi="${face(1)}" w:eastAsia="${face(2)}" ` +
      `w:cs="${face(3)}"/>${/[\u0590-\u07bf]/.test(text) ? '<w:rtl/>' : ''}` +
      '<w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ar-SA"/></w:rPr>' +
      `<w:t xml:space="preserve">${text}${extra} ${at}</w:t></w:r>`
    );
  };
  const paragraph = (at: number, rtl = false) =>
    `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}${run(at)}${run(at + 1)}${run(at + 2)}</w:p>`;
  const rows = texts.map(
    (_, at) => `<w:tr><w:tc><w:p>${run(at)}</w:p></w:tc><w:tc>${paragraph(at + 3)}</w:tc></w:tr>`
  );
  return (
    `<w:document xmlns:w="${W}"><w:body>` +
    texts.map((_, at) => paragraph(at, at % 3 === 0)).join('') +
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.join('')}</w:tbl>` +
    '<w:sectPr><w:pgSz w:w="6000" w:h="6000"/><w:pgMar w:top="400" w:right="400" ' +
    'w:bottom="400" w:left="400" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>'
  );
}

function pagesOf(xml: string) {
  // Read again for each layout, so no answer kept for a node reaches the next one.
  const part = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!part.ok) throw new Error(part.reason);
  return layoutSemanticDocument(part.part, 0, { measurer: createFixedMeasurer(6, 13) }).pages;
}

test('mixed scripts and faces lay out as they do with the platform segmenter alone', () => {
  const cases = {
    faces: mixedDocument(FACES),
    changedFaces: mixedDocument([...FACES].reverse()),
    oneFace: mixedDocument(['Calibri']),
    marks: mixedDocument(FACES, ' हिन्दी か\u3099 é ไท\u0e49 👩‍👧'),
  };
  for (const [name, xml] of Object.entries(cases)) {
    let direct: ReturnType<typeof pagesOf> = [];
    const calls = platformCalls(() => (direct = pagesOf(xml)));
    setGraphemeBoundary({ segment: platformSegments });
    const expected = pagesOf(xml);
    resetGraphemeBoundary();
    expect(expected.length).toBeGreaterThan(1);
    expect([name, direct]).toEqual([name, expected]);
    // Only a joined character needs the platform.
    if (name === 'marks') expect(calls).toBeGreaterThan(0);
    else expect([name, calls]).toEqual([name, 0]);
  }
});
