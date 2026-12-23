/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors show paragraphs with deleted marks (w:del in w:pPr/w:rPr, CT_TrackChange,
// ECMA-376 Part 1 §17.13.5.15) as one paragraph. Layout keeps the merged paragraph while its
// members stay the same. Edits from either editor must reach the merged line on both.

import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import type { BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

const p = (text: string, deletedMark = false) =>
  `<w:p>${deletedMark ? '<w:pPr><w:rPr><w:del w:id="1" w:author="Ada"/></w:rPr></w:pPr>' : ''}` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const group = (name: string) => p(`${name}1 `, true) + p(`${name}2 `, true) + p(`${name}3`);
const body =
  p('Lead') +
  group('a') +
  group('b') +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/>' +
  `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${group('c')}` +
  `${group('d')}</w:tc></w:tr></w:tbl>${p('End')}<w:sectPr/>`;

function lines(editor: Editor): string[] {
  const read = (blocks: readonly BlockFragmentRecord[]): string[] =>
    blocks.flatMap((block) =>
      block.kind === 'paragraph'
        ? block.lines.map((line) => line.spans.map((span) => span.text).join(''))
        : block.rows.flatMap((row) => row.cells.flatMap((cell) => read(cell.blocks)))
    );
  return editor.surface!.layout().pages.flatMap((page) => read(page.fragments));
}

/**
 * Each text with its source: the position of the paragraph in the document, then UTF-16
 * offsets. Ids can differ in a saved copy, so do not compare them.
 */
function sources(editor: Editor) {
  const ids = editor.surface!.session.paragraphIds();
  const read = (blocks: readonly BlockFragmentRecord[]): [string, number, number, number][] =>
    blocks.flatMap((block) =>
      block.kind === 'paragraph'
        ? block.lines.flatMap((line) =>
            line.spans.map(({ text, range }): [string, number, number, number] => [
              text,
              ids.indexOf(range.paragraphId),
              range.start,
              range.end,
            ])
          )
        : block.rows.flatMap((row) => row.cells.flatMap((cell) => read(cell.blocks)))
    );
  return editor.surface!.layout().pages.flatMap((page) => read(page.fragments));
}

describe('merged paragraphs in two editors', () => {
  const harness = createPeerHarness('merged-group-peers', { offlineEditing: true });
  const editors: Editor[] = [];
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.destroy();
    harness.cleanup();
  });

  function open(options: Partial<Parameters<typeof createDocxEditor>[0]>): Editor {
    const editor = createDocxEditor({ container: document.createElement('div'), ...options });
    editors.push(editor);
    return editor;
  }

  async function peers(content = body) {
    const pair = await harness.pair(zipDocument(content));
    const container = document.createElement('div');
    const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
      peer.detach();
      return open({
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
        ...(peer === pair.alice ? { container } : {}),
      });
    }) as [Editor, Editor];
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    /** Both editors and a saved copy show these lines. */
    const expectLines = (expected: readonly string[]) => {
      flush();
      expect(lines(alice)).toEqual([...expected]);
      expect(lines(bob)).toEqual([...expected]);
      const [left, right] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
      expect(packageFingerprint(left!)).toBe(packageFingerprint(right!));
      const saved = open({ document: writeOoxmlPackage(right!) });
      expect(lines(saved)).toEqual([...expected]);
      // One comparison, so a failure shows each editor that differs.
      const expectedSources = sources(saved);
      expect({ alice: sources(alice), bob: sources(bob) }).toEqual({
        alice: expectedSources,
        bob: expectedSources,
      });
    };
    const apart = (edits: () => void) => {
      pair.pause();
      edits();
      flush();
      pair.resume();
    };
    return { alice, bob, container, expectLines, apart, flush };
  }

  function at(editor: Editor, paragraph: number, offset: number) {
    const position = { paragraphId: editor.surface!.session.paragraphIds()[paragraph]!, offset };
    editor.surface!.setSelection({ anchor: position, head: position });
    return editor.surface!;
  }

  const START = ['Lead', 'a1 a2 a3', 'b1 b2 b3', 'c1 c2 c3', 'd1 d2 d3', 'End'];
  /** The first lines, with some of them changed. */
  const startWith = (changed: Readonly<Record<number, string>>) =>
    START.map((line, index) => changed[index] ?? line);

  test('typing in one member shows in both editors, with Undo and Redo', async () => {
    const { alice, bob, expectLines } = await peers();
    expectLines(START);
    at(alice, 2, 1).type('X');
    const typed = { 1: 'a1 aX2 a3' };
    expectLines(startWith(typed));
    at(bob, 8, 1).type('Y');
    expectLines(startWith({ ...typed, 3: 'c1 cY2 c3' }));
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expectLines(startWith({ 3: 'c1 cY2 c3' }));
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expectLines(startWith({ ...typed, 3: 'c1 cY2 c3' }));
  });

  test('a peer edits the bookmark that a field in an absorbed body paragraph shows', async () => {
    // REF (ECMA-376 Part 1 §17.16.5.51). A saved copy starts from the saved field result, so
    // compare the two editors only.
    const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const character = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const { alice, bob, flush } = await peers(
      `<w:p><w:bookmarkStart w:id="7" w:name="Mark"/>${run('target')}<w:bookmarkEnd w:id="7"/></w:p>` +
        '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="Ada"/></w:rPr></w:pPr>' +
        `${run('See ')}${character('begin')}<w:r><w:instrText xml:space="preserve"> REF Mark </w:instrText></w:r>` +
        `${character('separate')}${run('target')}${character('end')}${run(' now. ')}</w:p>` +
        `${p('Rest')}<w:sectPr/>`
    );
    const expectBoth = (value: string) => {
      flush();
      const expected = [value, `See ${value} now. Rest`];
      expect(lines(alice)).toEqual(expected);
      expect(lines(bob)).toEqual(expected);
    };
    expectBoth('target');
    at(bob, 0, 3).type('X');
    expectBoth('tarXget');
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expectBoth('target');
  });

  test('a peer formats an absorbed paragraph and adds a list to the last one', async () => {
    const { alice, bob, expectLines, flush } = await peers();
    const joined = (editor: Editor) => {
      const block = editor.surface!.layout().pages[0]!.fragments[1]!;
      if (block.kind !== 'paragraph') throw new Error('no joined paragraph');
      return {
        alignment: block.alignment,
        bold: block.lines[0]!.spans.filter((span) => span.style.bold).map((span) => span.text),
        marker: block.marker !== undefined,
      };
    };
    const first = alice.surface!.session.paragraphIds()[1]!;
    alice.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 2 },
    });
    expect(alice.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    at(bob, 3, 0);
    expect(bob.exec({ type: 'setAlignment', align: 'center' }).ok).toBe(true);
    expect(bob.exec({ type: 'toggleList', kind: 'bullet' }).ok).toBe(true);
    flush();
    // The last paragraph's properties govern the joined paragraph.
    const expected = { alignment: 'center' as const, bold: ['a1'], marker: true };
    expect(joined(alice)).toEqual(expected);
    expect(joined(bob)).toEqual(expected);
    expectLines(START);
  });

  // The paragraph that keeps its mark is empty, so all text of "held" belongs to the absorbed one.
  function heldTable(layout: 'fixed' | 'autofit') {
    const width = (twips: number) =>
      layout === 'fixed' ? `w:w="${twips}" w:type="dxa"` : 'w:w="0" w:type="auto"';
    const row = (...cells: string[]) =>
      `<w:tr>${cells
        .map((cell) => `<w:tc><w:tcPr><w:tcW ${width(4000)}/></w:tcPr>${cell}</w:tc>`)
        .join('')}</w:tr>`;
    return (
      `<w:tbl><w:tblPr><w:tblW ${width(8000)}/><w:tblLayout w:type="${layout}"/></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
      `${row(p('Top'), p('Right'))}${row(`${p('held', true)}<w:p/>`, p('Side'))}</w:tbl>` +
      `${p('End')}<w:sectPr/>`
    );
  }
  const held = (editor: Editor) => sources(editor).find(([text]) => text === 'held');

  /** Replace "el" through the source of the moved text, as a selection on the page does. */
  function replaceHeld(editor: Editor) {
    const [, paragraph, start] = held(editor)!;
    const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start + 1 },
      head: { paragraphId, offset: start + 3 },
    });
    editor.surface!.type('X');
  }

  // An edit in the moved row lays it out again, so the other place shows the move in both editors.
  test.each([
    ['that row', 4],
    ['the paragraph after the table', 5],
  ])('text in a row that a peer moves keeps its source after typing in %s', async (_, target) => {
    const { alice, bob, expectLines, apart } = await peers(heldTable('fixed'));
    const before = ['Top', 'Right', 'held', 'Side', 'End'];
    // The empty paragraph shows no line of its own, so each later line is one index lower.
    const edited = before[target - 1]!;
    const typed = before.map((line) => (line === edited ? `${line}s` : line));
    const moved = ['Top', '', ...typed.slice(1)];
    expectLines(before);
    apart(() => {
      at(alice, 0, 3).splitParagraph();
      at(bob, target, edited.length).type('s');
    });
    expectLines(moved);
    expect([alice, bob].map(held)).toEqual([
      ['held', 3, 0, 4],
      ['held', 3, 0, 4],
    ]);

    replaceHeld(bob);
    expectLines(moved.map((line) => (line === 'held' ? 'hXd' : line)));
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expectLines(moved);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expectLines(typed);
  });

  test.each([
    ['drags a column divider', 'fixed'],
    ['types a longer word in an AutoFit column', 'autofit'],
  ] as const)('text in a row keeps its source when a peer %s', async (_, layout) => {
    const { alice, bob, container, expectLines } = await peers(heldTable(layout));
    const table = (editor: Editor) => {
      const found = editor.surface!.layout().pages[0]!.fragments[0]!;
      if (found.kind !== 'table') throw new Error('no table');
      return found;
    };
    const edges = () => [alice, bob].map((editor) => [...table(editor).columnEdges]);
    const dragDivider = () => {
      const { box, columnEdges, rows } = table(alice);
      const origin = alice.surface!.layout().pages[0]!.contentBox;
      const scale = alice.surface!.overlayCoordinates().paintScale;
      const pointer = (type: string, movedBy: number, buttons: number) =>
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          clientX: (origin.x + box.x + columnEdges[1]! + movedBy) * scale,
          clientY: (origin.y + box.y + rows[0]!.box.height / 2) * scale,
          buttons,
        });
      container.querySelector('.docx-pages')!.dispatchEvent(pointer('pointermove', 0, 0));
      const handle = container.querySelector('.docx-table-divider-handle')!;
      handle.dispatchEvent(pointer('pointerdown', 0, 1));
      document.dispatchEvent(pointer('pointermove', 40, 1));
      document.dispatchEvent(pointer('pointerup', 40, 0));
    };
    const before = ['Top', 'Right', 'held', 'Side', 'End'];
    expectLines(before);
    const start = edges();
    if (layout === 'fixed') dragDivider();
    else at(alice, 0, 3).type('mmmmmmmm');
    const after = layout === 'fixed' ? before : ['Topmmmmmmmm', ...before.slice(1)];
    expectLines(after);
    const [left, right] = edges();
    expect(left![1]! - start[0]![1]!).toBeGreaterThan(30);
    expect(right).toEqual(left);
    expect([alice, bob].map(held)).toEqual([
      ['held', 2, 0, 4],
      ['held', 2, 0, 4],
    ]);

    replaceHeld(bob);
    expectLines(after.map((line) => (line === 'held' ? 'hXd' : line)));
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expectLines(before);
    expect(edges()).toEqual(start);
  });

  test('edits to one group made while the editors are apart meet on reconnect', async () => {
    const { alice, bob, expectLines, apart } = await peers();
    apart(() => {
      at(alice, 1, 1).type('X');
      at(bob, 3, 1).type('Y');
      at(bob, 10, 1).type('Z');
      expect(lines(alice)[1]).toBe('aX1 a2 a3');
      expect(lines(bob)[1]).toBe('a1 a2 aY3');
    });
    expectLines(startWith({ 1: 'aX1 a2 aY3', 4: 'dZ1 d2 d3' }));
  });

  test('a member that one editor empties while the other types elsewhere leaves the line', async () => {
    const { alice, bob, expectLines, apart } = await peers();
    apart(() => {
      const ids = alice.surface!.session.paragraphIds();
      alice.surface!.setSelection({
        anchor: { paragraphId: ids[5]!, offset: 0 },
        head: { paragraphId: ids[5]!, offset: 3 },
      });
      alice.surface!.deleteBackward();
      at(bob, 4, 1).type('Y');
    });
    expectLines(startWith({ 2: 'bY1 b3' }));
    at(bob, 6, 1).splitParagraph();
    expectLines(['Lead', 'a1 a2 a3', 'bY1 b', '3', 'c1 c2 c3', 'd1 d2 d3', 'End']);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expectLines(startWith({ 2: 'bY1 b3' }));
  });
});
