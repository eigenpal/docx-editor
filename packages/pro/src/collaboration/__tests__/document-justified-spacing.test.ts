/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import type { TextMeasurer } from '@docx-editor.dev/core/layout';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { checkPeers } from './document-form-peer-support.ts';

function formCell(width: number, paragraphs: string): string {
  return (
    `<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="${width}"/><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc>` +
    `${paragraphs}</w:tc></w:tr></w:tbl>`
  );
}

function justifiedCell(width: number, runs: string): string {
  return formCell(width, `<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${runs}</w:p>`);
}

const form =
  justifiedCell(
    1500,
    '<w:r><w:t xml:space="preserve">Name B</w:t></w:r>' +
      '<w:r><w:rPr><w:spacing w:val="80"/></w:rPr><w:t xml:space="preserve"> </w:t></w:r>' +
      '<w:r><w:t>C next</w:t></w:r>'
  ) +
  '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';

test('both editors place words after a wider space during concurrent changes', async () => {
  await checkPeers(form, 15, [['Name ']], {
    measurer: {
      measure: (text, style) =>
        [...text].reduce(
          (width, letter) => width + (letter === ' ' ? 4 : 10) + style.characterSpacingPt,
          0
        ),
      lineMetrics: () => ({ height: 14, baseline: 11 }),
    },
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Missing paragraph');
      const spans = block.lines[0]!.spans;
      const b = spans.find((span) => span.text === 'B')!;
      const start = spans[0]!.box.x;
      // Undo restores the removed letters and keeps the remote insertion.
      if (spans[0]!.text.length === 6) {
        expect(b.box.x - start).toBeCloseTo(65, 6);
        expect(block.lines[1]!.spans[0]!.text.trim()).toBe('C');
        return;
      }
      const c = spans.find((span) => span.text.startsWith('C'))!;
      expect(c.box.x - start).toBeCloseTo(65, 6);
      // Three points of spare width give the wider space two points.
      // After the concurrent edit shortens the label, both spaces reach their limits.
      const original = spans
        .map((span) => span.text)
        .join('')
        .startsWith('Name ');
      expect(b.box.x - start).toBeCloseTo(original ? 45 : 39.5, 6);
    },
  });
});

test('both editors preserve the no-break space between letters in a justified cell', async () => {
  const runs = ['Name ', 'a', '\u00a0', 'B ', 'C ', 'next']
    .map((text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`)
    .join('');
  const body = justifiedCell(1900, runs) + '<w:p/>';
  await checkPeers(body, 14, [['Name ']], {
    measurer: {
      measure: (text) =>
        [...text].reduce((width, c) => width + (c === ' ' || c === '\u00a0' ? 4 : 10), 0),
      lineMetrics: () => ({ height: 12, baseline: 9 }),
    },
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      const spans = block.lines[0]!.spans;
      const a = spans.find((span) => span.text === 'a')!;
      const b = spans.find((span) => span.text.startsWith('B'))!;
      expect(b.box.x - a.box.x).toBeCloseTo(14, 6);
    },
  });
});

const shrinkMeasurer: TextMeasurer = {
  measure: (text, style) =>
    [...text].reduce(
      (width, c) => width + (c === ' ' ? 4 + (style.shaping?.wordSpacingPt ?? 0) : 10),
      0
    ),
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

test('both editors keep an ellipsis and periods with their word across edits', async () => {
  const body =
    justifiedCell(
      2320,
      ['Name aa c', '…', '….', '.']
        .map((text) => `<w:r><w:rPr><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t>${text}</w:t></w:r>`)
        .join('')
    ) + '<w:p/>';
  await checkPeers(body, 15, [['Name']], {
    measurer: shrinkMeasurer,
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      const lines = block.lines.map((line) => line.spans.map((span) => span.text).join(''));
      const longer = lines[0]!.indexOf(' ') > 4;
      expect(lines).toHaveLength(longer ? 2 : 1);
      expect(lines.at(-1)!.endsWith('c……..')).toBe(true);
    },
  });
});

test('both editors keep the last letter when the final gap exceeds the cell width', async () => {
  const body =
    justifiedCell(
      965,
      '<w:r><w:rPr><w:spacing w:val="20"/><w:sz w:val="22"/></w:rPr><w:t>Name aa</w:t></w:r>'
    ).replace('<w:jc w:val="both"/>', '') + '<w:p/>';
  await checkPeers(body, 15, [['Name ']], {
    measurer: createFixedMeasurer(6, 14),
    checkTable(table) {
      const cell = table.rows[0]!.cells[0]!;
      const block = cell.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      const text = block.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
      expect(block.lines).toHaveLength(text.length > 7 ? 2 : 1);
      const last = block.lines.at(-1)!.spans.at(-1)!;
      expect(last.box.x + last.box.width).toBeLessThanOrEqual(cell.box.x + cell.box.width);
    },
  });
});

test('both editors fit a number at a written hyphen during concurrent changes', async () => {
  const body = justifiedCell(2840, '<w:r><w:t>Name aa bb cc 12-34-56</w:t></w:r>') + '<w:p/>';
  await checkPeers(body, 15, [['Name ']], {
    measurer: shrinkMeasurer,
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      const lines = block.lines.map((line) =>
        line.spans
          .map((span) => span.text)
          .join('')
          .trimEnd()
      );
      // Undo restores the deleted letters, but keeps the remote insertion.
      const longer = lines[0]!.indexOf(' ') > 4;
      expect(lines[0]!.endsWith(longer ? 'cc' : '12-')).toBe(true);
      expect(lines[1]).toBe(longer ? '12-34-56' : '34-56');
    },
  });
});

test('both editors keep the blank before a word that moves across the margin', async () => {
  const blank = ' '.repeat(20);
  const body =
    justifiedCell(3240, `<w:r><w:t xml:space="preserve">Name a a a a${blank}b</w:t></w:r>`) +
    '<w:p/>';
  await checkPeers(body, 15, [['Name ']], {
    measurer: shrinkMeasurer,
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      const first = block.lines[0]!.spans;
      const text = first.map((span) => span.text).join('');
      if (first[0]!.text.length > 5) {
        expect(text.endsWith(blank)).toBe(true);
        expect(block.lines[1]!.spans[0]!.text).toBe('b');
        return;
      }
      expect(text.endsWith(blank + 'b')).toBe(true);
      expect(first.every((span) => !span.lineEndWhitespace)).toBe(true);
      expect(first.at(-1)!.box.x - first[0]!.box.x).toBeCloseTo(152, 6);
    },
  });
});

test('both editors keep the final letter before a manual break during concurrent edits', async () => {
  const body =
    justifiedCell(
      1540,
      '<w:r><w:t xml:space="preserve">Edit bb c</w:t></w:r>' +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>j</w:t></w:r><w:r><w:br/></w:r>' +
        '<w:r><w:t>Next</w:t></w:r>'
    ) + '<w:p/>';
  await checkPeers(body, 15, [['Edit ']], {
    measurer: {
      measure: (text, style) =>
        [...text].reduce(
          (sum, ch) =>
            sum + (ch === ' ' ? 4 + (style.shaping?.wordSpacingPt ?? 0) : ch === 'j' ? 1 : 10),
          0
        ),
      lineMetrics: () => ({ height: 14, baseline: 11 }),
    },
    checkTable(table) {
      const p = table.rows[0]!.cells[0]!.blocks[0]!;
      if (p.kind !== 'paragraph') throw Error('Missing paragraph');
      const text = p.lines.map((line) =>
        line.spans
          .map((s) => s.text)
          .join('')
          .trimEnd()
      );
      expect(text.at(-1)).toBe('Next');
      expect(text.at(-2)?.endsWith('cj')).toBe(true);
      if (text[0]?.startsWith('Edit ')) expect(text[0]).toBe('Edit bb cj');
    },
  });
});

test('both editors preserve zero-width tabs during edits and after reopening', async () => {
  const body =
    justifiedCell(3000, '<w:r><w:t>Name</w:t><w:tab/><w:tab/><w:t>Value</w:t></w:r>') + '<w:p/>';
  await checkPeers(body, 15, [['Name']], {
    settings: '<w:defaultTabStop w:val="0"/>',
    measurer: createFixedMeasurer(6, 14),
    checkTable(table) {
      const p = table.rows[0]!.cells[0]!.blocks[0]!;
      if (p.kind !== 'paragraph') throw Error('Missing cell content');
      const spans = p.lines[0]!.spans;
      const tabs = spans.filter((s) => s.text === '\t');
      expect(tabs.map((s) => s.box.width)).toEqual([0, 0]);
      expect(tabs[0]!.range.end).toBe(tabs[1]!.range.start);
      const label = spans[0]!;
      expect(spans.at(-1)!.box.x).toBeCloseTo(label.box.x + label.box.width, 5);
    },
  });
});

test('both editors keep the second fixed gap when only the first paragraph suppresses spacing', async () => {
  const body =
    formCell(
      4000,
      '<w:p><w:pPr><w:spacing w:after="100"/><w:contextualSpacing/></w:pPr><w:r><w:t>Entry</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:spacing w:before="60"/></w:pPr><w:r><w:t>Label</w:t></w:r></w:p>'
    ) + '<w:p/>';
  await checkPeers(body, 15, [['Entry', 'Label']], {
    fixedParagraphSpacing: true,
    measurer: createFixedMeasurer(6, 14),
    checkTable(table) {
      const [a, b] = table.rows[0]!.cells[0]!.blocks;
      if (a?.kind !== 'paragraph' || b?.kind !== 'paragraph') throw Error('Missing paragraphs');
      const first = a.lines[0]!.box;
      expect(b.lines[0]!.box.y - first.y - first.height).toBeCloseTo(3, 6);
    },
  });
});

test('both editors place the custom tab before wrapping text at the cell margin', async () => {
  const body =
    formCell(
      4000,
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="3800"/></w:tabs><w:ind w:right="400"/></w:pPr>' +
        '<w:r><w:t>Entry</w:t><w:tab/><w:t xml:space="preserve"> Next</w:t></w:r></w:p>'
    ) + '<w:p/>';
  await checkPeers(body, 15, [['Entry']], {
    measurer: createFixedMeasurer(6, 14),
    checkTable(table) {
      const p = table.rows[0]!.cells[0]!.blocks[0];
      if (p?.kind !== 'paragraph') throw Error('Missing paragraph');
      expect(p.lines).toHaveLength(2);
      const first = p.lines[0]!.spans;
      const tab = first.find((s) => s.text === '\t')!;
      expect(tab.box.x + tab.box.width - first[0]!.box.x).toBeCloseTo(190, 5);
      expect(p.lines[1]!.spans.map((s) => s.text).join('')).toBe('Next');
    },
  });
});

test('both editors fit a label with a nonbreaking space in a separate run', async () => {
  const body =
    justifiedCell(
      5780,
      `<w:r><w:t xml:space="preserve">${'a '.repeat(24)}</w:t></w:r>` +
        '<w:r><w:t>Identifier</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>&#160;</w:t></w:r>' +
        '<w:r><w:t>:</w:t></w:r>'
    ) + '<w:p/>';
  await checkPeers(body, 15, [['Identifier']], {
    measurer: {
      measure: (text, style) =>
        text.length * 5 + (text.match(/ /g)?.length ?? 0) * (style.shaping?.wordSpacingPt ?? 0),
      lineMetrics: () => ({ height: 14, baseline: 11 }),
    },
    checkTable(table) {
      const first = table.rows[0]!.cells[0]!.blocks[0];
      if (first?.kind !== 'paragraph') throw Error('Missing cell paragraph');
      expect(first.lines).toHaveLength(1);
      const spans = first.lines[0]!.spans;
      expect(spans.at(-2)!.text).toBe('\u00a0');
      expect(spans.at(-2)!.box.width).toBe(5);
      expect(spans.at(-1)!.text).toBe(':');
    },
  });
});

test('both editors keep a pair of left tabs with its label past the right indent', async () => {
  const paragraph =
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/>' +
    '<w:tab w:val="left" w:pos="2160"/><w:tab w:val="left" w:pos="4620"/>' +
    '<w:tab w:val="left" w:pos="4900"/></w:tabs><w:ind w:right="600"/><w:jc w:val="both"/></w:pPr>' +
    '<w:r><w:t>Opening line with several words</w:t><w:tab/><w:tab/><w:t>Tail</w:t></w:r></w:p>';
  const body =
    paragraph +
    formCell(2400, '<w:p/>') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="6000"/>' +
    '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(body, 15, [['Tail']], {
    measurer: createFixedMeasurer(6, 14),
    checkTable(_table, page) {
      const first = page.fragments[0]!;
      if (first.kind !== 'paragraph') throw Error('Missing opening paragraph');
      expect(first.lines).toHaveLength(2);
      const last = first.lines[1]!.spans;
      expect(last.map((span) => span.text).join('')).toBe('\t\tTail');
      expect(last.at(-1)!.box.x - last[0]!.box.x).toBeCloseTo(108, 6);
    },
  });
});

test('both editors resize a wrapped blank line when a peer deletes the final space', async () => {
  const contents = new Set<string>();
  const body =
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="4700"/></w:tabs>' +
    '<w:spacing w:line="240" w:lineRule="auto"/>' +
    '<w:rPr><w:sz w:val="44"/></w:rPr></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:tab/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve"> Tail</w:t></w:r></w:p>' +
    formCell(2400, '<w:p/>') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="6000"/>' +
    '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(body, 15, [['Tail']], {
    measurer: createFixedMeasurer(6, 14),
    checkTable(_table, page) {
      const first = page.fragments[0];
      if (first?.kind !== 'paragraph') throw Error('Missing opening paragraph');
      expect(first.lines).toHaveLength(2);
      const line = first.lines[0]!;
      const blank = line.spans.map((span) => span.text).join('');
      contents.add(blank);
      expect(line.box.height).toBeCloseTo(blank === '\t ' ? 14 : (14 * 16) / 11, 5);
    },
  });
  expect([...contents]).toEqual(['\t ', '\t']);
});

test('both editors omit leading space at the top of a full-height column', async () => {
  const body =
    '<w:p><w:r><w:t>Start</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:spacing w:before="240" w:after="0"/></w:pPr>' +
    '<w:r><w:br w:type="column"/><w:t>Tail</w:t></w:r></w:p>' +
    formCell(2400, '<w:p/>') +
    '<w:sectPr><w:pgSz w:w="10000" w:h="8000"/>' +
    '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>' +
    '<w:cols w:num="2" w:space="200"/></w:sectPr>';
  await checkPeers(body, 15, [['Start']], {
    checkTable(_, sheet) {
      const [top, first, second] = sheet.fragments;
      if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph')
        throw Error('Expected both sides of the break');
      expect(second.paragraphId).toBe(first.paragraphId);
      expect(second.box.x).toBeGreaterThan(first.box.x);
      expect(second.lines[0]!.box.y).toBe(top!.box.y);
    },
  });
});

test('both editors preserve column break spacing above a continuous section during edits', async () => {
  const page =
    '<w:type w:val="continuous"/><w:pgSz w:w="10000" w:h="8000"/>' +
    '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>';
  const body =
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:sectPr>${page}</w:sectPr></w:pPr><w:r><w:t>Start</w:t></w:r></w:p>` +
    '<w:p><w:pPr><w:spacing w:before="120" w:after="0"/></w:pPr><w:r><w:br w:type="column"/></w:r></w:p>' +
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:sectPr>${page}<w:cols w:num="3"/></w:sectPr></w:pPr></w:p>` +
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>After</w:t></w:r></w:p>' +
    formCell(2400, '<w:p/>') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(body, 15, [['After']], {
    checkTable(_, sheet) {
      const [top, first, second] = sheet.fragments;
      if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph')
        throw Error('Expected both sides of the break');
      expect(first.paragraphId).toBe(second.paragraphId);
      expect(second.lines[0]!.box.y).toBeCloseTo(top!.box.y + top!.box.height + 6, 5);
      expect(sheet.fragments[4]!.box.y).toBeCloseTo(second.box.y + second.box.height, 5);
    },
  });
});
