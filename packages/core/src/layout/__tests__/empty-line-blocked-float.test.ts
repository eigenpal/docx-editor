// An empty paragraph beside a square float keeps its place while the float leaves a passage
// beside it. When the float covers the whole column, no passage holds even the paragraph
// mark, and the empty line moves below the float as a text line does.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12700;

/** A square float `width` points wide at the column's left, 10pt below its paragraph's top. */
function float(width: number): string {
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${10 * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${width * EMU}" cy="${100 * EMU}"/><wp:wrapSquare wrapText="bothSides"/>` +
    `<wp:docPr id="1" name="pic"/><a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr>` +
    '<pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/>' +
    '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm>' +
    `<a:ext cx="${width * EMU}" cy="${100 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/** Lines of the paragraphs after the anchor: two empty ones, then text. */
function after(width: number, empties = 2, paragraph = '<w:p/>'): ParagraphFragmentRecord[] {
  const empty = paragraph.repeat(empties);
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body><w:p>${float(width)}<w:r><w:t>Anchor</w:t></w:r></w:p>${empty}` +
      '<w:p><w:r><w:t>Next</w:t></w:r></w:p></w:body></w:document>'
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(part),
  });
  return (layout.pages[0]!.fragments as ParagraphFragmentRecord[]).filter(
    (fragment) => fragment.kind === 'paragraph'
  );
}

describe('a picture with no wrapping and a floating table', () => {
  function place(width: number, y = 95, anchor: 'text' | 'page' = 'page') {
    const image = float(30).replace('<wp:wrapSquare wrapText="bothSides"/>', '<wp:wrapNone/>');
    const picture = `<w:p><w:pPr><w:spacing w:before="60"/></w:pPr>${image}</w:p>`;
    const floating =
      `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="${anchor}" w:tblpY="${y * 20}"/>` +
      `<w:tblW w:type="dxa" w:w="${width}"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
      '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="1200"/></w:trPr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    const part = load(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
        '<w:body><w:p><w:r><w:t>Lead</w:t></w:r></w:p>' +
        (anchor === 'page' ? picture + floating : floating + picture) +
        '<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>'
    );
    const { pages } = layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 14),
      inlineDrawingLayout: layoutContext(part),
    });
    expect(pages).toHaveLength(1);
    const page = pages[0]!;
    const [lead, mark, after] = page.fragments.filter((f) => f.kind === 'paragraph');
    const table = page.fragments.find((f) => f.kind === 'table')!;
    return {
      image: page.anchoredDrawings![0]!.y,
      leadEnd: lead!.box.y + lead!.box.height,
      mark: mark!.lines[0]!.box,
      after: after!.box.y,
      bottom: table.box.y + table.box.height,
    };
  }

  test('only the mark moves below the table, with the space before applied once', () => {
    const placed = place(9360);
    expect(placed.image).toBeCloseTo(placed.leadEnd + 10, 3);
    expect(placed.mark.y).toBeCloseTo(placed.bottom + 3, 3);
    expect(placed.after).toBeCloseTo(placed.mark.y + placed.mark.height, 3);
  });

  test('the picture and a text-anchored table can share a paragraph', () => {
    const placed = place(9360, 4, 'text');
    expect(placed.image).toBeCloseTo(placed.leadEnd + 10, 3);
    expect(placed.mark.y).toBeCloseTo(placed.bottom + 3, 3);
    expect(placed.after).toBeCloseTo(placed.mark.y + placed.mark.height, 3);
  });

  test('the mark stays beside a narrow table or above a lower one', () => {
    for (const placed of [
      place(3500),
      place(9360, 140),
      place(3500, 4, 'text'),
      place(9360, 35, 'text'),
    ]) {
      expect(placed.mark.y).toBeCloseTo(placed.leadEnd + 3, 3);
      expect(placed.image).toBeCloseTo(placed.leadEnd + 10, 3);
    }
  });
});

describe('an empty paragraph beside a square float', () => {
  test('moves below a float that covers the whole column', () => {
    const [, first, second, next] = after(468);
    // The float spans 10pt to 110pt below the anchor's top at 0.
    expect(first!.lines[0]!.box.y).toBeGreaterThanOrEqual(110 - 0.01);
    const pitch = first!.lines[0]!.box.height;
    expect(second!.lines[0]!.box.y).toBeCloseTo(first!.lines[0]!.box.y + pitch, 3);
    expect(next!.lines[0]!.box.y).toBeCloseTo(second!.lines[0]!.box.y + pitch, 3);
    // As far below the float as the text after it lands without the empty paragraphs.
    const [, direct] = after(468, 0);
    expect(first!.lines[0]!.box.y).toBeCloseTo(direct!.lines[0]!.box.y, 3);
  });

  test('keeps its space before below the float, once, as a text paragraph does', () => {
    const before = '<w:pPr><w:spacing w:before="240"/></w:pPr>';
    const [, empty] = after(468, 1, `<w:p>${before}</w:p>`);
    const [, text] = after(468, 1, `<w:p>${before}<w:r><w:t>Text</w:t></w:r></w:p>`);
    // A text paragraph sets the reference: below the float, with its space before once.
    expect(empty!.box.y).toBeCloseTo(text!.box.y, 3);
    expect(empty!.lines[0]!.box.y).toBeCloseTo(text!.lines[0]!.box.y, 3);
    const [, plain] = after(468, 1);
    expect(empty!.lines[0]!.box.y - plain!.lines[0]!.box.y).toBeCloseTo(12, 3);
  });

  test('contextual spacing drops the space before below the float too', () => {
    const before = '<w:pPr><w:contextualSpacing/><w:spacing w:before="240"/></w:pPr>';
    const [, empty] = after(468, 1, `<w:p>${before}</w:p>`);
    const [, text] = after(468, 1, `<w:p>${before}<w:r><w:t>Text</w:t></w:r></w:p>`);
    expect(empty!.lines[0]!.box.y).toBeCloseTo(text!.lines[0]!.box.y, 3);
  });

  // A floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57) leaves the paragraph
  // mark a passage only when it is wider than the minimum passage beside a table, as for text.
  const besideTable = (width: number, firstContent = '') => {
    const table =
      '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
      'w:horzAnchor="margin" w:tblpX="-90" w:tblpY="86"/>' +
      `<w:tblW w:w="${width}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
      '<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
      `<w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const part = load(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p><w:r><w:t>Lead</w:t></w:r></w:p>` +
        `${table}<w:p>${firstContent}</w:p><w:p/>` +
        '<w:p><w:r><w:t>Next</w:t></w:r></w:p></w:body></w:document>'
    );
    const layout = layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 14),
    });
    const fragments = layout.pages[0]!.fragments;
    const floating = fragments.find((fragment) => fragment.kind === 'table')!;
    const [lead, first, second] = (fragments as ParagraphFragmentRecord[]).filter(
      (fragment) => fragment.kind === 'paragraph'
    );
    return { floating, lead: lead!, first: first!, second: second! };
  };

  test('the empty paragraphs a floating table anchors move below it without a passage', () => {
    const { floating, first, second } = besideTable(9200);
    expect(first.box.y).toBeCloseTo(floating.box.y + floating.box.height, 3);
    expect(second.box.y).toBeCloseTo(first.box.y + first.box.height, 3);
  });

  test('the empty paragraphs a floating table anchors keep their place beside a passage', () => {
    const { lead, first, second } = besideTable(8000);
    expect(first.box.y).toBeCloseTo(lead.box.height, 3);
    expect(second.box.y).toBeCloseTo(first.box.y + first.box.height, 3);
  });

  const clearAll = '<w:br w:type="textWrapping" w:clear="all"/>';
  for (const br of ['<w:br/>', clearAll]) {
    test(`a blocked opening line keeps both lines around ${br}`, () => {
      const { floating, first, second } = besideTable(9200, `<w:r>${br}</w:r>`);
      const bottom = floating.box.y + floating.box.height;
      const [before, after] = first.lines;
      expect(first.lines).toHaveLength(2);
      expect(before!.box.y).toBeCloseTo(bottom, 3);
      expect(after!.box.y).toBeCloseTo(bottom + before!.box.height, 3);
      expect(second.box.y).toBeCloseTo(after!.box.y + after!.box.height, 3);
      expect(before!.spans.map((s) => s.text)).toEqual(['\n']);
      expect(before!.range.end - before!.range.start).toBe(1);
    });
  }

  test('a break beside a narrow table clears only the following line', () => {
    const { lead, floating, first } = besideTable(8000, `<w:r>${clearAll}<w:t>Label</w:t></w:r>`);
    expect(first.lines[0]!.box.y).toBeCloseTo(lead.box.height, 3);
    expect(first.lines[1]!.box.y).toBeCloseTo(floating.box.y + floating.box.height, 3);
    expect(first.lines[1]!.spans[0]!.text).toBe('Label');
  });

  test('keeps its place beside a float that leaves a passage', () => {
    const [anchor, first, second] = after(200);
    const pitch = anchor!.lines[0]!.box.height;
    expect(first!.lines[0]!.box.y).toBeCloseTo(anchor!.lines[0]!.box.y + pitch, 3);
    expect(second!.lines[0]!.box.y).toBeCloseTo(first!.lines[0]!.box.y + pitch, 3);
  });
});
