// A space beside a no-break space is no line-break opportunity (compatibility rule
// `noBreakSpaceJoinsSpaces`, compatibility mode 14 and later).
//
// ECMA-376 Part 1 does not define line breaking for run text (§17.3.3.31 `t`, `CT_Text`;
// §17.3.2.25 `r`, `CT_R`). From compatibility mode 14 (§17.15.3.4 `compatSetting`), a run of
// spaces (U+0020) that touches U+00A0 joins the words around it, on either side of the
// no-break space and across runs. Earlier modes break at the space.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';
import { cjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import { cjkTypographyFromSettings, DEFAULT_CJK_TYPOGRAPHY } from '../cjk-typography.ts';
import { noBreakSpaceJoins, pieceJoins, type PieceJoins } from '../no-break-space-joins.ts';
import { paragraphWordBreaks } from '../paragraph-word-breaks.ts';
import { paragraphWordCuts } from '../paragraph-word-cuts.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { loadBody } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NBSP = '\u00a0';
// Every character is 10 pt wide, spaces and no-break spaces too.
const measurer: TextMeasurer = {
  measure: (text) => [...text].length * 10,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

function part(name: string, xml: string) {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
type Mode = number | 'none';
/** The style cascade of a document that declares `mode`, or no mode. */
const cascade = (mode: Mode) =>
  buildStyleCascadeTable(
    part('/word/styles.xml', `<w:styles xmlns:w="${W}"/>`).root,
    undefined,
    part(
      '/word/settings.xml',
      `<w:settings xmlns:w="${W}"><w:compat>` +
        (mode === 'none'
          ? ''
          : '<w:compatSetting w:name="compatibilityMode" ' +
            `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`) +
        '</w:compat></w:settings>'
    ).root
  );
const run = (text: string, props = '') =>
  `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const TAB = '<w:r><w:tab/></w:r>';

/** One paragraph of `runs` on a `width` pt measure in a document that declares `mode`. */
function layout(runs: string | readonly string[], width: number, mode: Mode = 15, jc = 'left') {
  const body = [runs]
    .flat()
    .map((text) => (text.startsWith('<') ? text : run(text)))
    .join('');
  return layoutSemanticDocument(
    loadBody(
      `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr>${body}</w:p>` +
        `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="6000"/>` +
        '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
    ),
    1,
    {
      measurer,
      compatibilityMode: mode === 'none' ? undefined : mode,
      styleCascade: cascade(mode),
    }
  );
}
const texts = (result: ReturnType<typeof layout>) =>
  linesOf(result).map((line) => line.spans.map((span) => span.text).join(''));

describe('the seams a no-break space closes', () => {
  test('a run of spaces that touches U+00A0 closes every seam from its start to its end', () => {
    // "ab  ~cd": the seam before the first space (2), between the spaces (3), and after
    // the last space (4).
    expect([...noBreakSpaceJoins(`ab  ${NBSP}cd`)!]).toEqual([2, 3, 4]);
    // "ab~ cd": the seam before the space (3) and after it (4).
    expect([...noBreakSpaceJoins(`ab${NBSP} cd`)!]).toEqual([3, 4]);
  });

  test('text without such a space closes nothing', () => {
    expect(noBreakSpaceJoins('ab cd')).toBeNull();
    expect(noBreakSpaceJoins(`ab${NBSP}cd ef`)).toBeNull();
    // The figure space and the narrow no-break space do not join a space.
    expect(noBreakSpaceJoins('ab \u2007cd \u202fef')).toBeNull();
  });

  test('the text edges, a tab, a line break, and an inline object keep their seams', () => {
    expect(noBreakSpaceJoins(` ${NBSP}ab${NBSP}c`)).toEqual(new Set([1]));
    expect([...noBreakSpaceJoins(`ab\t ${NBSP}cd`)!]).toEqual([4]);
    expect([...noBreakSpaceJoins(`ab${NBSP} \tcd`)!]).toEqual([3]);
    expect([...noBreakSpaceJoins(`ab\n ${NBSP} \ufffccd`)!]).toEqual([4, 5]);
  });

  test('spaces after U+00A0 that end the text or a line close nothing', () => {
    expect(noBreakSpaceJoins(`ab${NBSP}  `)).toBeNull();
    expect(noBreakSpaceJoins(`ab${NBSP}  \ncd`)).toBeNull();
    // Spaces before U+00A0 at the text end still join: the no-break space is content.
    expect([...noBreakSpaceJoins(`ab  ${NBSP}`)!]).toEqual([2, 3, 4]);
  });
});

describe('the closed seams over layout pieces', () => {
  test('an inline picture or an equation between the space and U+00A0 keeps its break', () => {
    const before = { text: 'ab ' };
    const after = { text: `${NBSP}cd` };
    expect(pieceJoins([before, after])!.at(after, 0)).toBe(true);
    // The object is one U+FFFC, whatever text its piece carries.
    expect(pieceJoins([before, { text: ' ', inlineDrawing: {} }, after])).toBeNull();
    expect(pieceJoins([{ text: 'ab' }, { text: ' ', equation: {} }, after])).toBeNull();
  });

  test('a skipped piece adds no text: the pieces around it join', () => {
    const before = { text: 'ab ' };
    const hidden = { text: 'x y', hidden: true };
    const after = { text: `${NBSP}cd` };
    const pieces = [before, hidden, after];
    expect(pieceJoins(pieces)).toBeNull();
    const joins = pieceJoins(pieces, (piece) => 'hidden' in piece)!;
    expect([joins.at(before, 2), joins.at(before, 3), joins.at(after, 0)]).toEqual([
      true,
      true,
      true,
    ]);
    // A skipped piece has no seam of its own.
    expect([joins.at(hidden, 0), joins.at(hidden, 2), joins.inGroup(hidden, 0)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  test('every seam inside a joined group is in the group, and no other', () => {
    // "ab ~ c~d" is one group; "e~f" after the plain space is not.
    const piece = { text: `ab ${NBSP} c${NBSP}d e${NBSP}f` };
    const joins = pieceJoins([piece])!;
    const seamsOf = (text: string, at: PieceJoins<{ text: string }>, of: { text: string }) =>
      [...text, ''].flatMap((_, offset) => (at.inGroup(of, offset) ? [offset] : []));
    expect(seamsOf(piece.text, joins, piece)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    // A tab ends the group: "c~d" after it is a word of its own.
    const tabbed = { text: `a ${NBSP}b\tc${NBSP}d` };
    expect(seamsOf(tabbed.text, pieceJoins([tabbed])!, tabbed)).toEqual([1, 2, 3]);
  });
});

describe('the line-open decision at a closed seam', () => {
  test('an opportunity becomes a continuation, and a seam no cut may take stays forbidden', () => {
    const text = `a${NBSP} b a${NBSP} \u200bb`;
    const piece = { text, start: 0, end: text.length, props: [], style: DEFAULT_RUN_STYLE };
    const breaks = paragraphWordBreaks(
      paragraphWordCuts([piece], undefined, { noBreakSpaceJoinsSpaces: true })!
    );
    expect(breaks.decision(piece, 3, `a${NBSP} `, 'b ')).toBe('continues');
    // No line opens before a zero-width space, joined or not.
    expect(breaks.joinedAt(piece, 8)).toBe(true);
    expect(breaks.decision(piece, 8, `a${NBSP} `, '\u200bb')).toBe('forbidden');
    // A plain space keeps its opportunity.
    expect(breaks.decision(piece, 5, 'b ', `a${NBSP} `)).toBe('opens');
  });
});

describe('a space beside a no-break space in compatibility mode 14 and later', () => {
  // "aaaa bbbb " fits the 120 pt measure, and "~cccc" does not fit after it.
  const BEFORE = `aaaa bbbb ${NBSP}cccc dddd`;
  const AFTER = `aaaa bbbb${NBSP} cccc dddd`;

  test('a space before the no-break space moves its word to the next line', () => {
    expect(texts(layout(BEFORE, 120))).toEqual(['aaaa ', `bbbb ${NBSP}cccc `, 'dddd']);
  });

  test('a space after the no-break space keeps the next word on the line', () => {
    expect(texts(layout(AFTER, 120))).toEqual(['aaaa ', `bbbb${NBSP} cccc `, 'dddd']);
  });

  test('several spaces and several no-break spaces join as one does', () => {
    expect(texts(layout(`aaaa bbb  ${NBSP}ccc dddd`, 120))).toEqual([
      'aaaa ',
      `bbb  ${NBSP}ccc `,
      'dddd',
    ]);
    expect(texts(layout(`aaaa bb ${NBSP}${NBSP} cc dddd`, 120))).toEqual([
      'aaaa ',
      `bb ${NBSP}${NBSP} cc `,
      'dddd',
    ]);
  });

  test('the space and the no-break space join across runs with other formatting', () => {
    const expected = ['aaaa ', `bbbb ${NBSP}cccc `, 'dddd'];
    expect(texts(layout(['aaaa bbbb ', `${NBSP}cccc dddd`], 120))).toEqual(expected);
    expect(
      texts(layout(['aaaa bbbb', run(' ', '<w:b/>'), run(NBSP, '<w:i/>'), 'cccc dddd'], 120))
    ).toEqual(expected);
    expect(texts(layout([`aaaa bbbb${NBSP}`, run(' cccc dddd', '<w:b/>')], 120))).toEqual([
      'aaaa ',
      `bbbb${NBSP} cccc `,
      'dddd',
    ]);
  });

  test('a paragraph with East Asian text joins the same way', () => {
    // An East Asian language or an ideograph selects the paragraph-wide East Asian analysis.
    const japanese = (text: string) => run(text, '<w:lang w:eastAsia="ja-JP"/>');
    expect(texts(layout(japanese(BEFORE), 120))).toEqual(['aaaa ', `bbbb ${NBSP}cccc `, 'dddd']);
    expect(texts(layout(japanese(AFTER), 120))).toEqual(['aaaa ', `bbbb${NBSP} cccc `, 'dddd']);
    expect(texts(layout([japanese('aaaa bbbb '), japanese(`${NBSP}cccc dddd`)], 120))).toEqual([
      'aaaa ',
      `bbbb ${NBSP}cccc `,
      'dddd',
    ]);
    // The ideograph breaks on both sides; the joined space does not.
    expect(texts(layout(`aaaa 字 bbb ${NBSP}cccc dddd`, 120))).toEqual([
      'aaaa 字 ',
      `bbb ${NBSP}cccc `,
      'dddd',
    ]);
  });

  test('modes 14, 15, and 16 join; no mode and modes 11 and 12 break at the space', () => {
    for (const mode of [14, 15, 16])
      expect([mode, texts(layout(BEFORE, 120, mode))[0]]).toEqual([mode, 'aaaa ']);
    for (const mode of ['none', 11, 12] as const) {
      expect([mode, texts(layout(BEFORE, 120, mode))]).toEqual([
        mode,
        ['aaaa bbbb ', `${NBSP}cccc dddd`],
      ]);
      expect([mode, texts(layout(AFTER, 120, mode))]).toEqual([
        mode,
        [`aaaa bbbb${NBSP} `, 'cccc dddd'],
      ]);
    }
  });

  test('a paragraph with East Asian text has the same mode gate', () => {
    const japanese = run(BEFORE, '<w:lang w:eastAsia="ja-JP"/>');
    for (const mode of [14, 15, 16])
      expect([mode, texts(layout(japanese, 120, mode))[0]]).toEqual([mode, 'aaaa ']);
    // Earlier modes break the group: "bbbb" stays on the first line.
    for (const mode of ['none', 11, 12, 13] as const)
      expect([mode, texts(layout(japanese, 120, mode))[0]!.startsWith('aaaa bbbb')]).toEqual([
        mode,
        true,
      ]);
  });

  test('a joined space beside East Asian punctuation stays in the span of its text', () => {
    // No word cut falls after this space, so it adds no span of its own.
    const result = layout(`\uff08${NBSP} \uff09ab`, 120);
    expect(linesOf(result)[0]!.spans.map((span) => span.text)).toEqual([
      `\uff08${NBSP} `,
      '\uff09',
      'ab',
    ]);
  });

  test('a figure space or a narrow no-break space leaves the space breakable', () => {
    for (const other of ['\u2007', '\u202f'])
      expect(texts(layout(`aaaa bbbb ${other}cccc dddd`, 120))).toEqual([
        'aaaa bbbb ',
        `${other}cccc dddd`,
      ]);
  });

  test('a plain space and a plain no-break space wrap as before', () => {
    expect(texts(layout('aaaa bbbb cccc dddd', 120))).toEqual(['aaaa bbbb ', 'cccc dddd']);
    expect(texts(layout(`aaaa bbbb${NBSP}cccc dddd`, 120))).toEqual([
      'aaaa ',
      `bbbb${NBSP}cccc `,
      'dddd',
    ]);
  });

  test('a tab beside the group keeps its break opportunity', () => {
    // The word after the tab does not fit, so the tab opens the next line with it.
    const lines = texts(layout([`aaaa bb ${NBSP}`, TAB, 'cccccccc'], 120));
    expect(lines).toEqual([`aaaa bb ${NBSP}`, '\tcccccccc']);
  });

  test('a group wider than its line is cut by character, as a long word is', () => {
    // The group is 15 characters; the 100 pt measure holds 10.
    expect(texts(layout(`aa bbbbbb ${NBSP}ccccccc dd`, 100))).toEqual([
      'aa ',
      `bbbbbb ${NBSP}cc`,
      'ccccc dd',
    ]);
  });

  test('a group wider than its line is cut the same way beside East Asian text', () => {
    const japanese = (text: string) => run(text, '<w:lang w:eastAsia="ja-JP"/>');
    for (const runs of [`aaaa bbbbbbbb ${NBSP}c dd`, japanese(`aaaa bbbbbbbb ${NBSP}c dd`)]) {
      const result = layout(runs, 100);
      expect(texts(result)).toEqual(['aaaa ', `bbbbbbbb ${NBSP}`, 'c dd']);
      // No line runs past the 100 pt measure.
      for (const line of linesOf(result)) {
        const last = line.spans.findLast((span) => span.text.trim() !== '')!;
        expect(last.box.x + last.box.width - line.spans[0]!.box.x).toBeLessThanOrEqual(100.001);
      }
    }
    expect(texts(layout(japanese(`aaaa bbbbbb ${NBSP.repeat(5)}c dd`), 100))).toEqual([
      'aaaa ',
      `bbbbbb ${NBSP.repeat(3)}`,
      `${NBSP.repeat(2)}c dd`,
    ]);
  });

  test('a joined space at the cut of a group wider than its line hangs', () => {
    // The group opens its line and does not fit. Where it is cut, its spaces end the line as
    // spaces after a word do, and the next line starts with the next character.
    const EA = '<w:lang w:eastAsia="ja-JP"/>';
    for (const [text, width, lines] of [
      [`aaaa bbbbbbbb${NBSP} cc dd`, 90, ['aaaa ', `bbbbbbbb${NBSP} `, 'cc dd']],
      [`aaaa bbbbbbbb ${NBSP}c dd`, 90, ['aaaa ', 'bbbbbbbb ', `${NBSP}c dd`]],
      [`bxda${NBSP}  b`, 50, [`bxda${NBSP}  `, 'b']],
      [`aaaaaaaaaa   ${NBSP}b`, 100, ['aaaaaaaaaa   ', `${NBSP}b`]],
    ] as const) {
      const at = text.indexOf(NBSP);
      // One run, a run seam after the no-break space, a run seam before it, and East Asian
      // text give the same lines.
      for (const runs of [
        [run(text)],
        [run(text.slice(0, at + 1)), run(text.slice(at + 1), '<w:b/>')],
        [run(text.slice(0, at)), run(text.slice(at), '<w:b/>')],
        [run(text, EA)],
      ]) {
        const result = layout(runs, width);
        expect(texts(result)).toEqual([...lines]);
        // No line shows text past the measure: a hung space takes no room.
        for (const line of linesOf(result)) {
          const end = line.spans.at(-1)!;
          expect(end.box.x + end.box.width - line.spans[0]!.box.x).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  test('a no-break space with no space beside it is cuttable inside a group wider than its line', () => {
    // "aaaa ~ b~cc" is one group of 110 pt on an 80 pt measure. Beside East Asian text the
    // cut may fall at the second no-break space too, so no line passes the measure.
    const text = `aaaa ${NBSP} b${NBSP}cc dd`;
    const expected = [`aaaa ${NBSP} b`, `${NBSP}cc dd`];
    expect(texts(layout(text, 80))).toEqual(expected);
    expect(texts(layout(run(text, '<w:lang w:eastAsia="ja-JP"/>'), 80))).toEqual(expected);
    // A figure space inside the group is cuttable there too.
    expect(texts(layout(run(`\u5b57 ab${NBSP} c\u2007d e`), 50))).toEqual([
      '\u5b57 ',
      `ab${NBSP} c`,
      '\u2007d e',
    ]);
  });

  test('a tab carries the whole group after it to the next line', () => {
    // "bb ~cc" does not fit after the tab stop at 72 pt, so the tab moves with it, as it
    // moves with one word of the same width.
    const placed = (runs: readonly string[]) =>
      linesOf(layout(runs, 110)).map((line) =>
        line.spans.map((span) => [span.text, span.box.x - line.spans[0]!.box.x, span.box.width])
      );
    const group = placed(['aaaaaa', TAB, `bb ${NBSP}cc`]);
    expect(group.map((line) => line.map(([text]) => text).join(''))).toEqual([
      'aaaaaa',
      `\tbb ${NBSP}cc`,
    ]);
    const word = placed(['aaaaaa', TAB, 'bbxxcc']);
    expect(group[1]![0]).toEqual(word[1]![0]!);
    expect(group[1]![1]![1]).toBe(word[1]![1]![1]!);
    // The other order joins too.
    expect(
      texts(layout(['aaaaaa', TAB, `bb${NBSP} cc`], 110)).map((text) => text.startsWith('\t'))
    ).toEqual([false, true]);
    // A group that opens with the joined space moves with the tab, and the next line does not
    // start with that space.
    expect(texts(layout(['aaaaaa', TAB, ` ${NBSP}bbcc`], 110))).toEqual([
      'aaaaaa',
      `\t ${NBSP}bbcc`,
    ]);
  });

  test('the text of a field result joins, inside the result and across its edge', () => {
    const field = (text: string) => `<w:fldSimple w:instr=" AUTHOR ">${run(text)}</w:fldSimple>`;
    for (const props of ['', '<w:lang w:eastAsia="ja-JP"/>']) {
      // The whole group is the field result.
      const inside = texts(layout([run('aaaa bbbb ', props), field(`x ${NBSP}cccc`), ' dd'], 120));
      expect([props, inside]).toEqual([props, ['aaaa bbbb ', `x ${NBSP}cccc dd`]]);
      // The space is run text and the no-break space opens the field result.
      const before = texts(layout([run('aaaa bbbb ', props), field(`${NBSP}cccc`), ' dd'], 120));
      expect([props, before]).toEqual([props, ['aaaa ', `bbbb ${NBSP}cccc `, 'dd']]);
      // The no-break space ends the field result and the space is run text.
      const after = texts(layout([run('aaaa ', props), field(`bbbb${NBSP}`), ' cccc dd'], 120));
      expect([props, after]).toEqual([props, ['aaaa ', `bbbb${NBSP} cccc `, 'dd']]);
    }
    // Mode 12 breaks at the edge of the field result.
    expect(texts(layout(['aaaa bbbb ', field(`${NBSP}cccc`), ' dd'], 120, 12))).toEqual([
      'aaaa bbbb ',
      `${NBSP}cccc dd`,
    ]);
  });

  test('spaces after the no-break space hang at the paragraph end and before a line break', () => {
    // "aaaa bbbb~" fills the 100 pt measure; the spaces after it take no room.
    for (const tail of [' ', '  ', '        ']) {
      expect(texts(layout(`aaaa bbbb${NBSP}${tail}`, 100))).toEqual([`aaaa bbbb${NBSP}${tail}`]);
      expect(texts(layout([`aaaa bbbb${NBSP}`, ...[...tail].map(() => ' ')], 100))).toEqual([
        `aaaa bbbb${NBSP}${tail}`,
      ]);
    }
    expect(
      texts(layout([`aaaa bbbb${NBSP}  `, '<w:r><w:br/></w:r>', 'cc'], 100)).map((text) =>
        text.replace('\n', '')
      )
    ).toEqual([`aaaa bbbb${NBSP}  `, 'cc']);
    // A space before a no-break space that ends the paragraph is content: it keeps its advance.
    expect(texts(layout(`aaaa bbbb ${NBSP}`, 100))).toEqual(['aaaa ', `bbbb ${NBSP}`]);
  });

  test('a joined space that ends a candidate keeps its advance on the next line', () => {
    // "a " fits the first line only without its space. The space is inside the group, so the
    // group moves whole, and on its line the space still takes 10 pt.
    for (const props of ['', '<w:lang w:eastAsia="ja-JP"/>']) {
      const result = layout(run(`abcde  a ${NBSP}a ${NBSP}zz`, props), 88);
      expect(texts(result)).toEqual(['abcde  ', `a ${NBSP}a ${NBSP}zz`]);
      const second = linesOf(result)[1]!;
      const end = second.spans.at(-1)!;
      expect(end.box.x + end.box.width - second.spans[0]!.box.x).toBeCloseTo(80, 4);
    }
  });

  for (const [name, props] of [
    ['', ''],
    [' beside East Asian text', '<w:lang w:eastAsia="ja-JP"/>'],
  ] as const) {
    test(`a justified line stretches the joined space, and not the no-break space${name}`, () => {
      // "aaaa bbbb ~cccc" is 150 pt of 200 pt: the two spaces share the 50 pt of slack.
      const text = `aaaa bbbb ${NBSP}cccc dddddddd eeee`;
      const result = layout(run(text, props), 200, 15, 'both');
      expect(texts(result)[0]).toBe(`aaaa bbbb ${NBSP}cccc `);
      const spans = linesOf(result)[0]!.spans.filter((span) => span.text.trim() !== '');
      const startOf = (word: string) => spans.find((span) => span.text.startsWith(word))!.box.x;
      expect(startOf('bbbb') - startOf('aaaa')).toBeCloseTo(75, 4);
      // The no-break space keeps its 10 pt advance after the stretched space.
      expect(startOf(NBSP) - startOf('bbbb')).toBeCloseTo(75, 4);
      const last = spans.at(-1)!;
      expect(last.box.x + 50 - startOf('aaaa')).toBeCloseTo(200, 4);
    });
  }

  test('the caret follows the group to its line', () => {
    const result = layout(BEFORE, 120);
    const [first, second] = linesOf(result);
    const paragraphId = second!.spans[0]!.range.paragraphId;
    // Offset 10 is between the space and the no-break space: 50 pt into the second line.
    const caret = caretAt(result, { paragraphId, offset: 10 })!;
    expect(caret.lineId).toBe(second!.id);
    expect(caret.x - second!.box.x).toBeCloseTo(50, 4);
    // Offset 4 is after "aaaa", on the first line.
    const before = caretAt(result, { paragraphId, offset: 4 })!;
    expect(before.lineId).toBe(first!.id);
    expect(before.x - first!.box.x).toBeCloseTo(40, 4);
  });
});

describe('the anchor-line probe with a joined group', () => {
  const probe = (text: string, available: number) => {
    const pieces = [{ text, start: 0, end: text.length, props: [], style: DEFAULT_RUN_STYLE }];
    const typography = {
      ...DEFAULT_CJK_TYPOGRAPHY,
      settings: { ...cjkTypographyFromSettings(null), noBreakSpaceJoinsSpaces: true as const },
    };
    const anchorStarts = [...text].map((_, offset) => offset);
    const starts = anchorLineStartsByModelOffset({
      pieces,
      measurer,
      available,
      firstLineOffset: 0,
      anchorStarts,
      equationLayoutOf: () => null,
      cjkBreaks: cjkParagraphBreaks(pieces, typography),
      typography,
    });
    return [...new Set(anchorStarts.map((offset) => starts.get(offset)))];
  };
  const placed = (text: string, available: number) =>
    linesOf(layout(text, available)).map((line) => line.range.start);

  test('the probe predicts the line starts that placement gives', () => {
    // "bb" fits the first line only without its two spaces. They are inside the group, so the
    // group moves whole, the spaces keep their 20 pt on the second line, and "ddee" opens a
    // third line.
    const text = `aaaaaaa bb  ${NBSP}cc ddee`;
    expect(placed(text, 100)).toEqual([0, 8, 16]);
    expect(probe(text, 100)).toEqual([0, 8, 16]);
  });

  test('the probe hangs the spaces of a group that opens its line, as placement does', () => {
    // The group is wider than the 88 pt measure: the two spaces after "ab" end the line.
    const text = `abc ${NBSP}ab  ${NBSP}a ${NBSP}zz`;
    expect(placed(text, 88)).toEqual([0, 9]);
    expect(probe(text, 88)).toEqual([0, 9]);
  });
});

describe('space shrink with a joined group', () => {
  // Mode 14 with punctuation compression and an East Asian default face shrinks spaces at
  // every alignment, down to a floor, and compresses the line as soon as a word joins it.
  const legacy = buildStyleCascadeTable(
    part(
      '/word/styles.xml',
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
        '<w:rFonts w:ascii="Times New Roman" w:eastAsia="SimSun"/>' +
        '</w:rPr></w:rPrDefault></w:docDefaults></w:styles>'
    ).root,
    undefined,
    part(
      '/word/settings.xml',
      `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/>` +
        '<w:compat><w:compatSetting w:name="compatibilityMode" ' +
        'w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>'
    ).root
  );
  const legacyLines = (text: string) =>
    linesOf(
      layoutSemanticDocument(
        loadBody(
          `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${run(text)}</w:p>` +
            '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
            '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
        ),
        1,
        { measurer, compatibilityMode: 14, styleCascade: legacy }
      )
    );
  const starts = (line: ReturnType<typeof legacyLines>[number]) =>
    line.spans.slice(0, 3).map((span) => span.box.x - line.spans[0]!.box.x);

  test('a group that does not fit leaves the line before it at its natural spacing', () => {
    // Thirteen "aa " fill 390 pt of 400 pt. "bbb" alone would join by shrinking, but the
    // group "bbb ~cccc" does not fit, so nothing on the first line shrinks.
    const lines = legacyLines(`${'aa '.repeat(13)}bbb ${NBSP}cccc dd`);
    expect(lines[0]!.spans.map((span) => span.text).join('')).toBe('aa '.repeat(13));
    expect(starts(lines[0]!)).toEqual([0, 30, 60]);
    expect(lines[1]!.spans.map((span) => span.text).join('')).toBe(`bbb ${NBSP}cccc dd`);
  });

  test('a plain word on the same line still joins it by shrinking', () => {
    const lines = legacyLines(`${'aa '.repeat(13)}bbb xcccc dd`);
    expect(lines[0]!.spans.map((span) => span.text).join('')).toBe(`${'aa '.repeat(13)}bbb `);
    expect(starts(lines[0]!)[1]!).toBeLessThan(30);
  });

  test('a justified line in mode 15 admits the group as it admits one word', () => {
    // Four spaces give up 2.5 pt each at most; the group overflows by 8 pt and joins.
    const place = (text: string) =>
      linesOf(layout(text, 142, 15, 'both')).map((line) =>
        line.spans.map((span) => span.text).join('')
      );
    expect(place(`a b c d bbb ${NBSP}cc ee ff`)[0]).toBe(`a b c d bbb ${NBSP}cc `);
    expect(place('a b c d bbbxxcc ee ff')[0]).toBe('a b c d bbbxxcc ');
    // One more character does not fit: the whole group moves, not its second half.
    expect(place(`a b c d bbb ${NBSP}cccc ee ff`)[0]).toBe('a b c d ');
  });
});

describe('the autofit minimum of a paragraph with a joined space', () => {
  function minimum(body: string, mode: Mode): number {
    const root = part(
      '/word/document.xml',
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ).root as OoxmlElement;
    const paragraph = (root.children[0] as OoxmlElement).children.find(
      (child) => 'localName' in child && child.localName === 'p'
    ) as OoxmlElement;
    return paragraphMinimumWidthPt(paragraph, {
      context: { measurer },
      view: { styleCascade: cascade(mode), displayMode: 'all-markup', readNested: () => null },
      tableCellStyle: undefined,
    });
  }

  test('the group is one segment from mode 14, in one run and across runs', () => {
    // "bbbb ~cccc" is ten characters.
    expect(minimum(`<w:p>${run(`aa bbbb ${NBSP}cccc dd`)}</w:p>`, 15)).toBe(100);
    expect(minimum(`<w:p>${run('aa bbbb ')}${run(`${NBSP}cccc dd`, '<w:b/>')}</w:p>`, 14)).toBe(
      100
    );
    expect(minimum(`<w:p>${run(`aa bbbb${NBSP}`)}${run(' cccc dd', '<w:b/>')}</w:p>`, 15)).toBe(
      100
    );
  });

  test('the group is one segment across the edge of a field result', () => {
    const field = `<w:fldSimple w:instr=" AUTHOR ">${run(`${NBSP}cccc`)}</w:fldSimple>`;
    expect(minimum(`<w:p>${run('aa bbbb ')}${field}${run(' dd')}</w:p>`, 15)).toBe(100);
    expect(minimum(`<w:p>${run('aa bbbb ')}${field}${run(' dd')}</w:p>`, 12)).toBe(50);
  });

  test('a paragraph with East Asian text and a paragraph with a hidden run hold the group', () => {
    const japanese = run(`aa bbbb ${NBSP}cccc dd`, '<w:lang w:eastAsia="ja-JP"/>');
    expect(minimum(`<w:p>${japanese}</w:p>`, 15)).toBe(100);
    const hidden = run('zzzz', '<w:vanish/>');
    expect(minimum(`<w:p>${run('aa bbbb ')}${hidden}${run(`${NBSP}cccc dd`)}</w:p>`, 15)).toBe(100);
  });

  test('earlier modes keep the space as a break', () => {
    // "~cccc" is the widest word.
    expect(minimum(`<w:p>${run(`aa bbbb ${NBSP}cccc dd`)}</w:p>`, 12)).toBe(50);
  });
});
