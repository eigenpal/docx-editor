/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  glyphSizeFactorOf,
  sha256FontBytes,
  SYMBOL_STAND_IN_FAMILY,
  type FontSource,
  type TableFragmentRecord,
} from '@docx-editor.dev/core/layout';
import {
  boldFaceBytes,
  regularFaceBytes,
} from '../../../../core/src/layout/__tests__/fixtures/layout-shaping.ts';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import { checkPeers } from './document-form-peer-support.ts';

function source(family: string, bytes: Uint8Array): FontSource {
  return {
    request: { family, weight: 400, style: 'normal' },
    bytes,
    id: family,
    hash: sha256FontBytes(bytes),
    faceIndex: 0,
  };
}

function checkMatchingWidths(table: TableFragmentRecord): void {
  const widths = table.rows[0]!.cells[0]!.blocks.slice(0, 3).map((block) => {
    if (block.kind !== 'paragraph') throw Error('Expected paragraph');
    return block.lines[0]!.spans[0]!.box.width;
  });
  expect(widths[0]).toBeCloseTo(widths[1]!, 5);
  expect(widths[0]).not.toBeCloseTo(widths[2]!, 5);
}

test('two editors keep Arabic advances when the italic face lacks the script', async () => {
  const family = 'Example';
  const label = (italic: boolean, text = 'سلام عليكم') =>
    `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:cs="${family}"/><w:bCs/>` +
    `${italic ? '<w:iCs/>' : ''}<w:rtl/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    label(true) +
    label(false) +
    label(true, 'تجربة') +
    '</w:tc></w:tr></w:tbl><w:p/>';
  const asset = (name: string) =>
    new Uint8Array(readFileSync(new URL(`../../../../fonts/assets/${name}`, import.meta.url)));
  const bold = (bytes: Uint8Array, style: 'normal' | 'italic') => ({
    ...source(family, bytes),
    id: 'bold-' + style,
    request: { family, weight: 700, style },
  });
  await checkPeers(body, 15, [['تجربة']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 4_000_000,
      sources: [
        source(family, regularFaceBytes()),
        bold(boldFaceBytes(), 'normal'),
        bold(asset('LiberationSans-BoldItalic.ttf'), 'italic'),
        source('Noto Sans Arabic', asset('NotoSansArabic-Regular.ttf')),
      ],
      defaultFont: { family, sizeHalfPoints: 28 },
    },
    checkTable(table) {
      const widths = table.rows[0]!.cells[0]!.blocks.slice(0, 2).map((block) => {
        if (block.kind !== 'paragraph') throw Error('Missing Arabic label');
        return block.lines[0]!.spans[0]!.box.width;
      });
      expect(widths[0]).toBeGreaterThan(0);
      expect(widths[0]).toBeCloseTo(widths[1]!, 5);
    },
  });
});

test('two editors keep a missing display face aligned with its base family', async () => {
  const label = (family: string, text = 'Waves') =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    label('Example Display') +
    label('Example') +
    label('Body') +
    label('Example Display', 'Edit') +
    '</w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(form, 15, [['Edit']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [source('Example', regularFaceBytes()), source('Body', boldFaceBytes())],
      defaultFont: { family: 'Body', sizeHalfPoints: 24 },
    },
    checkTable: checkMatchingWidths,
  });
});

test('a positioned script keeps its line and peer selection on a width alias', async () => {
  const body = source('Body', regularFaceBytes());
  const alias = { ...body.request, family: 'Helvetica' };
  const run = (text: string, extra = '') =>
    `<w:r><w:rPr><w:rFonts w:ascii="${alias.family}"/><w:sz w:val="20"/>${extra}</w:rPr>` +
    `<w:t>${text}</w:t></w:r>`;
  const raised = '<w:position w:val="2"/><w:vertAlign w:val="superscript"/>';
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr>' +
    `${run('Edit', raised)}${run('label')}</w:p></w:tc></w:tr></w:tbl><w:p/>`;
  await checkPeers(table, 15, [['Edit']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [body],
      substitutions: [{ from: alias, to: body.request }],
      defaultFont: { family: 'Body', sizeHalfPoints: 20 },
    },
    checkTable: (fragment) => {
      const paragraph = fragment.rows[0]!.cells[0]!.blocks[0]!;
      if (paragraph.kind !== 'paragraph') throw Error('Expected paragraph');
      expect(paragraph.lines[0]!.box.height).toBeCloseTo(13, 5);
      const raised = paragraph.lines[0]!.spans.find(
        (span) => span.style.verticalAlign === 'superscript'
      );
      if (!raised) throw Error('Expected superscript');
      expect(glyphSizeFactorOf(raised.style)).toBeCloseTo(0.7, 6);
    },
  });
});

test('both editors use the minor theme font for printable codes from a missing Latin symbol face', async () => {
  const letter = (face: string) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${face}" w:hAnsi="${face}"/></w:rPr><w:t>W</w:t></w:r></w:p>`;
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:sym w:font="Example Symbols" w:char="0057"/></w:r></w:p>' +
    letter('Theme Text') +
    letter('Body') +
    '<w:p><w:r><w:t>Edit</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(form, 15, [['Edit']], {
    fontTable: `<w:fonts xmlns:w="${WML_NAMESPACE_URI}"><w:font w:name="Example Symbols"><w:charset w:val="00"/></w:font></w:fonts>`,
    theme:
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Plain">' +
      '<a:majorFont><a:latin typeface="Body"/></a:majorFont><a:minorFont><a:latin typeface="Theme Text"/></a:minorFont>' +
      '</a:fontScheme></a:themeElements></a:theme>',
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [source('Theme Text', regularFaceBytes()), source('Body', boldFaceBytes())],
      defaultFont: { family: 'Body', sizeHalfPoints: 24 },
    },
    checkTable: checkMatchingWidths,
  });
});

test('both editors keep balanced spaces beside ballot boxes during toggles and edits', async () => {
  const run = (text: string) =>
    `<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Option"/><w:enabled/>' +
    '<w:checkBox><w:sizeAuto/></w:checkBox></w:ffData></w:fldChar></w:r>' +
    '<w:r><w:instrText> FORMCHECKBOX </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' +
    `<w:p>${run('☐')}${run(' ')}${run('Option')}</w:p>` +
    `<w:p>${run('Label')}${run(' ')}${run('☒')}</w:p>` +
    `<w:p>${run('Left')}${run(' ')}${field}${run(' ')}${run('Right')}</w:p>` +
    `<w:p>${run(' ')}${run('Start')}</w:p></w:tc></w:tr></w:tbl><w:p/>`;
  await checkPeers(form, 15, [['Label', 'Right', 'Start']], {
    balanced: true,
    checkbox: true,
    measurer: {
      measure: (text, style) =>
        [...text].reduce((width, c) => width + (c === ' ' ? 3 : 8) + style.characterSpacingPt, 0),
      lineMetrics: () => ({ height: 14, baseline: 11 }),
      faceCovers: (text) => text !== '☐' && text !== '☒',
    },
    checkTable(table) {
      const cell = table.rows[0]!.cells[0]!;
      const gaps = cell.blocks.flatMap((block) =>
        block.kind === 'paragraph'
          ? block.lines.flatMap((line) =>
              line.spans.filter((span) => span.text === ' ').map((span) => span.box.width)
            )
          : []
      );
      expect(gaps).toEqual([6, 6, 6, 6, 6]);
    },
  });
});

test('both editors keep the extra spacing of a mixed-font line after edits', async () => {
  const run = (family: string, text: string) =>
    `<w:r><w:rPr><w:rFonts w:ascii="${family}"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>' +
    run('Tall', 'Label') +
    run('Deep', 'Value') +
    '</w:p>' +
    '<w:p><w:r><w:t>Next</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(form, 15, [['Label', 'Value']], {
    measurer: {
      measure: (text) => text.length * 5,
      lineMetrics: (style) =>
        style.fontFamily === 'Deep' ? { height: 11, baseline: 6 } : { height: 12, baseline: 10 },
    },
    checkTable(table) {
      const [first, next] = table.rows[0]!.cells[0]!.blocks;
      if (first?.kind !== 'paragraph' || next?.kind !== 'paragraph')
        throw Error('Missing cell text');
      expect(first.lines[0]!.box.height).toBe(21);
      expect(first.lines[0]!.trailingSpacing).toBe(6);
      expect(next.lines[0]!.box.y - first.lines[0]!.box.y).toBe(21);
    },
  });
});

test('both editors distinguish a qualified family from its base during edits and after reopening', async () => {
  const label = (family: string, text = 'Waves') =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const qualified = 'Orchard (A3)';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
    label(qualified) +
    label('Control') +
    label('Orchard') +
    label(qualified, 'Edit') +
    '</w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(form, 15, [['Edit']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [
        source(qualified, regularFaceBytes()),
        source('Control', regularFaceBytes()),
        source('Orchard', boldFaceBytes()),
      ],
      defaultFont: { family: 'Orchard', sizeHalfPoints: 24 },
    },
    checkTable: checkMatchingWidths,
  });
});

test('both editors keep a standalone footnote mark separate from its editable label', async () => {
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:footnoteRef/><w:t>Label</w:t></w:r></w:p>' +
    '</w:tc></w:tr></w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>';
  await checkPeers(body, 15, [['Label', 'After']], {
    checkTable(table) {
      const first = table.rows[0]!.cells[0]!.blocks[0]!;
      if (first.kind !== 'paragraph') throw new Error('Missing cell paragraph');
      const [mark, label] = first.lines[0]!.spans;
      expect(mark?.text).toBe('1');
      expect(mark?.noteNav).toBeUndefined();
      expect(label?.box.x).toBeGreaterThan(mark!.box.x);
    },
  });
});

test('both editors position a label after a symbol drawn by a fallback face', async () => {
  const limited = new Uint8Array(
    readFileSync(
      new URL(
        '../../../../core/src/layout/__tests__/fixtures/fonts/sound-mark-spacing.ttf',
        import.meta.url
      )
    )
  );
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>' +
    '<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:sym w:font="Webdings" w:char="F063"/></w:r>' +
    '<w:r><w:t>Label</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(body, 15, [['Label']], {
    fonts: {
      epoch: 1,
      maxFontBytes: 2000000,
      sources: [
        source('Body', regularFaceBytes()),
        source('Webdings', limited),
        source(SYMBOL_STAND_IN_FAMILY, regularFaceBytes()),
      ],
      defaultFont: { family: 'Body', sizeHalfPoints: 24 },
    },
    checkTable(table) {
      const first = table.rows[0]!.cells[0]!.blocks[0]!;
      if (first.kind !== 'paragraph') throw Error('Expected the label');
      const [symbol, label] = first.lines[0]!.spans;
      expect(symbol?.text).toBe('□');
      expect(label!.box.x - symbol!.box.x).toBeCloseTo(12, 5);
    },
  });
});

test('both editors center the editable text after a leading positional tab', async () => {
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:ptab w:alignment="center" w:relativeTo="margin" w:leader="none"/></w:r>' +
    '<w:r><w:t>Title</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(body, 15, [['Title']], {
    checkTable(table) {
      const first = table.rows[0]!.cells[0]!.blocks[0]!;
      if (first.kind !== 'paragraph') throw new Error('Missing cell paragraph');
      const [tab, title, ...rest] = first.lines[0]!.spans;
      expect(tab!.range.start).toBe(0);
      expect(tab!.range.end).toBe(0);
      const last = rest.at(-1) ?? title!;
      expect((title!.box.x + last.box.x + last.box.width) / 2).toBeCloseTo(
        first.box.x + first.box.width / 2
      );
    },
  });
});

test('both editors center the label and the full blank dropdown choice', async () => {
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Item</w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Choice"/><w:enabled/>' +
    '<w:ddList><w:listEntry w:val="   "/><w:listEntry w:val="A"/></w:ddList>' +
    '</w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMDROPDOWN </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
    '</w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(body, 15, [['Item']], {
    checkTable(table) {
      const field = table.rows[0]!.cells[0]!.blocks[0]!;
      if (field.kind !== 'paragraph') throw Error('Missing dropdown');
      const spans = field.lines[0]!.spans;
      const last = spans.at(-1)!;
      expect(last.fieldAtom?.formControl?.kind).toBe('dropdown');
      expect(last.box.width).toBeGreaterThan(0);
      expect((spans[0]!.box.x + last.box.x + last.box.width) / 2).toBeCloseTo(
        field.box.x + field.box.width / 2
      );
    },
  });
});
