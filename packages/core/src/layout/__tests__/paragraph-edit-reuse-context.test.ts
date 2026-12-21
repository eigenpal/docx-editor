// Edits in long w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) where the layout
// context comes from outside the paragraph: many other long paragraphs, a
// list marker from w:numPr (CT_NumPr, §17.3.1.19) and w:lvlText
// (CT_LevelText, §17.9.11) with w:start (CT_DecimalNumber, §17.9.25), run
// properties inherited through w:pStyle (CT_String, §17.3.1.27) from a
// w:style (CT_Style, §17.7.4.17), and a measurer whose caret advances depend
// on the whole span. After each edit the layout must equal a fresh layout.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { editedParagraphTestRecorder } from '../paragraph-edit-reuse.ts';
import type { TextMeasurer } from '../semantic-records.ts';
import { storyBlocks } from '../story-roots.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const GEOMETRY: PageGeometry = {
  width: 420,
  height: 360,
  margin: { top: 30, right: 30, bottom: 30, left: 30 },
};

const advance = (code: number) => (code === 32 ? 2.5 : 3 + (code % 7) * 0.75);
const scale = (style: { fontSizePt: number; horizontalScalePercent: number }) =>
  (style.fontSizePt / 11) * (style.horizontalScalePercent / 100);
const lineMetrics = (style: { fontSizePt: number }) => {
  const height = 14 * (style.fontSizePt / 11);
  return { height, baseline: height * 0.8 };
};
const measurer: TextMeasurer = {
  measure(text, style) {
    let width = 0;
    for (let i = 0; i < text.length; i++) width += advance(text.charCodeAt(i));
    return width * scale(style) + text.length * style.characterSpacingPt;
  },
  lineMetrics,
};
/** The width of a span grows faster than its characters, and its caret advances share it. */
const wholeSpanMeasurer: TextMeasurer = {
  measure(text, style) {
    let width = 0;
    for (let i = 0; i < text.length; i++) width += advance(text.charCodeAt(i));
    width += (0.01 * text.length * text.length) / 50;
    return width * scale(style) + text.length * style.characterSpacingPt;
  },
  caretAdvances(text, style) {
    const total = wholeSpanMeasurer.measure(text, style);
    const out = [0];
    let sum = 0;
    for (let i = 0; i < text.length; i++) out.push((sum += advance(text.charCodeAt(i))));
    const k = sum ? total / sum : 0;
    return out.map((x) => x * k);
  },
  lineMetrics,
};

function read(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const documentOf = (body: string) =>
  read(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml');
const paragraph = (text: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const LONG = 'service level credit notice of the period report '.repeat(60);

describe('edited long paragraphs in a wider context', () => {
  test('more than 256 long paragraphs keep the edited paragraph', () => {
    // Each filler has about twelve lines, so each one takes an entry.
    const filler = (i: number) => paragraph(`item ${i} ` + 'filler words here '.repeat(40));
    let part = documentOf(
      paragraph(LONG) + Array.from({ length: 300 }, (_, i) => filler(i)).join('')
    );
    const paragraphId = storyBlocks(part)[0]!.id;
    const cache = createSessionBreakCache<never>();
    layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache });
    const log = editedParagraphTestRecorder();
    try {
      const kept: number[] = [];
      for (let i = 0; i < 6; i++) {
        const edit = applyTreeOp(part, {
          op: 'insertText',
          paragraphId,
          offset: LONG.length - 30 + i,
          text: 'q',
        });
        if (!edit.ok) throw new Error(edit.reason);
        part = edit.part;
        const before = log.kept;
        expect(
          layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache }).pages
        ).toEqual(layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages);
        kept.push(log.kept - before);
      }
      // The first edit can miss: the opening pass evicted the entry. Each
      // later edit finds the entry of the edit before it.
      expect(kept.slice(1).every((count) => count > 0)).toBe(true);
    } finally {
      log.dispose();
    }
  }, 120_000);

  test('a list marker that changes number matches a fresh layout', () => {
    const numberingIndex = buildNumberingIndex(
      read(
        `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
          '<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/>' +
          '<w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>' +
          '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
          '<w:num w:numId="5"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
        '/word/numbering.xml'
      ).root
    );
    const numbered = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr>';
    // The first item is "9." and the long one "10.". Removing the first item
    // makes the long one "9." while its text also changes near the end.
    const page = (firstNumbered: boolean, tail: string) =>
      documentOf(
        paragraph('first item', firstNumbered ? numbered : '') + paragraph(LONG + tail, numbered)
      );
    const options = { measurer, geometry: GEOMETRY, numberingIndex };
    const cache = createSessionBreakCache<never>();
    const log = editedParagraphTestRecorder();
    try {
      let tail = '';
      for (const firstNumbered of [true, true, false, false, true]) {
        tail += 'q';
        const part = page(firstNumbered, tail);
        expect(layoutSemanticDocument(part, 0, { ...options, cache }).pages).toEqual(
          layoutSemanticDocument(part, 0, options).pages
        );
      }
      // Edits with the same marker keep lines.
      expect(log.kept).toBeGreaterThan(0);
    } finally {
      log.dispose();
    }
  });

  test('run properties inherited from a paragraph style match a fresh layout', () => {
    const styles = (size: number) =>
      buildStyleCascadeTable(
        read(
          `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Body">` +
            `<w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style></w:styles>`,
          '/word/styles.xml'
        ).root
      );
    const small = styles(20);
    const large = styles(26);
    const page = (tail: string) => documentOf(paragraph(LONG + tail, '<w:pStyle w:val="Body"/>'));
    const cache = createSessionBreakCache<never>();
    const log = editedParagraphTestRecorder();
    try {
      let tail = '';
      for (const styleCascade of [small, small, small, large, large, small]) {
        tail += 'q';
        const part = page(tail);
        const options = { measurer, geometry: GEOMETRY, styleCascade };
        expect(layoutSemanticDocument(part, 0, { ...options, cache }).pages).toEqual(
          layoutSemanticDocument(part, 0, options).pages
        );
      }
      expect(log.kept).toBeGreaterThan(0);
    } finally {
      log.dispose();
    }
  });

  test('a measurer with whole-span caret advances matches a fresh layout', () => {
    const options = { measurer: wholeSpanMeasurer, geometry: GEOMETRY };
    const cache = createSessionBreakCache<never>();
    const log = editedParagraphTestRecorder();
    try {
      let text = LONG;
      for (let i = 0; i < 8; i++) {
        // Type, then split the last run with other properties.
        text = text.slice(0, text.length - 40) + 'qx' + text.slice(text.length - 40);
        const split = text.length - 25 - i;
        const part = documentOf(
          '<w:p><w:r><w:t xml:space="preserve">' +
            text.slice(0, split) +
            '</w:t></w:r><w:r><w:rPr><w:sz w:val="' +
            (i % 2 ? 28 : 18) +
            '"/></w:rPr><w:t xml:space="preserve">' +
            text.slice(split) +
            '</w:t></w:r></w:p>'
        );
        expect(layoutSemanticDocument(part, 0, { ...options, cache }).pages).toEqual(
          layoutSemanticDocument(part, 0, options).pages
        );
      }
      expect(log.kept).toBeGreaterThan(0);
    } finally {
      log.dispose();
    }
  });
});
