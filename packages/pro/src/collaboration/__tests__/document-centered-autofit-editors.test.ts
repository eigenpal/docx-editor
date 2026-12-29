/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors type in a centered AutoFit table until its columns widen.
//
// In compatibility mode 15, a centered table (`w:jc`, `CT_JcTable`, ECMA-376 Part 1 §17.4.28)
// with AutoFit layout (`w:tblLayout`, `CT_TblLayoutType`, §17.4.52) keeps its simple side
// borders (`w:tcBorders`, `CT_TcBorders`, §17.4.66) centered on the grid lines when a column
// widens. Each widened column is its word and both cell margins. When the table states its width,
// the short columns give up their spare width first, and then the table grows
// (`ST_TblLayoutType`, §17.18.87). Both editors and a reopened copy must show the same columns
// after concurrent edits, undo, redo, and a deletion.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { canonicalOoxmlFingerprint, readOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { REL, W, zipDocument } from './document-peer-support.ts';

setDefaultTimeout(60_000);

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const GRID = [3000, 915, 915, 921] as const;
const GRID_PT = GRID.map((twips) => twips / 20);
/** The left and right cell margins together, in points. */
const MARGINS_PT = 10.8;
const LONG = 'MMMMMMMM';
type WidthType = 'dxa' | 'auto';

const sum = (widths: readonly number[]) => widths.reduce((total, width) => total + width, 0);
/** The saved width of the table, in points. */
const TABLE_PT = sum(GRID_PT);

/** The columns that the table must have when each cell needs `needs` points on one line. */
function expectedColumns(widthType: WidthType, needs: readonly number[]): readonly number[] {
  // The first cell has w:noWrap (CT_OnOff, §17.4.29), so it keeps its w:tcW (CT_TblWidth, §17.4.71).
  const least = needs.map((need, column) => (column === 0 ? GRID_PT[0]! : need));
  const grown = GRID_PT.map((width, column) => Math.max(width, least[column]!));
  const excess = sum(grown) - TABLE_PT;
  // An automatic w:tblW (CT_TblWidth, §17.4.63) lets the table grow, so no column gives up width.
  if (widthType === 'auto' || excess <= 0) return grown;
  // A stated w:tblW holds while other columns can shrink in proportion to their spare width. When
  // each column is at its minimum, the table grows (ST_TblLayoutType, §17.18.87).
  const spare = grown.map((width, column) => width - least[column]!);
  const share = Math.min(1, excess / sum(spare));
  return grown.map((width, column) => width - spare[column]! * share);
}

/** A centered table with quarter-point inner rules and 1.5pt outer rules. */
function fixture(widthType: WidthType): Uint8Array {
  const total = sum(GRID);
  const edge = (side: string, sz: number) => `<w:${side} w:val="single" w:sz="${sz}"/>`;
  const cell = (width: number, column: number) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${column === 0 ? '<w:noWrap/>' : ''}</w:tcPr>` +
    '<w:p><w:r><w:t>ab</w:t></w:r></w:p></w:tc>';
  return zipDocument(
    `<w:tbl><w:tblPr><w:tblW w:w="${widthType === 'auto' ? 0 : total}" w:type="${widthType}"/>` +
      '<w:jc w:val="center"/><w:tblBorders>' +
      edge('top', 4) +
      edge('left', 12) +
      edge('bottom', 4) +
      edge('right', 12) +
      edge('insideH', 4) +
      edge('insideV', 2) +
      '</w:tblBorders><w:tblLayout w:type="autofit"/><w:tblCellMar>' +
      '<w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      `<w:tblGrid>${GRID.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
      `<w:tr>${GRID.map(cell).join('')}</w:tr></w:tbl><w:p><w:r><w:t>end</w:t></w:r></w:p>` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
      'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels:
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" ` +
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" ' +
        'Target="settings.xml"/></Relationships>',
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
      },
    }
  );
}

async function peer(name: string, bytes: Uint8Array, host?: { ydoc: Y.Doc }) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'centered-autofit-editors',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: bytes },
    offlineEditing: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    author: name,
    modules: [collaborationModule({ session: room.session })],
  });
  editor.surface!.layout();
  return {
    ydoc,
    room,
    editor,
    surface: editor.surface!,
    close() {
      editor.destroy();
      container.remove();
      room.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  };
}
type Peer = Awaited<ReturnType<typeof peer>>;
type Pages = ReturnType<Peer['surface']['layout']>['pages'];

function sync(a: Peer, b: Peer) {
  a.room.session.flushPendingJournals();
  b.room.session.flushPendingJournals();
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
  a.surface.layout();
  b.surface.layout();
}

async function fingerprint(from: Peer): Promise<string> {
  const result = readOoxmlPackage(new Uint8Array(await from.editor.save()));
  if (!result.ok) throw new Error(result.reason);
  return canonicalOoxmlFingerprint(result.package.parts.get(result.package.mainDocumentPart)!);
}

/** Each table cell: its paragraph, column width, line count, text, and text width. */
function cellsOf(pages: Pages) {
  const table = pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('Expected table');
  return table.rows[0]!.cells.map((cell) => {
    const paragraph = cell.blocks[0]!;
    if (paragraph.kind !== 'paragraph') throw new Error('Expected paragraph');
    const line = paragraph.lines[0]!;
    const first = line.spans[0];
    const last = line.spans.at(-1);
    return {
      paragraphId: line.range.paragraphId,
      width: cell.box.width,
      lines: paragraph.lines.length,
      text: line.spans.map((span) => span.text).join(''),
      textWidth: first && last ? last.box.x + last.box.width - first.box.x : 0,
    };
  });
}
const shape = (pages: Pages) =>
  cellsOf(pages).map(({ width, lines, text }) => [Math.round(width * 100) / 100, lines, text]);

/** Both editors, and each saved document opened again, show the same `texts` and columns. */
async function expectAgreement(
  a: Peer,
  b: Peer,
  widthType: WidthType,
  texts: readonly string[]
): Promise<void> {
  const live = cellsOf(a.surface.layout().pages);
  expect(live.map((cell) => cell.text)).toEqual([...texts]);
  const expected = expectedColumns(
    widthType,
    live.map((cell) => cell.textWidth + MARGINS_PT)
  );
  for (const [column, cell] of live.entries()) {
    expect(cell.lines).toBe(1);
    expect(cell.width).toBeCloseTo(expected[column]!, 1);
  }
  expect(shape(b.surface.layout().pages)).toEqual(shape(a.surface.layout().pages));
  expect(await fingerprint(b)).toBe(await fingerprint(a));
  for (const each of [a, b]) {
    const container = document.createElement('div');
    document.body.append(container);
    const reopened = createDocxEditor({
      container,
      document: each.surface.save(),
      author: 'Reader',
    });
    try {
      expect(shape(reopened.surface!.layout().pages)).toEqual(shape(each.surface.layout().pages));
    } finally {
      reopened.destroy();
      container.remove();
    }
  }
}

function select(from: Peer, column: number, start: number, end = start): void {
  const { paragraphId } = cellsOf(from.surface.layout().pages)[column]!;
  from.surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const stopCapturing = (from: Peer) =>
  (from.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();

const widthsOf = (from: Peer) => cellsOf(from.surface.layout().pages).map((cell) => cell.width);
const widthOf = (from: Peer, column: number) => widthsOf(from)[column]!;

/** Both long words overflow the saved grid: each has its text and margins, and no border width. */
function expectBothWidened(from: Peer, widthType: WidthType): void {
  const cells = cellsOf(from.surface.layout().pages);
  for (const column of [1, 2]) {
    const { width, textWidth } = cells[column]!;
    expect(width).toBeGreaterThan(GRID_PT[column]! + 1);
    expect(width).toBeCloseTo(textWidth + MARGINS_PT, 1);
  }
  expect(cells[0]!.width).toBeCloseTo(GRID_PT[0]!, 1);
  // The last column gives all its spare width to a stated table width, and none to an automatic one.
  const last = cells[3]!;
  expect(last.width).toBeCloseTo(
    widthType === 'dxa' ? last.textWidth + MARGINS_PT : GRID_PT[3]!,
    1
  );
  expect(sum(cells.map((cell) => cell.width))).toBeGreaterThan(TABLE_PT + 1);
}

test.each(['dxa', 'auto'] as const)(
  'two editors agree on the widened columns of a centered %s AutoFit table',
  async (widthType) => {
    const bytes = fixture(widthType);
    const a = await peer('Alice', bytes);
    const b = await peer('Bob', bytes, a);
    try {
      await expectAgreement(a, b, widthType, ['ab', 'ab', 'ab', 'ab']);
      // All the text fits, so both editors show the saved grid.
      for (const each of [a, b])
        for (const [column, width] of widthsOf(each).entries())
          expect(width).toBeCloseTo(GRID_PT[column]!, 6);

      // Each participant widens a different column before either sees the other's edit.
      select(a, 1, 2);
      select(b, 2, 2);
      expect(a.editor.exec({ type: 'insertText', text: LONG }).ok).toBe(true);
      expect(b.editor.exec({ type: 'insertText', text: LONG }).ok).toBe(true);
      stopCapturing(a);
      stopCapturing(b);
      sync(a, b);
      await expectAgreement(a, b, widthType, ['ab', `ab${LONG}`, `ab${LONG}`, 'ab']);
      expect(widthOf(b, 1)).toBeGreaterThan(GRID_PT[1]! + 1);
      expect(widthOf(a, 2)).toBeCloseTo(widthOf(a, 1), 6);
      for (const each of [a, b]) expectBothWidened(each, widthType);

      // Alice's undo removes only her word, so Bob's column stays wide. The two short columns
      // then have the spare width that a stated table width needs. Her redo widens her column.
      const wide = widthOf(a, 2);
      expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
      sync(a, b);
      await expectAgreement(a, b, widthType, ['ab', 'ab', `ab${LONG}`, 'ab']);
      expect(widthOf(a, 2)).toBeCloseTo(wide, 6);
      if (widthType === 'dxa') expect(sum(widthsOf(a))).toBeCloseTo(TABLE_PT, 1);
      else expect(widthOf(a, 1)).toBeCloseTo(GRID_PT[1]!, 6);
      expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
      sync(a, b);
      await expectAgreement(a, b, widthType, ['ab', `ab${LONG}`, `ab${LONG}`, 'ab']);
      for (const each of [a, b]) expectBothWidened(each, widthType);
      stopCapturing(a);

      // Bob deletes the long word while Alice types at its end. Her letter stays.
      select(b, 1, 2, 2 + LONG.length);
      select(a, 1, 2 + LONG.length);
      expect(b.editor.exec({ type: 'replaceText', text: '' }).ok).toBe(true);
      expect(a.editor.exec({ type: 'insertText', text: 'c' }).ok).toBe(true);
      sync(a, b);
      // Her column is at its saved width, or below it when it gives width to Bob's word.
      if (widthType === 'dxa') expect(widthOf(a, 1)).toBeLessThan(GRID_PT[1]! - 1);
      else expect(widthOf(a, 1)).toBeCloseTo(GRID_PT[1]!, 6);
      await expectAgreement(a, b, widthType, ['ab', 'abc', `ab${LONG}`, 'ab']);
    } finally {
      b.close();
      a.close();
    }
  }
);
