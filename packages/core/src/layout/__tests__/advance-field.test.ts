// The ADVANCE field (ECMA-376 Part 1, 17.16.5.2) moves the text after it on its line.
//
// The field is a complex field (`w:fldChar`, `CT_FldChar`, 17.16.18; `w:instrText`, `CT_Text`,
// 17.16.23) or a simple field (`w:fldSimple`, `CT_SimpleField`, 17.16.19). `\d` and `\u` move
// the text down and up like a `w:position` offset, `\r` and `\l` move the pen, and `\x` puts the
// pen at a distance from the column edge. The move ends with the line.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  TreeDocumentStore,
  type OoxmlElement,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { MAX_ADVANCE_PT, parseAdvanceInstruction } from '../advance-field.ts';
import {
  advanceRebreakFlow,
  createAdvancePlacement,
  MAX_ADVANCE_BREAK_PASSES,
  withAdvanceShifts,
  withFreshAdvancePasses,
} from '../advance-field-flow.ts';
import type { PendingLine } from '../pending-line.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf, type LineRecord, type SemanticLayout } from '../semantic-records.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import {
  layoutContext,
  load as loadWithDrawings,
  squareAnchorAtLeft,
} from './anchored-drawing-test-fixtures.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { paragraphFragmentsOfBlocks } from '../semantic-record-queries.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

// 11pt text: 6pt per character, a 14pt line with an 11.2pt ascent and a 2.8pt descent.
const measurer = createFixedMeasurer(6, 14);
const LINE = 14;
const DESCENT = 2.8;
const SZ = '<w:rPr><w:sz w:val="22"/></w:rPr>';
const options = { measurer };
const lay = (body: string): SemanticLayout => layoutSemanticDocument(load(body), 1, options);

const run = (text: string, properties = '') =>
  `<w:r><w:rPr><w:sz w:val="22"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const advance = (instruction: string, result?: string, properties = '') =>
  `<w:r><w:rPr><w:sz w:val="22"/>${properties}</w:rPr><w:fldChar w:fldCharType="begin"/></w:r>` +
  `<w:r><w:rPr><w:sz w:val="22"/>${properties}</w:rPr>` +
  `<w:instrText xml:space="preserve">${instruction}</w:instrText></w:r>` +
  (result === undefined ? '' : `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(result)}`) +
  `<w:r><w:rPr><w:sz w:val="22"/>${properties}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`;
const para = (content: string, paragraphProperties = '') =>
  `<w:p><w:pPr>${paragraphProperties}${SZ}</w:pPr>${content}</w:p>`;
/** A paragraph with a field, then a plain paragraph that shows where the next line starts. */
const withNext = (content: string, paragraphProperties = '') =>
  para(content, paragraphProperties) + para(run('Next'));

const spansOf = (line: LineRecord) => line.spans.filter((span) => span.text.trim().length > 0);
const spanAt = (layout: SemanticLayout, text: string) => {
  for (const line of linesOf(layout)) {
    const span = line.spans.find((candidate) => candidate.text.trim() === text);
    if (span) return { line, span };
  }
  throw new Error(`no span ${text}`);
};

describe('parseAdvanceInstruction', () => {
  test('reads each switch in whole points, with or without a space before the value', () => {
    expect(parseAdvanceInstruction('ADVANCE \\d72')).toEqual({ dropPt: 72, rightPt: 0 });
    expect(parseAdvanceInstruction(' advance  \\D 5.75 ')).toEqual({ dropPt: 5, rightPt: 0 });
    expect(parseAdvanceInstruction('ADVANCE \\U 21.20')).toEqual({ dropPt: -21, rightPt: 0 });
    expect(parseAdvanceInstruction('ADVANCE \\R 14.15')).toEqual({ dropPt: 0, rightPt: 14 });
    expect(parseAdvanceInstruction('ADVANCE \\l 36')).toEqual({ dropPt: 0, rightPt: -36 });
    expect(parseAdvanceInstruction('ADVANCE \\x180')).toEqual({
      dropPt: 0,
      rightPt: 0,
      columnXPt: 180,
    });
  });

  test('adds the vertical switches, keeps a horizontal one, and skips an unknown switch', () => {
    expect(parseAdvanceInstruction('ADVANCE \\d 10 \\u 4')).toEqual({ dropPt: 6, rightPt: 0 });
    expect(parseAdvanceInstruction('ADVANCE \\x 100 \\d 20')).toEqual({
      dropPt: 20,
      rightPt: 0,
      columnXPt: 100,
    });
    expect(parseAdvanceInstruction('ADVANCE \\d 20 \\q 5')).toEqual({ dropPt: 20, rightPt: 0 });
    expect(parseAdvanceInstruction('ADVANCE \\y 300')).toEqual({ dropPt: 0, rightPt: 0 });
  });

  test('marks a lone vertical zero, and no other move of zero points', () => {
    for (const instruction of ['ADVANCE \\d0', 'ADVANCE \\u 0'])
      expect(parseAdvanceInstruction(instruction)).toEqual({
        dropPt: 0,
        rightPt: 0,
        zeroDrop: true,
      });
    for (const instruction of ['ADVANCE \\r 0', 'ADVANCE \\d 4 \\u 4', 'ADVANCE \\d 0 \\r 0'])
      expect(parseAdvanceInstruction(instruction)).toEqual({ dropPt: 0, rightPt: 0 });
  });

  test('refuses arguments and forms that it does not model', () => {
    for (const instruction of [
      'ADVANCE \\d -20',
      'ADVANCE \\d "36"',
      'ADVANCE \\d',
      'ADVANCE \\d \\u 4',
      `ADVANCE \\d ${MAX_ADVANCE_PT + 1}`,
      'ADVANCE \\d 10 \\d 10',
      'ADVANCE \\l 10 \\r 20',
      'ADVANCE \\x 10 \\r 20',
      'ADVANCE 72',
      'ADVANCED \\d 72',
      `ADVANCE ${'\\q 1 '.repeat(60)}\\d 72`,
    ]) {
      expect(parseAdvanceInstruction(instruction)).toBeNull();
    }
  });
});

describe('ADVANCE \\d and \\u move the rest of the line', () => {
  test('a drop at the line start lowers the text and makes the line taller by the drop', () => {
    const control = lay(withNext(run('Probe text')));
    const moved = lay(withNext(advance('ADVANCE \\d 72') + run('Probe text')));
    const [first, next] = linesOf(moved);
    expect(first!.box.height).toBeCloseTo(LINE + 72, 6);
    expect(first!.baseline).toBeCloseTo(linesOf(control)[0]!.baseline, 6);
    expect(spansOf(first!).every((span) => span.style.baselineShiftPt === -72)).toBe(true);
    expect(next!.box.y - linesOf(control)[1]!.box.y).toBeCloseTo(72, 6);
  });

  test('a drop at the paragraph end moves the paragraph mark, so the line still grows', () => {
    const moved = lay(withNext(run('Probe text') + advance('ADVANCE \\d144')));
    const [first, next] = linesOf(moved);
    expect(first!.box.height).toBeCloseTo(LINE + 144, 6);
    expect(spansOf(first!).every((span) => span.style.baselineShiftPt === 0)).toBe(true);
    expect(next!.box.y - first!.box.y).toBeCloseTo(LINE + 144, 6);
  });

  test('the move ends with the line: wrapped text and text after a break are not moved', () => {
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu ';
    const wrapped = lay(para(advance('ADVANCE \\d 30') + run(words.repeat(3))));
    const [first, second] = linesOf(wrapped);
    expect(spansOf(first!).every((span) => span.style.baselineShiftPt === -30)).toBe(true);
    expect(spansOf(second!).every((span) => span.style.baselineShiftPt === 0)).toBe(true);
    expect(second!.box.height).toBeCloseTo(LINE, 6);

    const broken = lay(
      para(advance('ADVANCE \\d 30') + run('One') + '<w:r><w:br/></w:r>' + run('Two'))
    );
    expect(spanAt(broken, 'One').span.style.baselineShiftPt).toBe(-30);
    expect(spanAt(broken, 'Two').span.style.baselineShiftPt).toBe(0);
  });

  test('a field before a manual line break moves the break, so the line still grows', () => {
    const br = `<w:r>${SZ}<w:br/></w:r>`;
    const control = lay(para(run('Hello') + br + run('After')));
    const [hello, after] = linesOf(control);
    const lowered = lay(para(run('Hello') + advance('ADVANCE \\d 20') + br + run('After')));
    expect(linesOf(lowered)[0]!.box.height).toBeCloseTo(hello!.box.height + 20, 6);
    expect(linesOf(lowered)[0]!.baseline).toBeCloseTo(hello!.baseline, 6);
    expect(linesOf(lowered)[1]!.box.y - after!.box.y).toBeCloseTo(20, 6);
    // A raise before the break lifts the break: the line grows above its text.
    const raised = lay(para(run('Hello') + advance('ADVANCE \\u 20') + br + run('After')));
    expect(linesOf(raised)[0]!.baseline - hello!.baseline).toBeCloseTo(20, 6);
    expect(linesOf(raised)[1]!.box.y - after!.box.y).toBeCloseTo(20, 6);
  });

  test('text raised from the line start gives up the descent of the line', () => {
    const control = lay(withNext(run('Probe')));
    const raised = lay(withNext(advance('ADVANCE \\u 6') + run('Probe')));
    const growth = linesOf(raised)[1]!.box.y - linesOf(control)[1]!.box.y;
    expect(growth).toBeCloseTo(6 - DESCENT, 6);
  });

  test('the moves of several fields on one line add up', () => {
    const layout = lay(
      para(
        run('One ') +
          advance('ADVANCE \\d 72') +
          run('two ') +
          advance('ADVANCE \\u 72') +
          run('three')
      )
    );
    expect(spanAt(layout, 'One').span.style.baselineShiftPt).toBe(0);
    expect(spanAt(layout, 'two').span.style.baselineShiftPt).toBe(-72);
    expect(spanAt(layout, 'three').span.style.baselineShiftPt).toBe(0);
  });
});

describe('the move ends with the line also when the taller line wraps earlier', () => {
  test('beside a float, the drop stays on the line that holds the field', () => {
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu '.repeat(3);
    // A square-wrapped picture 50pt down: only the lowered, taller first line reaches it.
    const xml = squareAnchorAtLeft({ text: 'X' })
      .replace(
        '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset>',
        '<wp:positionV relativeFrom="paragraph"><wp:posOffset>635000</wp:posOffset>'
      )
      .replace('<w:r><w:t>X</w:t></w:r>', advance('ADVANCE \\d 100') + run(words));
    const part = loadWithDrawings(xml);
    const layout = layoutSemanticDocument(part, 1, {
      measurer,
      inlineDrawingLayout: layoutContext(part),
    });
    const [first, ...rest] = linesOf(layout);
    expect(spansOf(first!).every((span) => span.style.baselineShiftPt === -100)).toBe(true);
    for (const line of rest) {
      expect(spansOf(line).every((span) => span.style.baselineShiftPt === 0)).toBe(true);
      expect(line.box.height).toBeCloseTo(LINE, 6);
    }
  });

  test('a field result after the field moves when it fits, and stays when it wraps', () => {
    const field = (code: string, result: string) =>
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${code}</w:instrText></w:r>` +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(result)}` +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const short = lay(para(run('Probe ') + advance('ADVANCE \\d 20') + field('SEQ a', 'seven')));
    expect(spanAt(short, 'seven').span.style.baselineShiftPt).toBe(-20);
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu '.repeat(2);
    const long = lay(para(run('Probe ') + advance('ADVANCE \\d 20') + field('SEQ a', words)));
    for (const line of linesOf(long)) {
      expect(spansOf(line).every((span) => span.style.baselineShiftPt === 0)).toBe(true);
      expect(line.box.height).toBeCloseTo(LINE, 6);
    }
  });

  test('a field that ends its line moves the wrapped text down, with its own ascent', () => {
    // 'a' * 74 fills the 468pt line, so the word after the field wraps.
    const filler = 'a'.repeat(74) + ' ';
    const control = lay(para(run(filler) + run('cccccc')));
    const moved = lay(para(run(filler) + advance('ADVANCE \\d 20') + run('cccccc')));
    const [first, second] = linesOf(moved);
    expect(spanAt(moved, 'cccccc').line).toBe(second!);
    expect(spanAt(moved, 'cccccc').span.style.baselineShiftPt).toBe(-20);
    expect(first!.box.height).toBeCloseTo(LINE, 6);
    expect(second!.box.height - linesOf(control)[1]!.box.height).toBeCloseTo(20, 6);
  });

  test('when the line ends never settle, the last pass moves nothing vertically', () => {
    const lines = [{ start: 0, end: 4, spans: [] }];
    const marker = {
      text: '\uFFFC',
      style: DEFAULT_RUN_STYLE,
      start: 1,
      end: 2,
      projected: true,
      advance: { dropPt: 10, rightPt: 0 },
    } as FieldAwarePiece;
    const spent = {
      // The pass before moved a range that these lines no longer give.
      advanceShifts: {
        ranges: [{ start: 2, end: 3, risePt: -10 }],
        carried: [],
        pass: MAX_ADVANCE_BREAK_PASSES,
      },
    };
    const last = advanceRebreakFlow(spent, lines, [marker]);
    expect(last?.advanceShifts).toEqual({
      ranges: [],
      carried: [],
      pass: MAX_ADVANCE_BREAK_PASSES + 1,
    });
    const settled = advanceRebreakFlow(
      { advanceShifts: { ranges: [{ start: 2, end: 4, risePt: -10 }], carried: [], pass: 1 } },
      lines,
      [marker]
    );
    expect(settled).toBeUndefined();
    expect(advanceRebreakFlow(last!, lines, [marker])).toBeUndefined();
  });

  test('the last pass grows no line, and a rebreak for another reason restarts the count', () => {
    const line = {
      start: 0,
      end: 4,
      width: 0,
      height: LINE,
      baseline: 11.2,
      spans: [],
      drawings: [],
    };
    const openLine = () => line as unknown as PendingLine;
    const marker = {
      text: '\uFFFC',
      style: DEFAULT_RUN_STYLE,
      start: 0,
      end: 1,
      advance: { dropPt: 30, rightPt: 0 },
    } as FieldAwarePiece;
    const plan = { ranges: [], carried: [], pass: MAX_ADVANCE_BREAK_PASSES + 1 };
    const last = createAdvancePlacement(measurer, openLine, false, { advanceShifts: plan });
    last.place(marker, 0, () => 468);
    last.growLineEnd(DEFAULT_RUN_STYLE);
    last.closeLine();
    expect([line.height, line.baseline]).toEqual([LINE, 11.2]);

    const fresh = withFreshAdvancePasses({ advanceShifts: plan });
    expect(fresh.advanceShifts).toEqual({ ...plan, pass: 0 });
    const placed = createAdvancePlacement(measurer, openLine, false, fresh);
    placed.place(marker, 0, () => 468);
    placed.growLineEnd(DEFAULT_RUN_STYLE);
    expect(line.height).toBeGreaterThan(LINE);
  });

  test('the summed drop of many fields on one line stays within the largest page side', () => {
    const fields = advance(`ADVANCE \\d ${MAX_ADVANCE_PT}`).repeat(40);
    const [first] = linesOf(lay(para(fields + run('x'))));
    expect(spanAt(lay(para(fields + run('x'))), 'x').span.style.baselineShiftPt).toBe(
      -MAX_ADVANCE_PT
    );
    expect(first!.box.height).toBeCloseTo(LINE + MAX_ADVANCE_PT, 6);
  });
});

describe('ADVANCE \\r, \\l, and \\x move the pen', () => {
  const xOf = (body: string, text: string) => spanAt(lay(body), text).span.box.x;

  test('\\r and \\l move the text after the field, also inside a word', () => {
    const control = xOf(para(run('Probe ') + run('beta')), 'beta');
    expect(xOf(para(run('Probe ') + advance('ADVANCE \\r 36') + run('beta')), 'beta')).toBeCloseTo(
      control + 36,
      6
    );
    expect(xOf(para(run('Probe ') + advance('ADVANCE \\l 12') + run('beta')), 'beta')).toBeCloseTo(
      control - 12,
      6
    );
    expect(xOf(para(run('____') + advance('ADVANCE \\R 14.15') + run('Date')), 'Date')).toBeCloseTo(
      xOf(para(run('____Date')), '____Date') + 24 + 14,
      6
    );
  });

  test('after a pen move, a word that does not fit wraps whole to the next line', () => {
    for (const field of [advance('ADVANCE \\r 440'), advance('ADVANCE \\x 440')]) {
      const layout = lay(para(field + run('Longword more')));
      const [first, second] = linesOf(layout);
      expect(spansOf(first!)).toEqual([]);
      expect(spanAt(layout, 'Longword').line).toBe(second!);
      expect(spanAt(layout, 'Longword').span.box.x).toBe(second!.box.x);
    }
  });

  test('\\x measures from the column edge, not from the paragraph indent', () => {
    const indent = '<w:ind w:left="720"/>';
    const column = xOf(para(run('Probe ') + advance('ADVANCE \\x 180') + run('beta')), 'beta');
    const indented = xOf(
      para(run('Probe ') + advance('ADVANCE \\x 180') + run('beta'), indent),
      'beta'
    );
    const origin = xOf(para(run('Probe')), 'Probe');
    expect(column - origin).toBeCloseTo(180, 6);
    expect(indented).toBeCloseTo(column, 6);
  });

  test('a pen move counts in alignment', () => {
    const centered = '<w:jc w:val="center"/>';
    const plain = spanAt(lay(para(run('Probe beta'), centered)), 'Probe').span.box.x;
    const moved = spanAt(
      lay(para(run('Probe ') + advance('ADVANCE \\r 36') + run('beta'), centered)),
      'Probe'
    ).span.box.x;
    expect(plain - moved).toBeCloseTo(18, 6);
  });
});

describe('what ADVANCE does not do', () => {
  test('a saved result does not display, in a complex or a simple field', () => {
    const complex = lay(para(run('Probe ') + advance('ADVANCE \\d 10', 'RESULT') + run('beta')));
    const simple = lay(
      para(
        run('Probe ') +
          '<w:fldSimple w:instr=" ADVANCE \\d 10 "><w:r><w:t>RESULT</w:t></w:r></w:fldSimple>' +
          run('beta')
      )
    );
    for (const layout of [complex, simple]) {
      const texts = linesOf(layout).flatMap((line) => line.spans.map((span) => span.text));
      expect(texts.join('')).not.toContain('RESULT');
      expect(spanAt(layout, 'beta').span.style.baselineShiftPt).toBe(-10);
    }
  });

  test('a hidden or a refused field moves nothing', () => {
    const control = lay(withNext(run('Probe ') + run('beta')));
    for (const field of [
      advance('ADVANCE \\d 72', undefined, '<w:vanish/>'),
      advance('ADVANCE \\d -72'),
      advance('ADVANCE \\d "72"'),
    ]) {
      const layout = lay(withNext(run('Probe ') + field + run('beta')));
      expect(linesOf(layout).map((line) => line.box)).toEqual(
        linesOf(control).map((line) => line.box)
      );
      expect(spanAt(layout, 'beta').span.style.baselineShiftPt).toBe(0);
    }
  });

  test('pictures and other objects after the field keep their place', () => {
    const text = { text: 'ab', style: DEFAULT_RUN_STYLE, start: 2, end: 4 } as FieldAwarePiece;
    const object = { ...text, text: '￼', start: 4, end: 5, projected: true, inlineDrawing: {} };
    const shifted = withAdvanceShifts(
      [text, object as FieldAwarePiece],
      [{ start: 3, end: 5, risePt: -10 }]
    );
    expect(shifted.map((piece) => [piece.text, piece.style.baselineShiftPt])).toEqual([
      ['a', 0],
      ['b', -10],
      ['￼', 0],
    ]);
  });
});

test('a STYLEREF to the paragraph reads its text without the field', () => {
  const part = (xml: string, name: string) => {
    const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
    if (!result.ok) throw new Error(result.reason);
    return result.part;
  };
  const styles = buildStyleCascadeTable(
    part(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
        '<w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1">' +
        '<w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style></w:styles>',
      '/word/styles.xml'
    ).root
  );
  const main = part(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>` +
      `${run('Alpha')}${advance('ADVANCE \\r 20')}${run('Beta')}</w:p></w:body></w:document>`,
    '/word/document.xml'
  );
  const header = part(
    `<w:hdr xmlns:w="${W}"><w:p><w:fldSimple w:instr=" STYLEREF &quot;heading 1&quot; ">` +
      `${run('cached')}</w:fldSimple></w:p></w:hdr>`,
    '/word/header1.xml'
  );
  const story = layoutHeaderFooterStory(header, 200, measurer, 'test', undefined, styles);
  const layout = layoutSemanticDocument(main, 1, {
    measurer,
    styleCascade: styles,
    geometry: {
      width: 220,
      height: 200,
      margin: { top: 30, bottom: 15, left: 10, right: 10 },
      headerDistance: 5,
    },
    furniture: {
      titlePage: false,
      evenAndOddHeaders: false,
      headers: new Map([['default', story]]),
      footers: new Map(),
    },
    session: createLayoutSession(),
  });
  const headerText = paragraphFragmentsOfBlocks(layout.pages[0]!.header?.fragments ?? [])
    .flatMap((fragment) => fragment.lines.flatMap((line) => line.spans.map((span) => span.text)))
    .join('');
  expect(headerText).toBe('AlphaBeta');
});

describe('editing next to an ADVANCE field', () => {
  test('the caret sits on the moved text after the field and on the line before it', () => {
    const layout = lay(para(run('Probe ') + advance('ADVANCE \\d 30') + run('beta')));
    const { line, span } = spanAt(layout, 'beta');
    const paragraphId = span.range.paragraphId;
    const before = caretAt(layout, { paragraphId, offset: 3 }, measurer)!;
    const after = caretAt(layout, { paragraphId, offset: 9 }, measurer)!;
    expect(after.lineId).toBe(line.id);
    expect(after.x).toBeCloseTo(span.box.x + 6 * 2, 6);
    expect(after.y - before.y).toBeCloseTo(30, 6);
  });

  test('typing after the field lays out incrementally as a full layout does', () => {
    const store = new TreeDocumentStore(
      load(withNext(run('Probe ') + advance('ADVANCE \\d 30') + run('beta')))
    );
    const warmOptions = {
      measurer,
      session: createLayoutSession(),
      cache: createParagraphLayoutCache(),
    };
    layoutSemanticDocument(store.part, 1, warmOptions);
    const target = (store.part.root.children[0] as OoxmlElement).children[0] as OoxmlElement;
    const typed = store.transact((tx) =>
      tx.apply({ op: 'insertText', paragraphId: target.id, offset: 7, text: 'x' })
    );
    expect(typed.ok).toBe(true);
    const warm = layoutSemanticDocument(store.part, 2, warmOptions);
    const cold = layoutSemanticDocument(store.part, 2, options);
    const shape = (layout: SemanticLayout) =>
      linesOf(layout).map((line) => ({
        box: line.box,
        spans: line.spans.map((span) => [span.text, span.box, span.style.baselineShiftPt]),
      }));
    expect(shape(warm)).toEqual(shape(cold));
    expect(spanAt(warm, 'xbeta').span.style.baselineShiftPt).toBe(-30);
  });
});

describe('a line break after ADVANCE fields', () => {
  test('restores the descent that cancelling drops leave off the line', () => {
    // `\d 6` then `\u 6` size the line to the ascent alone; the `w:br` (CT_Br, 17.3.3.1)
    // after them gives the line its full box, as it does on a line without content.
    const layout = lay(
      para(
        advance('ADVANCE \\d 6') +
          advance('ADVANCE \\u 6') +
          `<w:r>${SZ}<w:br/></w:r>` +
          run('After')
      )
    );
    expect(linesOf(layout)[0]!.box.height).toBeCloseTo(LINE, 6);
  });
});
