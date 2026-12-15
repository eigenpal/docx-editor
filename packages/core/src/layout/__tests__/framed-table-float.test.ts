// A table whose cell paragraphs all carry one text frame (`w:framePr`, CT_FramePr, ECMA-376
// Part 1, 17.3.1.11) is that frame's content: it floats at the frame's position, as a floating
// table (`w:tblpPr`, CT_TblPPr, 17.4.57) with the frame's anchors and offsets would. A table whose
// cells disagree, or whose frame keeps text off its sides, stays in the flow.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const FRAME =
  '<w:framePr w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="2400" w:y="2000"/>';
const paragraph = (text: string, frame = '') =>
  `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string, frame: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr>${paragraph(text, frame)}</w:tc>`;
const table = (first: string, second = first) =>
  '<w:tbl><w:tblPr><w:tblW w:w="2400" w:type="dxa"/><w:tblCellMar>' +
  '<w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
  `<w:tr>${cell('Left', first)}${cell('Right', second)}</w:tr></w:tbl>`;

test('a table that fits its exact text frame can reach into the bottom margin', () => {
  function place(height: number, rule = 'exact', reserve = 0) {
    const frame = `<w:framePr w:hRule="${rule}" w:h="${height}" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="0" w:y="500"/>`;
    const row = (text: string) =>
      '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="620"/></w:trPr>' +
      cell(text, frame) +
      '</w:tr>';
    const body =
      paragraph('Lead').replace('w:line="240"', 'w:line="2200"') +
      '<w:tbl><w:tblPr><w:tblW w:w="5200" w:type="dxa"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="5200"/></w:tblGrid>' +
      row('Top') +
      row('Bottom') +
      '</w:tbl>' +
      table('') +
      '<w:p/>';
    return layoutSemanticDocument(load(body), 1, {
      measurer: createFixedMeasurer(6, 12),
      compatibilityMode: 15,
      pageBottomReserves: reserve ? new Map([[0, reserve]]) : undefined,
      geometry: { width: 300, height: 220, margin: { top: 20, bottom: 20, left: 20, right: 20 } },
    });
  }

  // The text ends at 180 pt and the page ends at 200 pt. The frame spans 135 to 199 pt.
  const result = place(1280);
  expect(result.pages).toHaveLength(1);
  const placed = result.pages[0]!.fragments.find((part) => part.kind === 'table')!;
  expect(placed.rows).toHaveLength(2);
  expect(placed.box.y).toBeCloseTo(135, 5);
  expect(placed.box.height).toBeCloseTo(62, 5);
  expect(place(1240).pages).toHaveLength(1);
  expect(place(1300).pages).toHaveLength(1);
  expect(place(1280, 'atLeast').pages).toHaveLength(2);
  expect(place(1239).pages).toHaveLength(2);
  expect(place(1301).pages).toHaveLength(2);
  expect(place(1280, 'exact', 10).pages).toHaveLength(2);
});

/** The first line box of each text, with its page. */
function linesByText(
  body: string,
  compatibilityMode = 15
): Map<string, { page: number; x: number; y: number; textX: number }> {
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
    geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const boxes = new Map<string, { page: number; x: number; y: number; textX: number }>();
  layout.pages.forEach((page, index) => {
    for (const line of linesOf({ ...layout, pages: [page] })) {
      const text = line.spans.map((span) => span.text).join('');
      if (!boxes.has(text))
        boxes.set(text, {
          page: index,
          x: line.box.x,
          y: line.box.y,
          textX: line.spans[0]?.box.x ?? line.contentX,
        });
    }
  });
  return boxes;
}

test('a table inside one page-anchored text frame floats at the frame position', () => {
  const boxes = linesByText(paragraph('Lead') + table(FRAME) + paragraph('After'));
  expect(boxes.get('Left')!.x).toBeCloseTo(120, 3);
  expect(boxes.get('Left')!.y).toBeCloseTo(100, 3);
  expect(boxes.get('Right')!.x).toBeCloseTo(180, 3);
  // The table takes no room in the flow: the next paragraph sits right below the lead.
  expect(boxes.get('After')!.y).toBeCloseTo(12, 3);
});

test('a shared frame positions the table edge before its cell margin in every mode', () => {
  const frame = table(FRAME).replace('<w:left w:w="0"', '<w:left w:w="108"');
  const aligned = frame.replaceAll('w:x="2400"', 'w:xAlign="left"');
  const inside = frame.replaceAll('w:x="2400"', 'w:xAlign="inside"');
  const direct = frame.replace(
    '<w:tblPr>',
    '<w:tblPr><w:tblpPr w:horzAnchor="page" w:vertAnchor="page" w:tblpX="2401" w:tblpY="2001"/>'
  );
  for (const mode of [11, 14, 15]) {
    const first = (t: string) => linesByText(t + paragraph('After'), mode).get('Left')!.x;
    expect(first(frame)).toBeCloseTo(125.4, 3);
    expect(first(aligned)).toBeCloseTo(5.4, 3);
    expect(first(inside)).toBeCloseTo(first(aligned), 3);
    expect(first(direct)).toBeCloseTo(mode < 15 ? 120 : 125.4, 3);
  }
});

test('a text-relative frame keeps the signed Y offset when converted to a floating table', () => {
  const frame = FRAME.replace('w:vAnchor="page"', 'w:vAnchor="text"');
  const boxes = linesByText(paragraph('Lead') + table(frame) + paragraph('After'));
  expect(boxes.get('Left')!.x).toBeCloseTo(120, 5);
  expect(boxes.get('Left')!.y).toBeCloseTo(12 + 100, 5);
});

test('the table indent starts inside a shared text frame and leaves the other blocks in place', () => {
  const inside = (width: number) =>
    table(FRAME).replace('<w:tblPr>', `<w:tblPr><w:tblInd w:type="dxa" w:w="${width}"/>`);
  const boxes = linesByText(
    paragraph('Top', FRAME) + inside(180) + paragraph('Bottom', FRAME) + paragraph('Anchor')
  );
  expect(boxes.get('Top')!.x).toBeCloseTo(120, 3);
  expect(boxes.get('Left')!.x).toBeCloseTo(129, 3);
  expect(boxes.get('Right')!.x).toBeCloseTo(189, 3);
  expect(boxes.get('Left')!.y).toBeCloseTo(112, 3);
  expect(boxes.get('Bottom')!.x).toBeCloseTo(120, 3);
  expect(boxes.get('Bottom')!.y).toBeCloseTo(124, 3);
  expect(linesByText(inside(-80) + paragraph('Anchor')).get('Left')!.x).toBeCloseTo(116, 3);
});

test('a shared text frame needs no separate body paragraph to position the table', () => {
  const boxes = linesByText(paragraph('Top', FRAME) + table(FRAME) + paragraph('Bottom', FRAME));
  expect(boxes.get('Top')!.y).toBeCloseTo(100, 3);
  expect(boxes.get('Left')!.y).toBeCloseTo(112, 3);
  expect(boxes.get('Bottom')!.y).toBeCloseTo(124, 3);
  const first = linesByText(table(FRAME) + paragraph('Caption', FRAME));
  expect(first.get('Left')!.y).toBeCloseTo(100, 3);
  expect(first.get('Caption')!.y).toBeCloseTo(112, 3);
});

test('a table with its own position or a centered grid ignores the frame indent', () => {
  const indented = table(FRAME).replace('<w:tblPr>', '<w:tblPr><w:tblInd w:type="dxa" w:w="180"/>');
  const position =
    '<w:tblpPr w:horzAnchor="page" w:vertAnchor="page" w:tblpX="1601" w:tblpY="2001"/>';
  const explicit = indented.replace('<w:tblPr>', '<w:tblPr>' + position);
  expect(linesByText(explicit).get('Left')!.x).toBeCloseTo(80, 3);
  const centered = indented.replace('<w:tblPr>', '<w:tblPr><w:jc w:val="center"/>');
  expect(linesByText(centered).get('Left')!.x).toBeCloseTo(120, 3);
});

test('a table whose cells do not share one frame stays in the flow', () => {
  const boxes = linesByText(paragraph('Lead') + table(FRAME, '') + paragraph('After'));
  expect(boxes.get('Left')!.x).toBeCloseTo(0, 3);
  expect(boxes.get('Left')!.y).toBeCloseTo(12, 3);
  expect(boxes.get('After')!.y).toBeCloseTo(24, 3);
});

test('a table in a frame that keeps text off its sides stays in the flow', () => {
  const notBeside = FRAME.replace('w:wrap="around"', 'w:wrap="notBeside"');
  const boxes = linesByText(paragraph('Lead') + table(notBeside) + paragraph('After'));
  expect(boxes.get('Left')!.y).toBeCloseTo(12, 3);
  expect(boxes.get('After')!.y).toBeCloseTo(24, 3);
});

test('matching frame paragraphs and tables occupy successive lines in source order', () => {
  for (const height of ['', 'w:h="1200" w:hRule="exact"', 'w:h="1200" w:hRule="atLeast"']) {
    const frame = FRAME.replace('/>', ` w:w="2400" ${height}/>`);
    const reordered = frame.replace('w:wrap="around" ', '').replace('/>', ' w:wrap="around"/>');
    const content =
      paragraph('First', frame) +
      paragraph('Second', frame) +
      table(reordered) +
      paragraph('Third', frame) +
      paragraph('Fourth', frame);
    const boxes = linesByText(content + paragraph('Anchor'));
    for (const [index, text] of ['First', 'Second', 'Left', 'Third', 'Fourth'].entries())
      expect(boxes.get(text)!.y).toBeCloseTo(100 + index * 12, 3);
    expect(boxes.get('Right')!.y).toBeCloseTo(124, 3);
    expect(boxes.get('Anchor')!.y).toBeCloseTo(0, 3);
  }
});

test('a table at either end shares the paragraph frame', () => {
  const caption = paragraph('Caption', FRAME);
  const anchor = paragraph('Anchor');
  const leading = linesByText(table(FRAME) + caption + anchor);
  expect(leading.get('Left')!.y).toBeCloseTo(100, 3);
  expect(leading.get('Caption')!.y).toBeCloseTo(112, 3);
  const trailing = linesByText(caption + table(FRAME) + anchor);
  expect(trailing.get('Caption')!.y).toBeCloseTo(100, 3);
  expect(trailing.get('Left')!.y).toBeCloseTo(112, 3);
});

test('equal coordinates do not join distinct frames or explicitly positioned tables', () => {
  const other = FRAME.replace('/>', ' w:hSpace="60"/>');
  const explicit = table(FRAME).replace(
    '<w:tblPr>',
    '<w:tblPr><w:tblpPr w:horzAnchor="page" w:vertAnchor="page" w:tblpX="2401" w:tblpY="2001"/>'
  );
  for (const content of [table(other), explicit]) {
    const boxes = linesByText(paragraph('Caption', FRAME) + content + paragraph('Anchor'));
    expect(boxes.get('Caption')!.y).toBeCloseTo(100, 3);
    expect(boxes.get('Left')!.y).toBeCloseTo(100, 3);
  }
});

const columns = '<w:sectPr><w:cols w:num="2" w:space="400"/></w:sectPr>';
const turn = '<w:p><w:r><w:br w:type="column"/></w:r></w:p>';
const onPage =
  '<w:framePr w:hAnchor="page" w:vAnchor="page" w:x="4200" w:y="0" w:w="3800" w:wrap="around"/>';

test('a fixed page frame reserves its height in the column it covers', () => {
  const body =
    paragraph('Title', onPage) +
    table(onPage) +
    paragraph('Caption', onPage) +
    paragraph('Lead') +
    turn +
    paragraph('After') +
    columns;
  const lines = linesByText(body);
  expect(lines.get('Title')!.x).toBeCloseTo(210, 4);
  expect(lines.get('Title')!.y).toBeCloseTo(0, 4);
  expect(lines.get('Left')!.y).toBeCloseTo(12, 4);
  expect(lines.get('Caption')!.y).toBeCloseTo(24, 4);
  expect(lines.get('Lead')!.x).toBeCloseTo(0, 4);
  expect(lines.get('Lead')!.y).toBeCloseTo(0, 4);
  expect(lines.get('After')!.x).toBeCloseTo(210, 4);
  expect(lines.get('After')!.y).toBeGreaterThanOrEqual(36);
});

test('a narrow page frame leaves the rest of the target column open', () => {
  const narrow = onPage.replace('w:w="3800"', 'w:w="1200" w:h="1200" w:hRule="exact"');
  const lines = linesByText(
    paragraph('Title', narrow) + paragraph('Lead') + turn + paragraph('After') + columns
  );
  expect(lines.get('Lead')!.y).toBeCloseTo(0, 4);
  // w:x sets the frame edge at 210 pt. The adjacent text starts one twip
  // inside the far edge. The frame itself stays at its authored position.
  expect(lines.get('Title')!.x).toBeCloseTo(210, 4);
  expect(lines.get('After')!.textX).toBeCloseTo(270 - 1 / 20, 4);
  expect(lines.get('After')!.y).toBeLessThan(60);
});

test('column-relative frames, automatic widths, and unsupported wrapping still use column flow', () => {
  for (const props of [
    onPage.replace('w:w="3800"', ''),
    onPage.replace('w:hAnchor="page"', 'w:hAnchor="text"'),
    onPage.replace('w:vAnchor="page"', 'w:vAnchor="text"'),
    onPage.replace('w:wrap="around"', 'w:wrap="none"'),
  ]) {
    const lines = linesByText(paragraph('Title', props) + paragraph('Lead') + columns);
    expect(lines.get('Title')!.x).toBeCloseTo(0, 4);
    expect(lines.get('Lead')!.y).toBeCloseTo(12, 4);
  }
});
